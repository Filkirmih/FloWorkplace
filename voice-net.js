/**
 * Сетевой модуль «Осознанного чата» (voice-net.js)
 * - Автоматический выбор маршрута P2P / TURN по реальному RTT (переход на TURN при >220 мс,
 *   возврат на P2P, если разница <60 мс, с защитой от повторных переключений).
 * - Адаптивный битрейт на лету: сброс до 64 kbps при высокой задержке и плавный ступенчатый
 *   возврат (64k -> 98k -> 128k -> 192k) при нормализации канала.
 * - Жёсткое ограничение джиттер-буфера: jitterBufferTarget = 30 мс + playoutDelayHint = 20 мс.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_voice_net_v2';
  const MAX_ACTIVE_CALL_PEERS = 32;
  const LOBBY_ROOM = 'flow-workplace-lobby';
  const DEFAULT_SIGNAL_WSS = 'wss://' + '62-84-119-117.sslip.io:8443/ws';

  const DEFAULT_ICE_SERVERS = [
    {
      urls: 'stun:62.84.119.117:3478'
    },
    {
      urls: [
        'turn:62.84.119.117:3478?transport=udp',
        'turn:62.84.119.117:443?transport=tcp',
        'turn:62.84.119.117:3478?transport=tcp'
      ],
      username: 'flowuser',
      credential: 'FlowTurn2026'
    }
  ];

  // Пороги авто-переключения маршрута и битрейта
  const P2P_HIGH_RTT_MS = 220;
  const TURN_MIN_GAIN_MS = 60;
  const BITRATE_STEPS = [64000, 98000, 128000, 192000];

  let prefs = loadPrefs();
  let status = 'offline';
  let errorText = '';
  let myPeerId = 'fw_' + Math.random().toString(36).slice(2, 10);
  let activeCallId = '';
  let callStartedAt = 0;
  let localStream = null;
  let micPromise = null;

  let bc = null;
  let sigWs = null;
  let sigReady = false;
  let sigReconnectTimer = null;
  let sigPingTimer = null;
  let sigRetryMs = 1500;
  let heartbeatTimer = null;
  let dcKeepAliveTimer = null;
  let rtcStatsTimer = null;

  const directory = new Map();
  const activePeers = new Map();
  const pendingPeers = new Map();
  const pendingIce = new Map();
  // Запоминает предпочтительный транспорт ('all' или 'relay') и флаг завершённой проверки для каждого пира в текущем звонке
  const peerTransportPref = new Map();

  let sigStats = { sdpTx: 0, sdpRx: 0, iceTx: 0, iceRx: 0 };
  let onStateChangeCb = null;

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return {
        userName: typeof raw?.userName === 'string' && raw.userName.trim() ? raw.userName.trim() : '',
        profile: ['eco', 'standard', 'max', 'ultra'].includes(raw?.profile) ? raw.profile : 'standard',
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

  function getCeilingBitrate() {
    const base = window.FlowVoiceDSP?.PROFILES?.[prefs.profile]?.bitrate || 98000;
    const count = activePeers.size;
    if (count <= 3) return base;
    if (count <= 7) return Math.min(base, 128000);
    if (count <= 14) return Math.min(base, 64000);
    return Math.min(base, 40000);
  }

  function applyReceiverLowLatency(receiver) {
    if (!receiver) return;
    if ('jitterBufferTarget' in receiver) {
      try { receiver.jitterBufferTarget = 30; } catch (e) {}
    }
    if ('playoutDelayHint' in receiver) {
      try { receiver.playoutDelayHint = 0.02; } catch (e) {}
    }
  }

  // --- 1. Сбор статистики WebRTC, авто-битрейт и авто-переключение P2P / TURN ---
  async function collectRtcStats() {
    if (activePeers.size === 0) return;
    let updated = false;
    const ceiling = getCeilingBitrate();

    for (const [remoteId, rec] of [...activePeers.entries()]) {
      if (!rec.pc || rec.pc.connectionState === 'closed') continue;

      // Удерживаем жёсткий лимит джиттер-буфера 30 мс на всех приёмниках
      rec.pc.getReceivers?.().forEach(applyReceiverLowLatency);

      try {
        const stats = await rec.pc.getStats();
        let selectedPair = null;
        const candidates = new Map();
        let jitterBufMs = null;

        stats.forEach((report) => {
          if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
            candidates.set(report.id, report);
          } else if (report.type === 'transport' && report.selectedCandidatePairId) {
            selectedPair = stats.get(report.selectedCandidatePairId) || selectedPair;
          } else if (report.type === 'candidate-pair' && (report.nominated || report.selected) && report.state === 'succeeded') {
            if (!selectedPair) selectedPair = report;
          } else if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            if (report.jitterBufferEmittedCount > 0 && Number.isFinite(report.jitterBufferDelay)) {
              jitterBufMs = Math.round((report.jitterBufferDelay / report.jitterBufferEmittedCount) * 1000);
            }
          }
        });

        if (selectedPair) {
          const localCand = candidates.get(selectedPair.localCandidateId);
          const remoteCand = candidates.get(selectedPair.remoteCandidateId);
          const isTurn = localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay';
          const routeType = isTurn ? 'TURN' : 'P2P';
          const rttMs = Number.isFinite(selectedPair.currentRoundTripTime)
            ? Math.round(selectedPair.currentRoundTripTime * 1000)
            : null;

          if (rec.routeType !== routeType || rec.rttMs !== rttMs || rec.jitterBufMs !== jitterBufMs) {
            rec.routeType = routeType;
            rec.rttMs = rttMs;
            rec.jitterBufMs = jitterBufMs;
            updated = true;
          }

          // --- Адаптивный битрейт (64k при задержке -> плавный подъём до 98k / 128k / 192k) ---
          const isCongested = (rttMs !== null && rttMs > 180) || (jitterBufMs !== null && jitterBufMs > 120);
          const isHealthy = (rttMs === null || rttMs < 130) && (jitterBufMs === null || jitterBufMs < 80);

          if (isCongested) {
            rec.goodTicks = 0;
            if (rec.effectiveBitrate !== 64000) {
              rec.effectiveBitrate = 64000;
              updated = true;
            }
          } else if (isHealthy) {
            rec.goodTicks = (rec.goodTicks || 0) + 1;
            if (rec.goodTicks >= 2 && rec.effectiveBitrate < ceiling) {
              rec.goodTicks = 0;
              const nextStep = BITRATE_STEPS.find((b) => b > rec.effectiveBitrate && b <= ceiling) || ceiling;
              if (nextStep !== rec.effectiveBitrate) {
                rec.effectiveBitrate = nextStep;
                updated = true;
              }
            }
          }

          // --- Автоматический выбор маршрута P2P <-> TURN ---
          const tPref = peerTransportPref.get(remoteId) || { policy: 'all', testedTurn: false, p2pRtt: null };
          if (!tPref.testedTurn && rttMs !== null && (rec.iceState === 'connected' || rec.iceState === 'completed')) {
            if (tPref.policy === 'all' && routeType === 'P2P') {
              if (rttMs > P2P_HIGH_RTT_MS) {
                rec.highRttStreak = (rec.highRttStreak || 0) + 1;
                if (rec.highRttStreak >= 2) {
                  // Фиксируем плохой RTT на P2P и пробуем маршрут через TURN
                  peerTransportPref.set(remoteId, { policy: 'relay', testedTurn: false, p2pRtt: rttMs });
                  switchPeerTransportPolicy(remoteId, rec.name, 'relay');
                  return;
                }
              } else {
                rec.highRttStreak = 0;
              }
            } else if (tPref.policy === 'relay' && routeType === 'TURN' && typeof tPref.p2pRtt === 'number') {
              rec.turnProbeTicks = (rec.turnProbeTicks || 0) + 1;
              if (rec.turnProbeTicks >= 2) {
                const gainMs = tPref.p2pRtt - rttMs;
                if (gainMs >= TURN_MIN_GAIN_MS) {
                  // TURN дал ощутимый выигрыш — закрепляем TURN
                  peerTransportPref.set(remoteId, { policy: 'relay', testedTurn: true, p2pRtt: tPref.p2pRtt });
                  updated = true;
                } else {
                  // Разница незначительная — возвращаем прямой P2P
                  peerTransportPref.set(remoteId, { policy: 'all', testedTurn: true, p2pRtt: tPref.p2pRtt });
                  switchPeerTransportPolicy(remoteId, rec.name, 'all');
                  return;
                }
              }
            }
          }
        }
      } catch (e) {}
    }

    syncAllBitrates();
    if (updated) emitState();
  }

  async function switchPeerTransportPolicy(remoteId, remoteName, nextPolicy) {
    if (!activeCallId || status === 'offline') return;
    const oldRec = activePeers.get(remoteId);
    if (oldRec) {
      clearTimeout(oldRec.restartTimer);
      try { oldRec.dc?.close(); } catch (e) {}
      try { oldRec.pc?.close(); } catch (e) {}
      activePeers.delete(remoteId);
      pendingIce.delete(remoteId);
    }
    const newRec = await getOrCreateActivePeer(remoteId, remoteName, nextPolicy);
    if (newRec && !newRec.polite && newRec.triggerOffer) {
      newRec.triggerOffer(true);
    } else {
      sendSignal(remoteId, { kind: 'need_restart' });
    }
    emitState();
  }

  function startRtcStatsLoop() {
    if (rtcStatsTimer) return;
    rtcStatsTimer = setInterval(collectRtcStats, 1500);
  }

  function stopRtcStatsLoopIfIdle() {
    if (activePeers.size === 0 && rtcStatsTimer) {
      clearInterval(rtcStatsTimer);
      rtcStatsTimer = null;
    }
  }

  // --- 2. Шина присутствия и сигнализации ---
  function sendSignal(targetId, payload) {
    const msg = {
      v: 4,
      lobby: LOBBY_ROOM,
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

    if (sigWs && sigWs.readyState === WebSocket.OPEN && sigReady) {
      try {
        sigWs.send(JSON.stringify({
          type: 'message',
          room: LOBBY_ROOM,
          data: msg
        }));
      } catch (e) {}
    }
  }

  function connectSignalServer() {
    if (status === 'offline') return;
    clearTimeout(sigReconnectTimer);
    clearInterval(sigPingTimer);
    sigReady = false;

    const url = prefs.customWsUrl || DEFAULT_SIGNAL_WSS;
    try {
      const ws = new WebSocket(url);
      sigWs = ws;

      ws.onopen = () => {
        sigRetryMs = 1500;
        ws.send(JSON.stringify({ type: 'join', room: LOBBY_ROOM, peerId: myPeerId }));
        sigReady = true;
        if (status === 'connecting') {
          status = 'online';
          errorText = '';
          emitState();
        }
        sendSignal('*', { kind: 'presence' });

        sigPingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify({ type: 'ping' })); } catch (e) {}
          }
        }, 12000);
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        try {
          const pkt = JSON.parse(ev.data);
          const inner = (pkt && pkt.data && typeof pkt.data === 'object') ? pkt.data : pkt;
          if (inner && inner.lobby === LOBBY_ROOM) {
            handleIncomingSignal(inner);
          } else if (pkt && pkt.type === 'joined') {
            sendSignal('*', { kind: 'presence' });
          }
        } catch (e) {}
      };

      ws.onclose = () => {
        sigReady = false;
        clearInterval(sigPingTimer);
        if (status !== 'offline') {
          emitState();
          sigReconnectTimer = setTimeout(connectSignalServer, sigRetryMs);
          sigRetryMs = Math.min(8000, Math.round(sigRetryMs * 1.4));
        }
      };

      ws.onerror = () => {
        try { ws.close(); } catch (e) {}
      };
    } catch (e) {}
  }

  function startSignaling() {
    stopSignaling();

    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel(LOBBY_ROOM);
      bc.onmessage = (e) => handleIncomingSignal(e.data);
    }

    connectSignalServer();

    setTimeout(() => {
      if (status === 'connecting') {
        status = 'online';
        emitState();
      }
    }, 800);

    heartbeatTimer = setInterval(() => {
      if (status === 'offline') return;
      const now = Date.now();
      let changed = false;

      if ((!sigWs || sigWs.readyState === WebSocket.CLOSED) && !sigReconnectTimer) {
        connectSignalServer();
      }

      directory.forEach((user, id) => {
        const rec = activePeers.get(id);
        const hasLiveRtc = rec && (rec.iceState === 'connected' || rec.iceState === 'completed' || rec.iceState === 'checking');

        if (hasLiveRtc) {
          user.lastSeen = now;
          return;
        }

        if (now - user.lastSeen > 75000) {
          directory.delete(id);
          removeActivePeer(id);
          changed = true;
        }
      });

      if (activeCallId && activePeers.size === 0 && callStartedAt > 0 && (now - callStartedAt > 18000)) {
        activeCallId = '';
        callStartedAt = 0;
        peerTransportPref.clear();
        releaseLocalMic();
        errorText = 'Не удалось установить соединение за 18 сек. Попробуйте ещё раз.';
        changed = true;
      }

      if (changed) emitState();
      sendSignal('*', { kind: 'presence' });
    }, 4500);

    dcKeepAliveTimer = setInterval(() => {
      activePeers.forEach((rec) => {
        if (rec.dc && rec.dc.readyState === 'open') {
          try { rec.dc.send(JSON.stringify({ type: 'keepalive', ts: Date.now() })); } catch (e) {}
        }
      });
    }, 8000);
  }

  function stopSignaling() {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    clearInterval(dcKeepAliveTimer);
    dcKeepAliveTimer = null;
    clearTimeout(sigReconnectTimer);
    sigReconnectTimer = null;
    clearInterval(sigPingTimer);
    sigPingTimer = null;
    sigReady = false;
    if (bc) {
      try { bc.close(); } catch (e) {}
      bc = null;
    }
    if (sigWs) {
      try { sigWs.close(); } catch (e) {}
      sigWs = null;
    }
  }

  // --- 3. Захват микрофона и подмена трека на лету ---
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

  async function replaceAudioTrack(nextStream) {
    localStream = nextStream;
    const newTrack = nextStream?.getAudioTracks?.()[0];
    if (!newTrack) return;
    for (const rec of activePeers.values()) {
      const sender = rec.pc?.getSenders?.().find((s) => s.track?.kind === 'audio');
      if (sender && sender.replaceTrack) {
        try { await sender.replaceTrack(newTrack); } catch (e) {}
      }
    }
  }

  // --- 4. WebRTC P2P Mesh с авто-транспортом и мягким переподключением ---
  async function getOrCreateActivePeer(remoteId, remoteName, forcedPolicy = null) {
    if (activePeers.has(remoteId)) {
      const ex = activePeers.get(remoteId);
      if (remoteName) ex.name = remoteName;
      return ex;
    }
    if (pendingPeers.has(remoteId)) {
      return pendingPeers.get(remoteId);
    }
    if (activePeers.size >= MAX_ACTIVE_CALL_PEERS - 1) return null;

    const creationTask = (async () => {
      let stream = null;
      try {
        stream = await ensureLocalMic();
      } catch (micErr) {
        errorText = 'Микрофон недоступен — подключено в режиме прослушивания.';
      }

      if (!activeCallId) return null;

      const tPref = peerTransportPref.get(remoteId);
      const transportPolicy = forcedPolicy || tPref?.policy || 'all';

      const pc = new RTCPeerConnection({
        iceServers: DEFAULT_ICE_SERVERS,
        iceTransportPolicy: transportPolicy,
        iceCandidatePoolSize: 1
      });

      const polite = myPeerId.localeCompare(remoteId) < 0;
      const ceiling = getCeilingBitrate();
      const rec = {
        peerId: remoteId,
        name: remoteName || directory.get(remoteId)?.name || `Коллега #${remoteId.slice(-3)}`,
        pc,
        dc: null,
        iceState: 'checking',
        transportPolicy,
        routeType: transportPolicy === 'relay' ? 'TURN...' : '...',
        rttMs: null,
        jitterBufMs: null,
        effectiveBitrate: ceiling,
        highRttStreak: 0,
        turnProbeTicks: 0,
        goodTicks: 0,
        polite,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        reconnectAttempts: 0,
        restartTimer: null
      };
      activePeers.set(remoteId, rec);
      startRtcStatsLoop();

      if (stream) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      } else {
        pc.addTransceiver('audio', { direction: 'recvonly' });
      }

      if (!polite) {
        const dc = pc.createDataChannel('flow-voice', { ordered: true });
        bindDataChannel(rec, dc);
      } else {
        pc.ondatachannel = (ev) => bindDataChannel(rec, ev.channel);
      }

      const triggerOffer = async (iceRestart = false) => {
        if (rec.makingOffer) return;
        try {
          rec.makingOffer = true;
          const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
          if (pc.signalingState !== 'stable') return;
          offer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(offer.sdp, rec.effectiveBitrate) || offer.sdp;
          await pc.setLocalDescription(offer);
          sigStats.sdpTx += 1;
          sendSignal(remoteId, {
            kind: 'desc',
            description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }
          });
        } catch (e) {
        } finally {
          rec.makingOffer = false;
        }
      };

      pc.onnegotiationneeded = () => {
        if (!rec.polite || activePeers.get(remoteId)?.pc.remoteDescription) {
          triggerOffer(false);
        }
      };

      pc.onicecandidate = ({ candidate }) => {
        if (candidate) {
          sigStats.iceTx += 1;
          sendSignal(remoteId, { kind: 'ice', candidate });
        }
      };

      pc.ontrack = (ev) => {
        applyReceiverLowLatency(ev.receiver);
        const rStream = ev.streams?.[0] || new MediaStream([ev.track]);
        window.FlowVoiceDSP?.attachRemoteStream?.(remoteId, rStream, { name: rec.name });
        collectRtcStats();
        emitState();
      };

      pc.oniceconnectionstatechange = () => {
        const st = pc.iceConnectionState;
        rec.iceState = st;

        if (st === 'connected' || st === 'completed') {
          clearTimeout(rec.restartTimer);
          rec.restartTimer = null;
          rec.reconnectAttempts = 0;
          errorText = '';
          const dirUser = directory.get(remoteId);
          if (dirUser) dirUser.lastSeen = Date.now();
          collectRtcStats();
          emitState();
          return;
        }

        if (st === 'disconnected') {
          clearTimeout(rec.restartTimer);
          rec.restartTimer = setTimeout(() => {
            if (activePeers.has(remoteId) && pc.iceConnectionState === 'disconnected' && rec.reconnectAttempts < 3) {
              rec.reconnectAttempts += 1;
              if (!polite) triggerOffer(true);
              else sendSignal(remoteId, { kind: 'need_restart' });
            }
          }, 2000);
          emitState();
          return;
        }

        if (st === 'failed' || st === 'closed') {
          clearTimeout(rec.restartTimer);
          if (st === 'failed' && rec.reconnectAttempts < 3) {
            rec.reconnectAttempts += 1;
            if (!polite) triggerOffer(true);
            else sendSignal(remoteId, { kind: 'need_restart' });
            emitState();
            return;
          }
          if (st === 'failed') {
            errorText = `Связь с ${rec.name} прервана. Нажмите на имя для повторного вызова.`;
          }
          removeActivePeer(remoteId);
        }
      };

      rec.triggerOffer = triggerOffer;
      syncAllBitrates();
      emitState();
      return rec;
    })();

    pendingPeers.set(remoteId, creationTask);
    try {
      return await creationTask;
    } finally {
      pendingPeers.delete(remoteId);
    }
  }

  function bindDataChannel(rec, dc) {
    rec.dc = dc;
    dc.onmessage = (ev) => {
      const dirUser = directory.get(rec.peerId);
      if (dirUser) dirUser.lastSeen = Date.now();
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'knock') window.FlowVoiceDSP?.playKnockKnock?.();
      } catch (e) {}
    };
  }

  function removeActivePeer(remoteId) {
    const rec = activePeers.get(remoteId);
    if (!rec) return;
    clearTimeout(rec.restartTimer);
    try { rec.dc?.close(); } catch (e) {}
    try { rec.pc?.close(); } catch (e) {}
    window.FlowVoiceDSP?.detachRemoteStream?.(remoteId);
    activePeers.delete(remoteId);
    pendingIce.delete(remoteId);
    peerTransportPref.delete(remoteId);
    stopRtcStatsLoopIfIdle();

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
    const ceiling = getCeilingBitrate();
    activePeers.forEach((rec) => {
      if (rec.effectiveBitrate > ceiling) {
        rec.effectiveBitrate = ceiling;
      }
      const targetBitrate = rec.effectiveBitrate || ceiling;
      if (rec.appliedBitrate === targetBitrate) return;

      const sender = rec.pc?.getSenders?.().find((s) => s.track?.kind === 'audio');
      if (sender && sender.getParameters) {
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = targetBitrate;
          sender.setParameters(params)
            .then(() => { rec.appliedBitrate = targetBitrate; })
            .catch(() => {});
        } catch (e) {}
      }
    });
  }

  // --- 5. Обработка входящих сигналов ---
  async function handleIncomingSignal(msg) {
    if (!msg || msg.lobby !== LOBBY_ROOM || !msg.from || msg.from === myPeerId) return;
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

    if (msg.kind === 'need_restart') {
      const rec = activePeers.get(remoteId);
      if (rec && !rec.polite && rec.triggerOffer) rec.triggerOffer(true);
      return;
    }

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

      try {
        const readyForOffer = !rec.makingOffer && (pc.signalingState === 'stable' || rec.isSettingRemoteAnswerPending);
        const offerCollision = desc.type === 'offer' && !readyForOffer;

        rec.ignoreOffer = !rec.polite && offerCollision;
        if (rec.ignoreOffer) return;

        if (offerCollision && rec.polite) {
          await pc.setLocalDescription({ type: 'rollback' });
        }

        if (desc.sdp) {
          desc.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(desc.sdp, rec.effectiveBitrate) || desc.sdp;
        }

        rec.isSettingRemoteAnswerPending = desc.type === 'answer';
        await pc.setRemoteDescription(desc);
        rec.isSettingRemoteAnswerPending = false;

        const queued = pendingIce.get(remoteId);
        if (queued && queued.length) {
          pendingIce.delete(remoteId);
          for (const cand of queued) {
            try { await pc.addIceCandidate(cand); } catch (e) {}
          }
        }

        if (desc.type === 'offer') {
          const answer = await pc.createAnswer();
          answer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(answer.sdp, rec.effectiveBitrate) || answer.sdp;
          await pc.setLocalDescription(answer);
          sigStats.sdpTx += 1;
          sendSignal(remoteId, {
            kind: 'desc',
            description: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }
          });
        }
      } catch (err) {
        rec.isSettingRemoteAnswerPending = false;
      }
      emitState();
    } else if (msg.kind === 'ice' && msg.candidate) {
      sigStats.iceRx += 1;
      const rec = activePeers.get(remoteId);
      if (rec && rec.pc.remoteDescription) {
        try {
          await rec.pc.addIceCandidate(msg.candidate);
        } catch (err) {}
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
      errorText = 'Микрофон не найден или заблокирован — подключено в режиме прослушивания.';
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
      clearTimeout(rec?.restartTimer);
      try { rec?.dc?.close(); } catch (e) {}
      try { rec?.pc?.close(); } catch (e) {}
      window.FlowVoiceDSP?.detachRemoteStream?.(id);
    });
    activePeers.clear();
    pendingPeers.clear();
    pendingIce.clear();
    peerTransportPref.clear();
    stopRtcStatsLoopIfIdle();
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
    if (!['eco', 'standard', 'max', 'ultra'].includes(nextProfile)) return;
    prefs.profile = nextProfile;
    savePrefs();
    window.FlowVoiceDSP?.setProfile?.(nextProfile);
    const ceiling = getCeilingBitrate();
    activePeers.forEach((rec) => {
      rec.effectiveBitrate = ceiling;
      rec.appliedBitrate = 0;
    });
    syncAllBitrates();
    emitState();
  }

  function getState() {
    return {
      status,
      brokerConnected: sigReady,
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
        iceState: p.iceState,
        routeType: p.routeType || '...',
        rttMs: p.rttMs,
        jitterBufMs: p.jitterBufMs,
        effectiveBitrate: p.effectiveBitrate || getCeilingBitrate()
      }))
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (status === 'offline' || document.hidden) return;
    if (!sigWs || sigWs.readyState !== WebSocket.OPEN) {
      connectSignalServer();
    } else {
      sendSignal('*', { kind: 'presence' });
    }
  });

  window.addEventListener('beforeunload', () => goOffline());

  window.FlowVoiceNet = {
    goOnline,
    goOffline,
    connectToUser,
    hangupCall,
    sendKnockToCall,
    broadcastMuteState,
    setQualityProfile,
    replaceAudioTrack,
    updatePrefs: (patch) => {
      Object.assign(prefs, patch);
      savePrefs();
      emitState();
    },
    getState,
    onStateChange: (fn) => { onStateChangeCb = fn; }
  };
})();
