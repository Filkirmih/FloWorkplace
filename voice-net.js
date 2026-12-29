/**
 * Сетевой модуль P2P Mesh для «Осознанного чата» (voice-net.js)
 * PeerJS сигнализация (без своего бэкенда) + Google STUN + turn.evan-brass.net TURN,
 * комнаты до 5 участников, обмен именами по DataChannel и сигнал «Тук-Тук».
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_voice_net_v1';
  const MAX_SLOTS = 5;
  const PEERJS_URLS = [
    './vendor/peerjs/peerjs.min.js',
    'https://unpkg.com',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js'
  ];

  // Бесплатные STUN Google + публичный TURN turn.evan-brass.net для обхода сложных NAT
  const DEFAULT_ICE_SERVERS = [
    {
      urls: [
        'stun:google.com',
        'stun:google.com'
      ]
    },
    {
      urls: [
        'turn:turn.evan-brass.net',
        'turn:turn.evan-brass.net?transport=tcp',
        'turns:turn.evan-brass.net:443?transport=tcp'
      ],
      username: 'user',
      credential: 'password'
    }
  ];

  let prefs = loadPrefs();
  let peer = null;
  let peerLoadPromise = null;
  let status = 'offline'; // 'offline' | 'connecting' | 'online' | 'error'
  let errorText = '';
  let myPeerId = '';
  let mySlot = -1;
  let localStream = null;

  // Map<remotePeerId, { peerId, name, muted, call, conn, iceState, connectedAt }>
  const peers = new Map();
  let incomingKnock = null; // { call, remotePeerId, name }
  let onStateChangeCb = null;

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return {
        userName: typeof raw?.userName === 'string' && raw.userName.trim() ? raw.userName.trim() : '',
        roomCode: typeof raw?.roomCode === 'string' && raw.roomCode.trim() ? cleanRoomCode(raw.roomCode) : 'team-flow',
        profile: ['eco', 'standard', 'max'].includes(raw?.profile) ? raw.profile : 'standard',
        autoAcceptCalls: raw?.autoAcceptCalls !== false,
        customHost: typeof raw?.customHost === 'string' ? raw.customHost.trim() : '',
        customPort: Number(raw?.customPort) || 443
      };
    } catch (e) {
      return { userName: '', roomCode: 'team-flow', profile: 'standard', autoAcceptCalls: true, customHost: '', customPort: 443 };
    }
  }

  function savePrefs() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs)); } catch (e) {}
  }

  function cleanRoomCode(str) {
    return String(str || 'team-flow').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'team-flow';
  }

  function emitState() {
    if (typeof onStateChangeCb === 'function') {
      try { onStateChangeCb(getState()); } catch (e) {}
    }
  }

  // --- 1. Динамическая загрузка PeerJS без правки index.html ---
  function ensurePeerJsLib() {
    if (window.Peer) return Promise.resolve(window.Peer);
    if (peerLoadPromise) return peerLoadPromise;

    peerLoadPromise = (async () => {
      for (const url of PEERJS_URLS) {
        try {
          await new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = url;
            s.async = true;
            s.onload = () => (window.Peer ? resolve() : reject(new Error('Peer global missing')));
            s.onerror = () => reject(new Error('Failed to load ' + url));
            document.head.appendChild(s);
          });
          return window.Peer;
        } catch (e) {}
      }
      peerLoadPromise = null;
      throw new Error('Не удалось загрузить библиотеку WebRTC (PeerJS). Проверьте интернет.');
    })();

    return peerLoadPromise;
  }

  function buildPeerOptions() {
    const opts = {
      debug: 1,
      config: {
        iceServers: DEFAULT_ICE_SERVERS,
        iceCandidatePoolSize: 4
      }
    };
    if (prefs.customHost) {
      opts.host = prefs.customHost;
      opts.port = prefs.customPort || 443;
      opts.secure = opts.port === 443;
      opts.path = '/';
    }
    return opts;
  }

  function makeSlotId(room, slot) {
    return `fw-room-${cleanRoomCode(room)}-s${slot}`;
  }

  // --- 2. Поиск свободного слота в комнате (0..4) и регистрация в PeerJS ---
  async function claimRoomSlot(PeerCtor, roomCode) {
    for (let slot = 0; slot < MAX_SLOTS; slot++) {
      const candidateId = makeSlotId(roomCode, slot);
      try {
        const instance = await new Promise((resolve, reject) => {
          const p = new PeerCtor(candidateId, buildPeerOptions());
          const timer = setTimeout(() => {
            try { p.destroy(); } catch (e) {}
            reject(new Error('Таймаут подключения к сигнальному серверу'));
          }, 6500);

          p.once('open', () => {
            clearTimeout(timer);
            resolve(p);
          });
          p.once('error', (err) => {
            clearTimeout(timer);
            try { p.destroy(); } catch (e) {}
            reject(err);
          });
        });
        return { instance, slot, id: candidateId };
      } catch (err) {
        // Если слот уже занят другим участником — пробуем следующий
        if (err?.type === 'unavailable-id') continue;
        throw err;
      }
    }
    throw new Error(`Комната «${roomCode}» заполнена (максимум ${MAX_SLOTS} участников в P2P Mesh).`);
  }

  function getBitrateForProfile() {
    const dsp = window.FlowVoiceDSP;
    return dsp?.PROFILES?.[prefs.profile]?.bitrate || 128000;
  }

  function getSdpTransform() {
    const bitrate = getBitrateForProfile();
    return (sdp) => window.FlowVoiceDSP?.transformOpusSdp?.(sdp, bitrate) || sdp;
  }

  // --- 3. Управление пирами, DataChannel и MediaConnection ---
  function upsertPeerRecord(remoteId, patch = {}) {
    const prev = peers.get(remoteId) || {
      peerId: remoteId,
      name: `Участник #${remoteId.slice(-1)}`,
      muted: false,
      call: null,
      conn: null,
      iceState: 'new',
      connectedAt: Date.now()
    };
    const next = { ...prev, ...patch };
    peers.set(remoteId, next);
    emitState();
    return next;
  }

  function removePeerRecord(remoteId) {
    const rec = peers.get(remoteId);
    if (!rec) return;
    try { rec.call?.close(); } catch (e) {}
    try { rec.conn?.close(); } catch (e) {}
    window.FlowVoiceDSP?.detachRemoteStream?.(remoteId);
    peers.delete(remoteId);
    emitState();
  }

  function bindDataChannel(conn) {
    const remoteId = conn.peer;
    upsertPeerRecord(remoteId, { conn });

    const sendHello = () => {
      try {
        conn.send({
          type: 'hello',
          name: prefs.userName || `Участник #${mySlot + 1}`,
          muted: Boolean(window.FlowVoiceDSP?.getDiagnostics?.().micMuted)
        });
      } catch (e) {}
    };

    if (conn.open) sendHello();
    conn.on('open', sendHello);

    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'hello' || msg.type === 'state') {
        const cleanName = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 24) : null;
        const patch = {};
        if (cleanName) patch.name = cleanName;
        if (typeof msg.muted === 'boolean') patch.muted = msg.muted;
        upsertPeerRecord(remoteId, patch);
      } else if (msg.type === 'knock') {
        window.FlowVoiceDSP?.playKnockKnock?.();
      }
    });

    conn.on('close', () => {
      const rec = peers.get(remoteId);
      if (rec && !rec.call) removePeerRecord(remoteId);
    });
  }

  function bindMediaCall(call, isIncoming = false) {
    const remoteId = call.peer;
    const callerName = call.metadata?.name || peers.get(remoteId)?.name || `Участник #${remoteId.slice(-1)}`;
    upsertPeerRecord(remoteId, { call, name: callerName, iceState: 'checking' });

    if (isIncoming) {
      window.FlowVoiceDSP?.playKnockKnock?.();
      if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        try {
          const n = new Notification(`🔔 Тук-тук! Входит ${callerName}`, {
            body: `Голосовой чат · Комната «${prefs.roomCode}»`,
            tag: 'flow-voice-knock',
            renotify: true
          });
          n.onclick = () => { window.focus(); n.close(); };
        } catch (e) {}
      }
    }

    call.on('stream', (remoteStream) => {
      const rec = upsertPeerRecord(remoteId, { iceState: 'connected' });
      window.FlowVoiceDSP?.attachRemoteStream?.(remoteId, remoteStream, { name: rec.name });
    });

    call.on('close', () => removePeerRecord(remoteId));
    call.on('error', () => removePeerRecord(remoteId));

    // Отслеживаем ICE-состояние WebRTC для диагностики
    setTimeout(() => {
      const pc = call.peerConnection;
      if (pc) {
        pc.oniceconnectionstatechange = () => {
          if (peers.has(remoteId)) {
            upsertPeerRecord(remoteId, { iceState: pc.iceConnectionState });
            if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
              removePeerRecord(remoteId);
            }
          }
        };
      }
    }, 50);
  }

  function connectToExistingPeers(roomCode, ownSlot) {
    if (!peer || !localStream) return;
    for (let slot = 0; slot < MAX_SLOTS; slot++) {
      if (slot === ownSlot) continue;
      const targetId = makeSlotId(roomCode, slot);
      if (peers.has(targetId)) continue;

      try {
        const conn = peer.connect(targetId, { reliable: true });
        bindDataChannel(conn);

        const call = peer.call(targetId, localStream, {
          metadata: { name: prefs.userName || `Участник #${ownSlot + 1}` },
          sdpTransform: getSdpTransform()
        });
        if (call) bindMediaCall(call, false);
      } catch (e) {}
    }
  }

  // --- 4. Вход в эфир и выход ---
  async function joinRoom(userNameInput, roomCodeInput) {
    if (status === 'connecting') return;
    leaveRoom(true);

    const name = String(userNameInput || prefs.userName || '').trim().slice(0, 24);
    if (!name) {
      status = 'error';
      errorText = 'Введите ваше имя перед входом в голосовой чат.';
      emitState();
      return;
    }

    prefs.userName = name;
    prefs.roomCode = cleanRoomCode(roomCodeInput || prefs.roomCode);
    savePrefs();

    status = 'connecting';
    errorText = '';
    emitState();

    try {
      // Шаг 1: Захват микрофона и запуск каскадного денойзера
      localStream = await window.FlowVoiceDSP.startLocalMic(prefs.profile);

      // Шаг 2: Загрузка PeerJS и занятие свободного слота в комнате
      const PeerCtor = await ensurePeerJsLib();
      const claimed = await claimRoomSlot(PeerCtor, prefs.roomCode);
      peer = claimed.instance;
      mySlot = claimed.slot;
      myPeerId = claimed.id;

      // Шаг 3: Приём входящих DataChannel и аудиозвонков
      peer.on('connection', (conn) => bindDataChannel(conn));

      peer.on('call', (call) => {
        if (!prefs.autoAcceptCalls) {
          incomingKnock = {
            call,
            remotePeerId: call.peer,
            name: call.metadata?.name || `Участник #${call.peer.slice(-1)}`
          };
          window.FlowVoiceDSP?.playKnockKnock?.();
          emitState();
          return;
        }
        call.answer(localStream, { sdpTransform: getSdpTransform() });
        bindMediaCall(call, true);
      });

      peer.on('disconnected', () => {
        if (peer && !peer.destroyed) {
          try { peer.reconnect(); } catch (e) {}
        }
      });

      peer.on('error', (err) => {
        // Ошибка peer-unavailable штатна при опросе пустых слотов комнаты
        if (err?.type === 'peer-unavailable') {
          const m = String(err.message || '').match(/fw-room-[a-z0-9_-]+-s\d/);
          if (m && peers.has(m[0])) removePeerRecord(m[0]);
          return;
        }
        errorText = `Сетевой сбой WebRTC: ${err?.type || err?.message || 'ошибка соединения'}`;
        emitState();
      });

      status = 'online';
      window.FlowVoiceDSP?.playKnockKnock?.();
      emitState();

      // Шаг 4: Устанавливаем Mesh-соединения с уже сидящими в комнате участниками
      connectToExistingPeers(prefs.roomCode, mySlot);
    } catch (err) {
      leaveRoom(true);
      status = 'error';
      errorText = err?.name === 'NotAllowedError'
        ? 'Доступ к микрофону запрещён в настройках браузера.'
        : (err?.message || 'Не удалось подключиться к голосовому чату.');
      emitState();
    }
  }

  function acceptIncomingCall() {
    if (!incomingKnock || !localStream) return;
    const { call } = incomingKnock;
    incomingKnock = null;
    call.answer(localStream, { sdpTransform: getSdpTransform() });
    bindMediaCall(call, false);
    emitState();
  }

  function rejectIncomingCall() {
    if (!incomingKnock) return;
    try { incomingKnock.call.close(); } catch (e) {}
    incomingKnock = null;
    emitState();
  }

  function sendKnockToRoom() {
    window.FlowVoiceDSP?.playKnockKnock?.();
    peers.forEach((rec) => {
      if (rec.conn?.open) {
        try { rec.conn.send({ type: 'knock' }); } catch (e) {}
      }
    });
  }

  function broadcastMuteState(muted) {
    peers.forEach((rec) => {
      if (rec.conn?.open) {
        try { rec.conn.send({ type: 'state', muted: Boolean(muted) }); } catch (e) {}
      }
    });
  }

  function leaveRoom(silent = false) {
    incomingKnock = null;
    [...peers.keys()].forEach(removePeerRecord);
    if (peer) {
      try { peer.destroy(); } catch (e) {}
      peer = null;
    }
    window.FlowVoiceDSP?.stopLocalMic?.();
    localStream = null;
    myPeerId = '';
    mySlot = -1;
    status = 'offline';
    if (!silent) {
      errorText = '';
      emitState();
    }
  }

  function setQualityProfile(nextProfile) {
    if (!['eco', 'standard', 'max'].includes(nextProfile)) return;
    prefs.profile = nextProfile;
    savePrefs();
    window.FlowVoiceDSP?.setProfile?.(nextProfile);

    // Динамически обновляем битрейт Opus на активных WebRTC-отправителях
    const targetBitrate = getBitrateForProfile();
    peers.forEach((rec) => {
      const sender = rec.call?.peerConnection?.getSenders?.().find((s) => s.track?.kind === 'audio');
      if (sender && sender.getParameters) {
        try {
          const params = sender.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = targetBitrate;
          sender.setParameters(params).catch(() => {});
        } catch (e) {}
      }
    });
    emitState();
  }

  function getState() {
    return {
      status,
      errorText,
      myPeerId,
      mySlot,
      prefs: { ...prefs },
      incomingKnock: incomingKnock ? { remotePeerId: incomingKnock.remotePeerId, name: incomingKnock.name } : null,
      peers: [...peers.values()].map((p) => ({
        peerId: p.peerId,
        name: p.name,
        muted: p.muted,
        iceState: p.iceState
      }))
    };
  }

  window.addEventListener('beforeunload', () => leaveRoom(true));

  window.FlowVoiceNet = {
    joinRoom,
    leaveRoom,
    acceptIncomingCall,
    rejectIncomingCall,
    sendKnockToRoom,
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
