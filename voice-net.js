/**
 * Сетевой модуль «Осознанного чата» (voice-net.js)
 * Единое лобби пользователей онлайн (без комнат), мгновенный вход в разговор по клику,
 * сигнал «Тук-Тук» и масштабирование до 20 участников.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_voice_net_v2';
  const MAX_ACTIVE_CALL_PEERS = 20;
  const LOBBY_CHANNEL = 'fw-workplace-global-lobby-v2';

  const WSS_TRACKERS = [
    'wss://' + 'tracker.' + 'openwebtorrent.com',
    'wss://' + 'tracker.' + 'btorrent.xyz',
    'wss://' + 'tracker.' + 'files.fm:7073/announce',
    'wss://' + 'tracker.' + 'webtorrent.dev'
  ];

  const DEFAULT_ICE_SERVERS = [
    {
      urls: [
        'stun:' + 'stun.l.' + 'google.com:19302',
        'stun:' + 'stun1.l.' + 'google.com:19302'
      ]
    },
    {
      urls: [
        'turn:' + 'turn.evan-brass' + '.net',
        'turn:' + 'turn.evan-brass' + '.net?transport=tcp',
        'turns:' + 'turn.evan-brass' + '.net:443?transport=tcp'
      ],
      username: 'user',
      credential: 'password'
    }
  ];

  let prefs = loadPrefs();
  let status = 'offline'; // 'offline' | 'online' | 'error'
  let errorText = '';
  let myPeerId = 'fw_' + Math.random().toString(36).slice(2, 10);
  let activeCallId = '';
  let localStream = null;
  let micPromise = null;

  let bc = null;
  const sockets = new Map();
  let heartbeatTimer = null;
  const lobbyInfoHash = makeSyncHash20(LOBBY_CHANNEL);

  // Список людей в сети: Map<peerId, { peerId, name, callId, muted, lastSeen }>
  const directory = new Map();
  // Активные WebRTC-соединения: Map<peerId, { peerId, name, pc, dc, iceState, polite, makingOffer, ignoreOffer }>
  const activePeers = new Map();
  let onStateChangeCb = null;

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

  // Синхронный 20-байтный хеш (работает и по HTTPS, и при открытии index.html локально с диска)
  function makeSyncHash20(str) {
    const out = new Uint8Array(20);
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      out[i % 20] = (out[i % 20] * 31 + c + i) & 0xff;
    }
    let bin = '';
    for (let i = 0; i < 20; i++) bin += String.fromCharCode(out[i]);
    return bin;
  }

  function getAdaptiveBitrate() {
    const base = window.FlowVoiceDSP?.PROFILES?.[prefs.profile]?.bitrate || 128000;
    const count = activePeers.size;
    if (count <= 3) return base;
    if (count <= 7) return Math.min(base, 128000);
    return Math.min(base, 80000);
  }

  // --- 1. Шина присутствия и сигнализации ---
  function sendSignal(targetId, payload) {
    const msg = {
      v: 2,
      lobby: LOBBY_CHANNEL,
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
    sockets.forEach((entry) => {
      if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        try {
          entry.ws.send(JSON.stringify({
            action: 'announce',
            info_hash: lobbyInfoHash,
            peer_id: myPeerId.padEnd(20, '0').slice(0, 20),
            numwant: MAX_ACTIVE_CALL_PEERS,
            uploaded: 0,
            downloaded: 0,
            left: 1,
            offers: [{
              offer_id: myPeerId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
              offer: { type: 'offer', sdp: jsonStr }
            }]
          }));
        } catch (e) {}
      }
    });
  }

  function connectWssTracker(url) {
    if (sockets.has(url)) return;
    const entry = { ws: null, timer: null };
    sockets.set(url, entry);

    const openWs = () => {
      if (status === 'offline') return;
      try {
        const ws = new WebSocket(url);
        entry.ws = ws;

        ws.onopen = () => {
          sendSignal('*', { kind: 'presence' });
        };

        ws.onmessage = (ev) => {
          try {
            const pkt = JSON.parse(ev.data);
            const rawSdp = pkt?.offer?.sdp;
            if (typeof rawSdp === 'string' && rawSdp.startsWith('{')) {
              handleIncomingSignal(JSON.parse(rawSdp));
            }
          } catch (e) {}
        };

        ws.onclose = () => {
          if (status !== 'offline') {
            entry.timer = setTimeout(openWs, 3000);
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
      bc = new BroadcastChannel(LOBBY_CHANNEL);
      bc.onmessage = (e) => handleIncomingSignal(e.data);
    }

    const urls = prefs.customWsUrl ? [prefs.customWsUrl] : WSS_TRACKERS;
    urls.forEach(connectWssTracker);

    // Мгновенно рассылаем приветствие в локальные вкладки
    sendSignal('*', { kind: 'presence' });

    heartbeatTimer = setInterval(() => {
      if (status === 'offline') return;
      const now = Date.now();
      let changed = false;
      directory.forEach((user, id) => {
        if (now - user.lastSeen > 15000) {
          directory.delete(id);
          removeActivePeer(id);
          changed = true;
        }
      });
      if (changed) emitState();
      sendSignal('*', { kind: 'presence' });
    }, 3500);
  }

  function stopSignaling() {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    if (bc) {
      try { bc.close(); } catch (e) {}
      bc = null;
    }
    sockets.forEach((entry) => {
      clearTimeout(entry.timer);
      try { entry.ws?.close(); } catch (e) {}
    });
    sockets.clear();
  }

  // --- 2. Захват микрофона (включается только при старте разговора) ---
  async function ensureLocalMic() {
    if (localStream) return localStream;
    if (micPromise) return micPromise;
    if (!window.FlowVoiceDSP) {
      throw new Error('Аудио-движок voice-dsp.js не загружен. Проверьте теги script в index.html.');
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

  // --- 3. WebRTC P2P Mesh (до 20 участников) ---
  async function getOrCreateActivePeer(remoteId, remoteName) {
    if (activePeers.has(remoteId)) {
      const ex = activePeers.get(remoteId);
      if (remoteName) ex.name = remoteName;
      return ex;
    }
    if (activePeers.size >= MAX_ACTIVE_CALL_PEERS - 1) return null;

    const stream = await ensureLocalMic();
    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS,
      iceCandidatePoolSize: 4
    });

    const polite = myPeerId.localeCompare(remoteId) < 0;
    const rec = {
      peerId: remoteId,
      name: remoteName || directory.get(remoteId)?.name || `Коллега #${remoteId.slice(-3)}`,
      pc,
      dc: null,
      iceState: 'new',
      polite,
      makingOffer: false,
      ignoreOffer: false
    };
    activePeers.set(remoteId, rec);

    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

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
        sendSignal(remoteId, { kind: 'desc', description: pc.localDescription });
      } catch (e) {
      } finally {
        rec.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(remoteId, { kind: 'ice', candidate });
    };

    pc.ontrack = (ev) => {
      const rStream = ev.streams?.[0] || new MediaStream([ev.track]);
      window.FlowVoiceDSP?.attachRemoteStream?.(remoteId, rStream, { name: rec.name });
      emitState();
    };

    pc.oniceconnectionstatechange = () => {
      rec.iceState = pc.iceConnectionState;
      emitState();
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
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
    syncAllBitrates();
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

  // --- 4. Обработка сигналов ---
  async function handleIncomingSignal(msg) {
    if (!msg || msg.lobby !== LOBBY_CHANNEL || !msg.from || msg.from === myPeerId) return;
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

      if (desc.type === 'offer') {
        const answer = await pc.createAnswer();
        answer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(answer.sdp, getAdaptiveBitrate()) || answer.sdp;
        await pc.setLocalDescription(answer);
        sendSignal(remoteId, { kind: 'desc', description: pc.localDescription });
      }
    } else if (msg.kind === 'ice' && msg.candidate) {
      const rec = activePeers.get(remoteId);
      if (rec) {
        try {
          await rec.pc.addIceCandidate(msg.candidate);
        } catch (err) {
          if (!rec.ignoreOffer) throw err;
        }
      }
    }
  }

  // --- 5. Публичный API ---
  function goOnline(userNameInput) {
    const name = String(userNameInput || prefs.userName || '').trim().slice(0, 24);
    if (!name) {
      status = 'error';
      errorText = 'Введите ваше имя, чтобы появиться в списке.';
      emitState();
      return;
    }

    prefs.userName = name;
    savePrefs();
    status = 'online';
    errorText = '';
    emitState();
    startSignaling();
  }

  async function connectToUser(targetPeerId) {
    if (status !== 'online') return;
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
    [...activePeers.keys()].forEach(removeActivePeer);
    activeCallId = '';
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
    if (status === 'online') sendSignal('*', { kind: 'presence', muted: Boolean(muted) });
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
    return {
      status,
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
