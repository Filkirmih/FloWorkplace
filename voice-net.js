/**
 * Сетевой модуль P2P Mesh для «Осознанного чата» (voice-net.js)
 * Без сторонних библиотек и своего сервера:
 * 1) Нативный WebRTC (RTCPeerConnection) + Opus 256kbps (stereo=1, usedtx=0, nack)
 * 2) Сигнализация через бесплатные WSS-трекеры (OpenWebTorrent) + локальный BroadcastChannel
 * 3) NAT-обход: Google STUN + бесплатный TURN turn.evan-brass.net
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_voice_net_v1';
  const MAX_PEERS = 5;

  // Бесплатные публичные WebSocket-трекеры для обмена SDP/ICE без своего сервера
  const WSS_TRACKERS = [
    'wss://' + 'tracker.' + 'openwebtorrent.com',
    'wss://' + 'tracker.' + 'btorrent.xyz',
    'wss://' + 'tracker.' + 'files.fm:7073/announce'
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
  let status = 'offline'; // 'offline' | 'connecting' | 'online' | 'error'
  let errorText = '';
  let myPeerId = 'fw_' + Math.random().toString(36).slice(2, 10);
  let localStream = null;

  // Сигнальные каналы
  let bc = null;
  const sockets = new Map(); // url -> { ws, ready, timer }
  let announceTimer = null;
  let roomInfoHash = '';

  // Map<remoteId, { peerId, name, muted, pc, dc, iceState, polite, makingOffer, ignoreOffer }>
  const peers = new Map();
  let incomingKnock = null;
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

  // Детерминированный 20-байтный info_hash из кода комнаты для WebTorrent-трекера
  async function makeInfoHash(roomCode) {
    const data = new TextEncoder().encode('flow-workplace-voice-v1:' + roomCode);
    const hashBuf = await crypto.subtle.digest('SHA-1', data);
    const bytes = new Uint8Array(hashBuf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return bin;
  }

  function getBitrateForProfile() {
    return window.FlowVoiceDSP?.PROFILES?.[prefs.profile]?.bitrate || 128000;
  }

  // --- 1. Транспорт сигнализации (BroadcastChannel + WSS Trackers) ---
  function sendSignal(targetId, payload) {
    const msg = {
      v: 1,
      room: prefs.roomCode,
      from: myPeerId,
      to: targetId || '*',
      name: prefs.userName,
      ...payload
    };

    // 1. Локальная шина между вкладками (0 мс задержка)
    if (bc) {
      try { bc.postMessage(msg); } catch (e) {}
    }

    // 2. Публичные WSS-трекеры для связи через интернет
    const jsonStr = JSON.stringify(msg);
    sockets.forEach((entry) => {
      if (entry.ws && entry.ws.readyState === WebSocket.OPEN) {
        try {
          entry.ws.send(JSON.stringify({
            action: 'announce',
            info_hash: roomInfoHash,
            peer_id: myPeerId.padEnd(20, '0').slice(0, 20),
            numwant: MAX_PEERS,
            uploaded: 0,
            downloaded: 0,
            left: 1,
            offers: [{
              offer_id: myPeerId + '_' + Date.now(),
              offer: { type: 'offer', sdp: jsonStr }
            }]
          }));
        } catch (e) {}
      }
    });
  }

  function connectWssTracker(url) {
    if (sockets.has(url)) return;
    const entry = { ws: null, ready: false, timer: null };
    sockets.set(url, entry);

    const openWs = () => {
      if (status === 'offline') return;
      try {
        const ws = new WebSocket(url);
        entry.ws = ws;

        ws.onopen = () => {
          entry.ready = true;
          if (status === 'connecting') {
            status = 'online';
            errorText = '';
            window.FlowVoiceDSP?.playKnockKnock?.();
            emitState();
          }
          sendSignal('*', { kind: 'presence' });
        };

        ws.onmessage = (ev) => {
          try {
            const pkt = JSON.parse(ev.data);
            // Трекер пересылает чужие announce-пакеты в поле offer.sdp
            const rawSdp = pkt?.offer?.sdp;
            if (typeof rawSdp === 'string' && rawSdp.startsWith('{')) {
              handleIncomingSignal(JSON.parse(rawSdp));
            }
          } catch (e) {}
        };

        ws.onclose = () => {
          entry.ready = false;
          if (status !== 'offline') {
            entry.timer = setTimeout(openWs, 3500);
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

    // Локальный BroadcastChannel работает мгновенно даже без интернета
    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel('fw_voice_sig_' + prefs.roomCode);
      bc.onmessage = (e) => handleIncomingSignal(e.data);
    }

    const urls = prefs.customHost
      ? [`wss://${prefs.customHost}:${prefs.customPort || 443}`]
      : WSS_TRACKERS;

    urls.forEach(connectWssTracker);

    // Через 1.2 сек переводим в online даже если WSS ещё греется (локально уже работает)
    setTimeout(() => {
      if (status === 'connecting') {
        status = 'online';
        errorText = '';
        window.FlowVoiceDSP?.playKnockKnock?.();
        emitState();
        sendSignal('*', { kind: 'presence' });
      }
    }, 1200);

    announceTimer = setInterval(() => {
      if (status === 'online') sendSignal('*', { kind: 'presence' });
    }, 5000);
  }

  function stopSignaling() {
    clearInterval(announceTimer);
    announceTimer = null;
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

  // --- 2. Нативный WebRTC P2P Mesh (Perfect Negotiation + Opus 256k) ---
  function getOrCreatePeer(remoteId, remoteName) {
    if (peers.has(remoteId)) {
      const ex = peers.get(remoteId);
      if (remoteName) ex.name = remoteName;
      return ex;
    }
    if (peers.size >= MAX_PEERS - 1) return null;

    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS,
      iceCandidatePoolSize: 4
    });

    // Polite peer определяется лексикографически для разрешения коллизий SDP
    const polite = myPeerId.localeCompare(remoteId) < 0;
    const rec = {
      peerId: remoteId,
      name: remoteName || `Участник #${remoteId.slice(-3)}`,
      muted: false,
      pc,
      dc: null,
      iceState: 'new',
      polite,
      makingOffer: false,
      ignoreOffer: false
    };
    peers.set(remoteId, rec);

    if (localStream) {
      localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
    }

    // DataChannel для имён, mute-статусов и сигнала «Тук-Тук»
    if (!polite) {
      const dc = pc.createDataChannel('flow-meta', { ordered: true });
      bindDataChannel(rec, dc);
    } else {
      pc.ondatachannel = (ev) => bindDataChannel(rec, ev.channel);
    }

    pc.onnegotiationneeded = async () => {
      try {
        rec.makingOffer = true;
        const offer = await pc.createOffer();
        offer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(offer.sdp, getBitrateForProfile()) || offer.sdp;
        await pc.setLocalDescription(offer);
        sendSignal(remoteId, { kind: 'desc', description: pc.localDescription });
      } catch (e) {
      } finally {
        rec.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) {
        sendSignal(remoteId, { kind: 'ice', candidate });
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      window.FlowVoiceDSP?.attachRemoteStream?.(remoteId, stream, { name: rec.name });
      window.FlowVoiceDSP?.playKnockKnock?.();
      emitState();
    };

    pc.oniceconnectionstatechange = () => {
      rec.iceState = pc.iceConnectionState;
      emitState();
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') {
        removePeer(remoteId);
      }
    };

    emitState();
    return rec;
  }

  function bindDataChannel(rec, dc) {
    rec.dc = dc;
    dc.onopen = () => {
      try {
        dc.send(JSON.stringify({
          type: 'hello',
          name: prefs.userName,
          muted: Boolean(window.FlowVoiceDSP?.getDiagnostics?.().micMuted)
        }));
      } catch (e) {}
    };
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'hello' || msg.type === 'state') {
          if (msg.name) rec.name = String(msg.name).slice(0, 24);
          if (typeof msg.muted === 'boolean') rec.muted = msg.muted;
          emitState();
        } else if (msg.type === 'knock') {
          window.FlowVoiceDSP?.playKnockKnock?.();
        }
      } catch (e) {}
    };
  }

  async function handleIncomingSignal(msg) {
    if (!msg || msg.room !== prefs.roomCode || !msg.from || msg.from === myPeerId) return;
    if (msg.to !== '*' && msg.to !== myPeerId) return;
    if (status === 'offline') return;

    const remoteId = msg.from;
    const remoteName = typeof msg.name === 'string' ? msg.name.trim().slice(0, 24) : '';

    if (msg.kind === 'leave') {
      removePeer(remoteId);
      return;
    }

    if (msg.kind === 'presence') {
      const isNew = !peers.has(remoteId);
      const rec = getOrCreatePeer(remoteId, remoteName);
      if (rec && isNew) {
        sendSignal(remoteId, { kind: 'presence' });
      }
      return;
    }

    const rec = getOrCreatePeer(remoteId, remoteName);
    if (!rec) return;
    const pc = rec.pc;

    try {
      if (msg.kind === 'desc' && msg.description) {
        const desc = msg.description;
        const offerCollision = desc.type === 'offer' && (rec.makingOffer || pc.signalingState !== 'stable');
        rec.ignoreOffer = !rec.polite && offerCollision;
        if (rec.ignoreOffer) return;

        if (desc.sdp) {
          desc.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(desc.sdp, getBitrateForProfile()) || desc.sdp;
        }
        await pc.setRemoteDescription(desc);

        if (desc.type === 'offer') {
          const answer = await pc.createAnswer();
          answer.sdp = window.FlowVoiceDSP?.transformOpusSdp?.(answer.sdp, getBitrateForProfile()) || answer.sdp;
          await pc.setLocalDescription(answer);
          sendSignal(remoteId, { kind: 'desc', description: pc.localDescription });
        }
      } else if (msg.kind === 'ice' && msg.candidate) {
        try {
          await pc.addIceCandidate(msg.candidate);
        } catch (err) {
          if (!rec.ignoreOffer) throw err;
        }
      }
    } catch (e) {}
  }

  function removePeer(remoteId) {
    const rec = peers.get(remoteId);
    if (!rec) return;
    try { rec.dc?.close(); } catch (e) {}
    try { rec.pc?.close(); } catch (e) {}
    window.FlowVoiceDSP?.detachRemoteStream?.(remoteId);
    peers.delete(remoteId);
    emitState();
  }

  // --- 3. Публичный API для voice-ui.js ---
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
      localStream = await window.FlowVoiceDSP.startLocalMic(prefs.profile);
      roomInfoHash = await makeInfoHash(prefs.roomCode);
      startSignaling();
    } catch (err) {
      leaveRoom(true);
      status = 'error';
      errorText = err?.name === 'NotAllowedError'
        ? 'Доступ к микрофону запрещён в настройках браузера.'
        : (err?.message || 'Не удалось запустить микрофон.');
      emitState();
    }
  }

  function sendKnockToRoom() {
    window.FlowVoiceDSP?.playKnockKnock?.();
    peers.forEach((rec) => {
      if (rec.dc?.readyState === 'open') {
        try { rec.dc.send(JSON.stringify({ type: 'knock' })); } catch (e) {}
      }
    });
  }

  function broadcastMuteState(muted) {
    peers.forEach((rec) => {
      if (rec.dc?.readyState === 'open') {
        try { rec.dc.send(JSON.stringify({ type: 'state', muted: Boolean(muted) })); } catch (e) {}
      }
    });
  }

  function leaveRoom(silent = false) {
    if (status !== 'offline') {
      sendSignal('*', { kind: 'leave' });
    }
    stopSignaling();
    [...peers.keys()].forEach(removePeer);
    window.FlowVoiceDSP?.stopLocalMic?.();
    localStream = null;
    incomingKnock = null;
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

    const targetBitrate = getBitrateForProfile();
    peers.forEach((rec) => {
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
    emitState();
  }

  function getState() {
    return {
      status,
      errorText,
      myPeerId,
      prefs: { ...prefs },
      incomingKnock,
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
    acceptIncomingCall: () => {},
    rejectIncomingCall: () => {},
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
