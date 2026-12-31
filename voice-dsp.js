/**
 * Базовый аудио-движок «Осознанного чата» (voice-dsp.js)
 * По умолчанию — эталонный прямой WebRTC-тракт браузера (0 задержки).
 * В разговоре 1 на 1 выводит голос собеседника напрямую через <audio> (0 задержки Web Audio),
 * а при подключении 2+ собеседников бесшовно включает физическое стерео-панорамирование
 * (StereoPannerNode) с закреплением стороны за каждым участником.
 */
(() => {
  'use strict';

  const AQC_PREF_KEY = 'flow_voice_aqc_enabled_v1';

  const PROFILES = {
    eco: { id: 'eco', label: 'Эконом', bitrate: 64000, latencyMs: 10 },
    standard: { id: 'standard', label: 'Стандарт', bitrate: 128000, latencyMs: 15 },
    max: { id: 'max', label: 'Максимум (HD)', bitrate: 192000, latencyMs: 20 }
  };

  let ac = null;
  let profile = 'standard';
  let aqcEnabled = loadAqcPref();
  let micMuted = false;
  let rawMicStream = null;
  let processedMicStream = null;
  let micSourceNode = null;
  let micDestNode = null;
  let activeTier = 'webrtc-native-3a';

  const remotePeers = new Map();
  let nextSlotCounter = 0;
  let telemetryTimer = null;
  let onTelemetryCb = null;

  function loadAqcPref() {
    try {
      return localStorage.getItem(AQC_PREF_KEY) === '1';
    } catch (e) {
      return false; // По умолчанию ВЫКЛ (чистая стартовая точка)
    }
  }

  function saveAqcPref(val) {
    try {
      localStorage.setItem(AQC_PREF_KEY, val ? '1' : '0');
    } catch (e) {}
  }

  function transformOpusSdp(sdp, targetBitrate = 128000) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    const lines = sdp.split('\r\n');
    let opusPt = null;
    for (const line of lines) {
      const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000\/2/i);
      if (m) { opusPt = m[1]; break; }
    }
    if (!opusPt) return sdp;

    const fmtpPrefix = `a=fmtp:${opusPt} `;
    const out = lines.map((line) => {
      if (line.startsWith(fmtpPrefix)) {
        const params = line.slice(fmtpPrefix.length).split(';').map((s) => s.trim()).filter(Boolean);
        const map = new Map();
        params.forEach((p) => {
          const [k, v] = p.split('=');
          if (k) map.set(k.toLowerCase(), v ?? '');
        });
        map.set('useinbandfec', '1');
        map.set('minptime', '10');
        map.set('ptime', '20');
        map.set('stereo', '0');
        map.set('sprop-stereo', '0');
        map.set('maxaveragebitrate', String(targetBitrate));
        return fmtpPrefix + [...map.entries()].map(([k, v]) => (v !== '' ? `${k}=${v}` : k)).join(';');
      }
      return line;
    });
    return out.join('\r\n');
  }

  function ensureContext() {
    if (!ac) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ac = new Ctx({ latencyHint: 'interactive' });
      ac.onstatechange = () => {
        if (ac && ac.state === 'suspended' && (remotePeers.size > 0 || rawMicStream)) {
          ac.resume().catch(() => {});
        }
        syncRemoteRoutingMode();
      };
    }
    if (ac.state === 'suspended') {
      ac.resume().catch(() => {});
    }
    return ac;
  }

  function syncRemoteRoutingMode() {
    const webAudioRunning = Boolean(ac && ac.state === 'running');
    // В разговоре 1 на 1 (1 собеседник) всегда используем прямой <audio> без задержки Web Audio
    const useStereoGraph = webAudioRunning && remotePeers.size >= 2;

    remotePeers.forEach((p) => {
      if (p.gainNode && ac) {
        const targetGain = useStereoGraph ? 1.0 : 0.0;
        if (Math.abs(p.gainNode.gain.value - targetGain) > 0.01) {
          p.gainNode.gain.setValueAtTime(targetGain, ac.currentTime);
        }
      }
      if (p.audioEl) {
        if (p.audioEl.paused) {
          p.audioEl.play().catch(() => {});
        }
        p.audioEl.muted = Boolean(useStereoGraph && p.panner);
      }
    });
  }

  function unlockAudioOnce() {
    if (ac && ac.state === 'suspended') {
      ac.resume().then(syncRemoteRoutingMode).catch(() => {});
    }
    syncRemoteRoutingMode();
  }

  document.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  document.addEventListener('keydown', unlockAudioOnce, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (ac && ac.state === 'suspended' && (remotePeers.size > 0 || rawMicStream)) {
      ac.resume().then(syncRemoteRoutingMode).catch(() => {});
    }
  });

  function cleanupAqcGraph() {
    window.FlowVoiceAQC?.dispose?.();
    if (micSourceNode) {
      try { micSourceNode.disconnect(); } catch (e) {}
      micSourceNode = null;
    }
    if (micDestNode) {
      try { micDestNode.disconnect(); } catch (e) {}
      micDestNode = null;
    }
    processedMicStream = null;
    activeTier = 'webrtc-native-3a';
  }

  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    stopLocalMic();

    // Если AQC включён — отключаем только браузерный autoGainControl, чтобы не было конфликта двух AGC
    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: !aqcEnabled
      },
      video: false
    });

    rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });

    // По умолчанию (AQC выключен) отдаём прямой поток без AudioContext (0 задержки)
    if (!aqcEnabled || !window.FlowVoiceAQC) {
      activeTier = 'webrtc-native-3a';
      return rawMicStream;
    }

    try {
      const ctx = ensureContext();
      if (!ctx) throw new Error('No AudioContext');
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (ctx.state !== 'running') {
        throw new Error('AudioContext suspended');
      }

      micSourceNode = ctx.createMediaStreamSource(rawMicStream);
      micDestNode = ctx.createMediaStreamDestination();
      const aqcSession = window.FlowVoiceAQC.createChain(ctx, micSourceNode);
      micSourceNode.connect(aqcSession.inputNode);
      aqcSession.outputNode.connect(micDestNode);

      processedMicStream = micDestNode.stream;
      processedMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
      activeTier = 'aqc-autopilot';
      return processedMicStream;
    } catch (e) {
      cleanupAqcGraph();
      activeTier = 'webrtc-native-3a';
      return rawMicStream;
    }
  }

  function stopLocalMic() {
    cleanupAqcGraph();
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }
  }

  async function setAqcEnabled(enabled) {
    aqcEnabled = Boolean(enabled);
    saveAqcPref(aqcEnabled);

    // Если звонок активен — переключаем поток на лету без разрыва связи
    if (rawMicStream && window.FlowVoiceNet?.replaceAudioTrack) {
      try {
        const nextStream = await startLocalMic(profile);
        await window.FlowVoiceNet.replaceAudioTrack(nextStream);
      } catch (e) {}
    }
    emitTelemetry();
  }

  function setMicMuted(muted) {
    micMuted = Boolean(muted);
    if (rawMicStream) {
      rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
    }
    if (processedMicStream) {
      processedMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
    }
  }

  function setProfile(nextProfile) {
    if (!PROFILES[nextProfile]) return;
    profile = nextProfile;
    emitTelemetry();
  }

  function startTelemetryLoop() {
    if (telemetryTimer) return;
    telemetryTimer = setInterval(emitTelemetry, 120);
  }

  function stopTelemetryLoopIfIdle() {
    if (remotePeers.size === 0 && telemetryTimer) {
      clearInterval(telemetryTimer);
      telemetryTimer = null;
      nextSlotCounter = 0;
    }
  }

  function assignStableSlot() {
    const used = new Set();
    remotePeers.forEach((p) => used.add(p.slotIndex));
    if (!used.has(0)) return 0; // Левый канал (-0.68)
    if (!used.has(1)) return 1; // Правый канал (+0.68)
    return nextSlotCounter++;
  }

  function emitTelemetry() {
    if (ac && ac.state === 'suspended' && (remotePeers.size > 0 || rawMicStream)) {
      ac.resume().catch(() => {});
    }

    const peerStats = [];
    const speakingPeers = [];
    const statByPeer = new Map();

    remotePeers.forEach((p) => {
      let rms = 0;
      if (p.analyser && p.timeBuf && ac && ac.state === 'running') {
        p.analyser.getFloatTimeDomainData(p.timeBuf);
        let sumSq = 0;
        for (let i = 0; i < p.timeBuf.length; i++) {
          const v = p.timeBuf[i];
          sumSq += v * v;
        }
        rms = Math.sqrt(sumSq / p.timeBuf.length);
      }

      if (rms > 0.016) {
        p.holdFrames = 5;
      } else if (p.holdFrames > 0) {
        p.holdFrames -= 1;
      }

      const speaking = p.holdFrames > 0;
      const item = {
        peerId: p.peerId,
        name: p.name,
        slotIndex: p.slotIndex,
        rms,
        speaking,
        pan: 0
      };
      peerStats.push(item);
      statByPeer.set(p.peerId, item);
      if (speaking) speakingPeers.push(item);
    });

    const overlapActive = speakingPeers.length === 2;
    if (overlapActive) {
      // Закрепляем постоянную сторону за каждым собеседником по его slotIndex
      speakingPeers.sort((a, b) => a.slotIndex - b.slotIndex);
      speakingPeers[0].pan = -0.68;
      speakingPeers[1].pan = 0.68;
    }

    const now = ac ? ac.currentTime : 0;
    remotePeers.forEach((p, peerId) => {
      const targetPan = statByPeer.get(peerId)?.pan ?? 0;
      if (p.panner && ac && ac.state === 'running') {
        if (Math.abs(p.currentPan - targetPan) > 0.01) {
          p.currentPan = targetPan;
          p.panner.pan.setTargetAtTime(targetPan, now, 0.09);
        }
      }
    });

    syncRemoteRoutingMode();

    const payload = {
      profile,
      activeTier,
      aqcEnabled,
      bitrate: PROFILES[profile].bitrate,
      overlapActive,
      activeSpeakersCount: speakingPeers.length,
      peers: peerStats
    };

    if (typeof onTelemetryCb === 'function') {
      try { onTelemetryCb(payload); } catch (e) {}
    }
    return payload;
  }

  function attachRemoteStream(peerId, stream, meta = {}) {
    const existing = remotePeers.get(peerId);
    const preservedSlot = existing ? existing.slotIndex : assignStableSlot();
    detachRemoteStream(peerId);

    let srcNode = null;
    let analyser = null;
    let timeBuf = null;
    let panner = null;
    let gainNode = null;

    try {
      const ctx = ensureContext();
      if (!ctx) throw new Error('No AudioContext');
      srcNode = ctx.createMediaStreamSource(stream);

      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.4;
      timeBuf = new Float32Array(analyser.fftSize);

      panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(0, ctx.currentTime);

      gainNode = ctx.createGain();
      // В 1x1 (пока это единственный собеседник) gainNode = 0, звук идёт напрямую через <audio>
      gainNode.gain.setValueAtTime(0.0, ctx.currentTime);

      srcNode.connect(analyser);
      analyser.connect(panner);
      panner.connect(gainNode);
      gainNode.connect(ctx.destination);
    } catch (e) {
      srcNode = null;
      analyser = null;
      panner = null;
      gainNode = null;
    }

    const audioEl = document.createElement('audio');
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.muted = false;
    audioEl.volume = 1.0;
    audioEl.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none;';
    document.body.appendChild(audioEl);

    audioEl.play().catch(() => {});

    remotePeers.set(peerId, {
      peerId,
      name: meta.name || peerId.slice(-4),
      slotIndex: preservedSlot,
      stream,
      audioEl,
      srcNode,
      analyser,
      timeBuf,
      panner,
      gainNode,
      currentPan: 0,
      holdFrames: 0
    });

    syncRemoteRoutingMode();
    startTelemetryLoop();
    emitTelemetry();
  }

  function detachRemoteStream(peerId) {
    const p = remotePeers.get(peerId);
    if (!p) return;
    if (p.srcNode) {
      try { p.srcNode.disconnect(); } catch (e) {}
    }
    if (p.analyser) {
      try { p.analyser.disconnect(); } catch (e) {}
    }
    if (p.panner) {
      try { p.panner.disconnect(); } catch (e) {}
    }
    if (p.gainNode) {
      try { p.gainNode.disconnect(); } catch (e) {}
    }
    if (p.audioEl) {
      p.audioEl.pause();
      p.audioEl.srcObject = null;
      p.audioEl.remove();
    }
    remotePeers.delete(peerId);
    syncRemoteRoutingMode();
    stopTelemetryLoopIfIdle();
    emitTelemetry();
  }

  function playKnockKnock() {
    try {
      const ctx = ensureContext();
      if (!ctx) return;
      const strike = (offsetSec, baseFreq) => {
        const t = ctx.currentTime + offsetSec;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq * 1.4, t);
        osc.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.045);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.32, t + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.16);
      };
      strike(0.02, 240);
      strike(0.24, 295);
    } catch (e) {}
  }

  window.FlowVoiceDSP = {
    PROFILES,
    transformOpusSdp,
    startLocalMic,
    stopLocalMic,
    setMicMuted,
    setProfile,
    setAqcEnabled,
    isAqcEnabled: () => aqcEnabled,
    attachRemoteStream,
    detachRemoteStream,
    playKnockKnock,
    onTelemetry: (fn) => { onTelemetryCb = fn; },
    getDiagnostics: () => {
      const t = emitTelemetry();
      return {
        overlapActive: t.overlapActive,
        profile,
        activeTier,
        aqcEnabled,
        micMuted,
        remoteCount: remotePeers.size,
        peers: t.peers
      };
    }
  };
})();
