/**
 * Сетевой модуль «Осознанного чата» (voice-net.js)
 * Сигнализация через встроенный MQTT 3.1.1 over WSS + BroadcastChannel,
 * российские STUN-серверы, авто-сброс зависших звонков и масштабирование до 20 участников.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_voice_net_v2';
  const MAX_ACTIVE_CALL_PEERS = 20;
  const LOBBY_TOPIC = 'flow-workplace/global-lobby/v3';

    // Надёжные публичные MQTT WSS-брокеры (работают без CORS и не режут размер SDP)
  const MQTT_BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt'
  ];

  // Российские STUN + пул публичных TURN-серверов (порты 80/443 TCP для обхода ограничений NAT)
    const DEFAULT_ICE_SERVERS = [
    {
      urls: [
        'stun:62.84.119.117:3478',
        'turn:62.84.119.117:443?transport=tcp',
        'turn:62.84.119.117:3478?transport=tcp',
        'turn:62.84.119.117:3478?transport=udp'
      ],
      username: 'flowuser',
      credential: 'FlowTurn2026'
    }
  ];

  let prefs = loadPrefs();
  let status = 'offline'; // 'offline' | 'connecting' | 'online' | 'error'
  let errorText = '';
  let myPeerId = 'fw_' + Math.random().toString(36).slice(2, 10);
  let activeCallId = '';
  let callStartedAt = 0;
  let localStream = null;
  let micPromise = null;

  let bc = null;
  const brokers = new Map();
  let heartbeatTimer = null;

  const directory = new Map();
  const activePeers = new Map();
  const pendingIce = new Map();
  let sigStats = { sdpTx: 0, sdpRx: 0, iceTx: 0, iceRx: 0 };
  let onStateChangeCb = null;

  // Убираем лишние заголовки из SDP, чтобы пакет был компактным (< 1.2 КБ) для публичных MQTT-брокеров
  function compactSdp(sdp) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    return sdp
      .split('\r\n')
      .filter((l) => l && !l.startsWith('a=extmap:') && !l.startsWith('a=rtpmap:10') && !l.startsWith('a=rtpmap:11') && !l.startsWith('a=rtpmap:12') && !l.startsWith('a=rtpmap:13'))
      .join('\r\n') + '\r\n';
  }


  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return {
        userName: typeof raw?.userName === 'string' && raw.userName.trim() ? raw.userName.trim() : '',
        profile: ['eco', 'standard', 'max'].includes(raw?.profile) ? raw.profile : 'standard',
        customWsUrl: typeof raw?.customWsUrl === 'string' ? raw.customWsUrl.trim() : ''
      };
    } catch (e) {
      return { userName: '', profile: 'standard', customWsUrl: '' };
    }
  }

  function savePrefs() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch (e) {}
  }

  function emitState() {
    if (typeof onStateChangeCb === 'function') {
      try { onStateChangeCb(getState()); } catch (e) {}
    }
  }

  function getAdaptiveBitrate() {
    const base = window.FlowVoiceDSP?.PROFILES?.[prefs.profile]?.bitrate || 128000;
    const count = activePeers.size;
    if (count <= 3) return base;
    if (count <= 7) return Math.min(base, 128000);
    return Math.min(base, 80000);
  }

  // --- 1. Минималистичный бинарный кодек MQTT 3.1.1 (CONNECT / SUBSCRIBE / PUBLISH / PING) ---
  const textEnc = new TextEncoder();
  const textDec = new TextDecoder();

  function encodeMqttVarInt(len) {
    const bytes = [];
    do {
      let digit = len % 128;
      len = Math.floor(len / 128);
      if (len > 0) digit |= 0x80;
      bytes.push(digit);
    } while (len > 0);
    return bytes;
  }

  function encodeMqttStr(str) {
    const b = textEnc.encode(str);
    return [(b.length >> 8) & 0xff, b.length & 0xff, ...b];
  }

  function buildMqttConnect(clientId) {
    const payload = encodeMqttStr(clientId);
    const vh = [0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c]; // MQTT 3.1.1, CleanSession, KeepAlive=60s
    const body = [...vh, ...payload];
    return new Uint8Array([0x10, ...encodeMqttVarInt(body.length), ...body]);
  }

  function buildMqttSubscribe(packetId, topic) {
    const body = [(packetId >> 8) & 0xff, packetId & 0xff, ...encodeMqttStr(topic), 0x00];
    return new Uint8Array([0x82, ...encodeMqttVarInt(body.length), ...body]);
  }

  function buildMqttPublish(topic, jsonStr) {
    const tBytes = encodeMqttStr(topic);
    const pBytes = textEnc.encode(jsonStr);
    const remLen = tBytes.length + pBytes.length;
    const hdr = [0x30, ...encodeMqttVarInt(remLen)];
    const out = new Uint8Array(hdr.length + remLen);
    out.set(hdr, 0);
    out.set(tBytes, hdr.length);
    out.set(pBytes, hdr.length + tBytes.length);
    return out;
  }

  function parseMqttPublishPayloads(arrayBuf) {
    const u8 = new Uint8Array(arrayBuf);
    const messages = [];
    let pos = 0;
    while (pos < u8.length) {
      const type = u8[pos] & 0xf0;
      pos += 1;
      let mult = 1, remLen = 0, b = 0;
      do {
        if (pos >= u8.length) return messages;
        b = u8[pos++];
        remLen += (b & 0x7f) * mult;
        mult *= 128;
      } while ((b & 0x80) !== 0);

      if (pos + remLen > u8.length) break;
      if (type === 0x30 && remLen > 2) {
        const topicLen = (u8[pos] << 8) | u8[pos + 1];
        const payloadStart = pos + 2 + topicLen;
        if (payloadStart < pos + remLen) {
          messages.push(textDec.decode(u8.subarray(payloadStart, pos + remLen)));
        }
      }
      pos += remLen;
    }
    return messages;
  }

  // --- 2. Шина присутствия и сигнализации ---
  function sendSignal(targetId, payload) {
    const msg = {
      v: 3,
      lobby: LOBBY_TOPIC,
      from: myPeerId,
      to: targetId || '*',
      name: prefs.userName,
      callId: activeCallId,
      muted: Boolean(window.FlowVoiceDSP?.getDiagnostics?.().micMuted),
      ...payload
    };

    if (bc) {
      try { bc.postMessage(msg); } catch (e) {}
    }

    const jsonStr = JSON.stringify(msg);
    const pkt = buildMqttPublish(LOBBY_TOPIC, jsonStr);
    brokers.forEach((entry) => {
      if (entry.ws && entry.ws.readyState === WebSocket.OPEN && entry.ready) {
        try { entry.ws.send(pkt); } catch (e) {}
      }
    });
  }

  function connectBroker(url) {
    if (brokers.has(url)) return;
    const entry = { ws: null, timer: null, pingTimer: null, ready: false, retryMs: 2500 };
    brokers.set(url, entry);

    const openWs = () => {
      if (status === 'offline') return;
      entry.ready = false;
      try {
        const ws = new WebSocket(url, 'mqtt');
        ws.binaryType = 'arraybuffer';
        entry.ws = ws;

        ws.onopen = () => {
          entry.retryMs = 2500;
          ws.send(buildMqttConnect('fw_' + myPeerId + '_' + Math.random().toString(36).slice(2, 5)));
        };

        ws.onmessage = (ev) => {
          if (!(ev.data instanceof ArrayBuffer)) return;
          const u8 = new Uint8Array(ev.data);
          // CONNACK (0x20) -> подписываемся на лобби и объявляем себя
          if ((u8[0] & 0xf0) === 0x20) {
            entry.ready = true;
            ws.send(buildMqttSubscribe(1, LOBBY_TOPIC));
            if (status === 'connecting') {
              status = 'online';
              errorText = '';
              emitState();
            }
            sendSignal('*', { kind: 'presence' });
            clearInterval(entry.pingTimer);
            entry.pingTimer = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                try { ws.send(new Uint8Array([0xc0, 0x00])); } catch (e) {}
              }
            }, 25000);
            return;
          }

          const jsons = parseMqttPublishPayloads(ev.data);
          jsons.forEach((str) => {
            if (str.startsWith('{')) {
              try { handleIncomingSignal(JSON.parse(str)); } catch (e) {}
            }
          });
        };

        ws.onclose = () => {
          entry.ready = false;
          clearInterval(entry.pingTimer);
          if (status !== 'offline') {
            entry.timer = setTimeout(openWs, entry.retryMs);
            entry.retryMs = Math.min(20000, Math.round(entry.retryMs * 1.6));
          }
        };

        ws.onerror = () => {
          try { ws.close(); } catch (e) {}
        };
      } catch (e) {}
    };

    openWs();
  }

  function startSignaling() {
    stopSignaling();

    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel(LOBBY_TOPIC);
      bc.onmessage = (e) => handleIncomingSignal(e.data);
    }

    const urls = prefs.customWsUrl ? [prefs.customWsUrl] : MQTT_BROKERS;
    urls.forEach(connectBroker);

    // Через 1.2 сек переводим в online даже если внешние брокеры ещё подключаются (для локальных вкладок)
    setTimeout(() => {
      if (status === 'connecting') {
        status = 'online';
        emitState();
      }
    }, 1200);

    sendSignal('*', { kind: 'presence' });

    heartbeatTimer = setInterval(() => {
      if (status === 'offline') return;
      const now = Date.now();
      let changed = false;

      // Удаляем из списка только если от человека нет пинга больше 30 секунд
      directory.forEach((user, id) => {
        if (now - user.lastSeen > 30000) {
          directory.delete(id);
          removeActivePeer(id);
          changed = true;
        }
      });

      // Авто-сброс зависшего звонка, если за 14 секунд ни один собеседник не подключился
      if (activeCallId && activePeers.size === 0 && callStartedAt > 0 && (now - callStartedAt > 14000)) {
        activeCallId = '';
        callStartedAt = 0;
        releaseLocalMic();
        errorText = 'Не удалось установить прямое P2P-соединение (возможен строгий NAT/VPN). Попробуйте ещё раз.';
        changed = true;
      }

      if (changed) emitState();
      sendSignal('*', { kind: 'presence' });
    }, 5000);
  }

  function stopSignaling() {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    if (bc) {
      try { bc.close(); } catch (e) {}
      bc = null;
    }
    brokers.forEach((entry) => {
      clearTimeout(entry.timer);
      clearInterval(entry.pingTimer);
      try { entry.ws?.close(); } catch (e) {}
    });
    brokers.clear();
  }

  // --- 3. Захват микрофона ---
  async function ensureLocalMic() {
    if (localStream) return localStream;
    if (micPromise) return micPromise;
    if (!window.FlowVoiceDSP) {
      throw new Error('Аудио-движок voice-dsp.js не загружен.');
    }
    micPromise = window.FlowVoiceDSP.startLocalMic(prefs.profile)
      .then((s) => {
        localStream = s;
        micPromise = null;
        return s;
      })
      .catch((err) => {
        micPromise = null;
        throw err;
      });
    return micPromise;
  }

  function releaseLocalMic() {
    micPromise = null;
    window.FlowVoiceDSP?.stopLocalMic?.();
    localStream = null;
  }

  // --- 4. WebRTC P2P Mesh ---
  async function getOrCreateActivePeer(remoteId, remoteName) {
    if (activePeers.has(remoteId)) {
      const ex = activePeers.get(remoteId);
      if (remoteName) ex.name = remoteName;
      return ex;
    }
    if (activePeers.size >= MAX_ACTIVE_CALL_PEERS - 1) return null;

    let stream = null;
    try {
      stream = await ensureLocalMic();
    } catch (micErr) {
      errorText = 'Микрофон недоступен — подключено в режиме прослушивания.';
    }

    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS,
      iceTransportPolicy: 'relay',
      iceCandidatePoolSize: 2
    });


    const polite = myPeerId.localeCompare(remoteId) < 0;
    const rec = {
      peerId: remoteId,
      name: remoteName || directory.get(remoteId)?.name || `Коллега #${remoteId.slice(-3)}`,
      pc,
      dc: null,
      iceState: 'checking',
      polite,
      makingOffer: false,
      ignoreOffer: false
    };
    activePeers.set(remoteId, rec);

    if (stream) {
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    } else {
      // Даже если микрофон не разрешён или отсутствует, принимаем голос собеседника!
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    if (!polite) {
      const dc = pc.createDataChannel('flow-voice', { ordered: true });
      bindDataChannel(rec, dc);
    } else {
      pc.ondatachannel = (ev) => bindDataChannel(rec, ev.channel);
    }

    pc.onnegotiationneeded = async () => {
      try {
        rec.makingOffer = true;
        const offer = await pc.createOffer();
        offer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(offer.sdp, getAdaptiveBitrate()) || offer.sdp;
        await pc.setLocalDescription(offer);
        sigStats.sdpTx += 1;
        sendSignal(remoteId, {
          kind: 'desc',
          description: { type: pc.localDescription.type, sdp: compactSdp(pc.localDescription.sdp) }
        });
      } catch (e) {
      } finally {
        rec.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        sigStats.iceTx += 1;
        sendSignal(remoteId, { kind: 'ice', candidate });
      }
    };

    pc.ontrack = (ev) => {
      const rStream = ev.streams?.[0] || new MediaStream([ev.track]);
      window.FlowVoiceDSP?.attachRemoteStream?.(remoteId, rStream, { name: rec.name });
      emitState();
    };

    pc.oniceconnectionstatechange = () => {
      rec.iceState = pc.iceConnectionState;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        errorText = '';
      }
      emitState();
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        if (pc.iceConnectionState === 'failed') {
          errorText = `Не удалось пробить NAT до ${rec.name} (проверьте, выключен ли VPN).`;
        }
        removeActivePeer(remoteId);
      }
    };

    syncAllBitrates();
    emitState();
    return rec;
  }

  function bindDataChannel(rec, dc) {
    rec.dc = dc;
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'knock') window.FlowVoiceDSP?.playKnockKnock?.();
      } catch (e) {}
    };
  }

  function removeActivePeer(remoteId) {
    const rec = activePeers.get(remoteId);
    if (!rec) return;
    try { rec.dc?.close(); } catch (e) {}
    try { rec.pc?.close(); } catch (e) {}
    window.FlowVoiceDSP?.detachRemoteStream?.(remoteId);
    activePeers.delete(remoteId);
    pendingIce.delete(remoteId);

    // Если в разговоре больше никого не осталось — закрываем звонок и выключаем микрофон
    if (activePeers.size === 0 && activeCallId) {
      activeCallId = '';
      callStartedAt = 0;
      releaseLocalMic();
      sendSignal('*', { kind: 'presence' });
    } else {
      syncAllBitrates();
    }
    emitState();
  }

  function syncAllBitrates() {
    const targetBitrate = getAdaptiveBitrate();
    activePeers.forEach((rec) => {
      const sender = rec.pc?.getSenders?.().find((s) => s.track?.kind === 'audio');
      if (sender && sender.getParameters) {
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = targetBitrate;
          sender.setParameters(params).catch(() => {});
        } catch (e) {}
      }
    });
  }

  // --- 5. Обработка сигналов ---
  async function handleIncomingSignal(msg) {
    if (!msg || msg.lobby !== LOBBY_TOPIC || !msg.from || msg.from === myPeerId) return;
    if (msg.to !== '*' && msg.to !== myPeerId) return;
    if (status === 'offline') return;

    const remoteId = msg.from;
    const remoteName = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 24) : `Коллега #${remoteId.slice(-3)}`;

    if (msg.kind === 'offline') {
      directory.delete(remoteId);
      removeActivePeer(remoteId);
      emitState();
      return;
    }

    const wasUnknown = !directory.has(remoteId);
    directory.set(remoteId, {
      peerId: remoteId,
      name: remoteName,
      callId: typeof msg.callId === 'string' ? msg.callId : '',
      muted: Boolean(msg.muted),
      lastSeen: Date.now()
    });
    if (wasUnknown) {
      sendSignal(remoteId, { kind: 'presence' });
    }
    emitState();

    if (msg.kind === 'knock_join' && msg.callId) {
      const isForMe = msg.to === myPeerId;
      const isMyCall = activeCallId && msg.callId === activeCallId;

      if (isForMe && !activeCallId) {
        activeCallId = msg.callId;
        callStartedAt = Date.now();
        errorText = '';
        window.FlowVoiceDSP?.playKnockKnock?.();
        emitState();
        sendSignal('*', { kind: 'presence' });
      } else if (isMyCall) {
        window.FlowVoiceDSP?.playKnockKnock?.();
      }

      if (activeCallId && msg.callId === activeCallId) {
        await getOrCreateActivePeer(remoteId, remoteName);
      }
      return;
    }

    if (msg.kind === 'hangup') {
      removeActivePeer(remoteId);
      return;
    }

    if (activeCallId && msg.callId === activeCallId && !activePeers.has(remoteId) && msg.kind === 'presence') {
      await getOrCreateActivePeer(remoteId, remoteName);
    }

    if (msg.kind === 'desc' && msg.description) {
      if (!activeCallId) return;
      sigStats.sdpRx += 1;
      const rec = await getOrCreateActivePeer(remoteId, remoteName);
      if (!rec) return;
      const pc = rec.pc;
      const desc = msg.description;
      const offerCollision = desc.type === 'offer' && (rec.makingOffer || pc.signalingState !== 'stable');
      rec.ignoreOffer = !rec.polite && offerCollision;
      if (rec.ignoreOffer) return;

      if (desc.sdp) {
        desc.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(desc.sdp, getAdaptiveBitrate()) || desc.sdp;
      }
      await pc.setRemoteDescription(desc);

      // Применяем все ICE-кандидаты, которые прилетели до создания соединения
      const queued = pendingIce.get(remoteId);
      if (queued && queued.length) {
        pendingIce.delete(remoteId);
        for (const cand of queued) {
          try { await pc.addIceCandidate(cand); } catch (e) {}
        }
      }

      if (desc.type === 'offer') {
        const answer = await pc.createAnswer();
        answer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(answer.sdp, getAdaptiveBitrate()) || answer.sdp;
        await pc.setLocalDescription(answer);
        sigStats.sdpTx += 1;
        sendSignal(remoteId, {
          kind: 'desc',
          description: { type: pc.localDescription.type, sdp: compactSdp(pc.localDescription.sdp) }
        });
      }
      emitState();
    } else if (msg.kind === 'ice' && msg.candidate) {
      sigStats.iceRx += 1;
      const rec = activePeers.get(remoteId);
      if (rec && rec.pc.remoteDescription) {
        try {
          await rec.pc.addIceCandidate(msg.candidate);
        } catch (err) {
          if (!rec.ignoreOffer) throw err;
        }
      } else {
        const list = pendingIce.get(remoteId) || [];
        list.push(msg.candidate);
        pendingIce.set(remoteId, list);
      }
      emitState();
    }
  }

  // --- 6. Публичный API ---
  async function goOnline(userNameInput) {
    const name = String(userNameInput || prefs.userName || '').trim().slice(0, 24);
    if (!name) {
      status = 'error';
      errorText = 'Введите ваше имя, чтобы появиться в списке.';
      emitState();
      return;
    }

    prefs.userName = name;
    savePrefs();
    status = 'connecting';
    errorText = '';
    emitState();

    // Прогреваем разрешение на микрофон по реальному клику и сразу отпускаем до звонка
    try {
      await ensureLocalMic();
      releaseLocalMic();
    } catch (e) {}

    startSignaling();
  }

  async function connectToUser(targetPeerId) {
    if (status === 'offline') return;
    const target = directory.get(targetPeerId);
    if (!target) return;

    errorText = '';
    try {
      await ensureLocalMic();
    } catch (err) {
      errorText = err?.name === 'NotAllowedError'
        ? 'Разрешите доступ к микрофону в браузере для голосового вызова.'
        : (err?.message || 'Не удалось включить микрофон.');
      emitState();
      return;
    }

    if (!activeCallId) {
      activeCallId = target.callId || ('call_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
      callStartedAt = Date.now();
    }

    window.FlowVoiceDSP?.playKnockKnock?.();
    emitState();

    sendSignal(targetPeerId, { kind: 'knock_join', callId: activeCallId });
    if (target.callId) {
      directory.forEach((u, id) => {
        if (id !== targetPeerId && u.callId === target.callId) {
          sendSignal(id, { kind: 'knock_join', callId: activeCallId });
        }
      });
    }
    sendSignal('*', { kind: 'presence' });
    await getOrCreateActivePeer(targetPeerId, target.name);
  }

  function hangupCall() {
    if (!activeCallId) return;
    sendSignal('*', { kind: 'hangup', callId: activeCallId });
    [...activePeers.keys()].forEach((id) => {
      const rec = activePeers.get(id);
      try { rec?.dc?.close(); } catch (e) {}
      try { rec?.pc?.close(); } catch (e) {}
      window.FlowVoiceDSP?.detachRemoteStream?.(id);
    });
    activePeers.clear();
    pendingIce.clear();
    activeCallId = '';
    callStartedAt = 0;
    releaseLocalMic();
    sendSignal('*', { kind: 'presence' });
    emitState();
  }

  function goOffline() {
    if (status !== 'offline') {
      hangupCall();
      sendSignal('*', { kind: 'offline' });
    }
    stopSignaling();
    directory.clear();
    status = 'offline';
    errorText = '';
    emitState();
  }

  function sendKnockToCall() {
    window.FlowVoiceDSP?.playKnockKnock?.();
    activePeers.forEach((rec) => {
      if (rec.dc?.readyState === 'open') {
        try { rec.dc.send(JSON.stringify({ type: 'knock' })); } catch (e) {}
      }
    });
  }

  function broadcastMuteState(muted) {
    if (status !== 'offline') sendSignal('*', { kind: 'presence', muted: Boolean(muted) });
  }

  function setQualityProfile(nextProfile) {
    if (!['eco', 'standard', 'max'].includes(nextProfile)) return;
    prefs.profile = nextProfile;
    savePrefs();
    window.FlowVoiceDSP?.setProfile?.(nextProfile);
    syncAllBitrates();
    emitState();
  }

  function getState() {
    const brokerConnected = [...brokers.values()].some((b) => b.ready);
    return {
      status,
      brokerConnected,
      sigStats: { ...sigStats },
      errorText,
      myPeerId,
      activeCallId,
      inCall: Boolean(activeCallId),
      prefs: { ...prefs },
      directory: [...directory.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru')),
      activePeers: [...activePeers.values()].map((p) => ({
        peerId: p.peerId,
        name: p.name,
        iceState: p.iceState
      }))
    };
  }

  window.addEventListener('beforeunload', () => goOffline());

  window.FlowVoiceNet = {
    goOnline,
    goOffline,
    connectToUser,
    hangupCall,
    sendKnockToCall,
    broadcastMuteState,
    setQualityProfile,
    updatePrefs: (patch) => {
      Object.assign(prefs, patch);
      savePrefs();
      emitState();
    },
    getState,
    onStateChange: (fn) => { onStateChangeCb = fn; }
  };
})();
