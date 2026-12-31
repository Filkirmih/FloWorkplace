/**
 * Базовый аудио-движок «Осознанного чата» (voice-dsp.js)
 * Режим Pure Fullband 48 кГц (без обрезания частот и агрессивного шумодава)
 * + живой анализ уровня речи (VAD) и гарантированное воспроизведение в Chrome/Яндекс.Браузере.
 */
(() => {
  'use strict';

  const PREFS_KEY = 'flow_voice_dsp_prefs_v1';

  const PROFILES = {
    eco: { id: 'eco', label: 'Эконом', bitrate: 64000, latencyMs: 10 },
    standard: { id: 'standard', label: 'Стандарт', bitrate: 128000, latencyMs: 15 },
    max: { id: 'max', label: 'HD Pure', bitrate: 192000, latencyMs: 10 }
  };

  let ac = null;
  let profile = 'standard';
  let headphonesMode = loadHeadphonesPref();
  let micMuted = false;
  let rawMicStream = null;
  let processedMicStream = null;
  let micSourceNode = null;
  let micDestNode = null;
  let activeTier = 'fullband-raw';

  const remotePeers = new Map();
  let telemetryTimer = null;
  let onTelemetryCb = null;

  function loadHeadphonesPref() {
    try {
      const saved = localStorage.getItem(PREFS_KEY);
      return saved === '1';
    } catch (e) {
      return false;
    }
  }

  function saveHeadphonesPref(val) {
    try {
      localStorage.setItem(PREFS_KEY, val ? '1' : '0');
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
        // Fullband 48 кГц без обрезания спектра и без откусывания начала фраз (usedtx=0)
        map.set('maxplaybackrate', '48000');
        map.set('sprop-maxcapturerate', '48000');
        map.set('useinbandfec', '1');
        map.set('usedtx', '0');
        map.set('cbr', '0');
        map.set('minptime', '10');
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
      ac = new Ctx({ latencyHint: 'interactive', sampleRate: 48000 });
    }
    if (ac.state === 'suspended') {
      ac.resume().catch(() => {});
    }
    return ac;
  }

  function unlockAudioOnce() {
    if (ac && ac.state === 'suspended') {
      ac.resume().catch(() => {});
    }
    remotePeers.forEach((p) => {
      if (p.audioEl && p.audioEl.paused) {
        p.audioEl.play().catch(() => {});
      }
    });
  }

  document.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
  document.addEventListener('keydown', unlockAudioOnce, { passive: true });

  function cleanupMicNodes() {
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
    activeTier = 'fullband-raw';
  }

  function buildAudioConstraints(desiredProfile, inHeadphones) {
    // В режиме наушников или в профиле HD отключаем браузерные фильтры, которые режут высокие частоты
    const bypassBrowserDsp = Boolean(inHeadphones);
    const softNoiseControl = !bypassBrowserDsp && desiredProfile === 'eco';

    return {
      sampleRate: { ideal: 48000 },
      sampleSize: { ideal: 16 },
      channelCount: { ideal: 1 },
      echoCancellation: !bypassBrowserDsp,
      noiseSuppression: softNoiseControl,
      autoGainControl: false
    };
  }

  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    stopLocalMic();

    const constraints = buildAudioConstraints(profile, headphonesMode);
    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: constraints,
      video: false
    });

    rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });

    // В режиме наушников или в профиле HD Pure отдаём чистый 48 кГц поток напрямую без сатурации и АРУ
    const usePureDirect = headphonesMode || profile === 'max' || window.FlowVoiceAQC?.getMode?.() === 'bypass';
    if (usePureDirect) {
      activeTier = headphonesMode ? 'pure-48k-headphones' : 'pure-48k';
      return rawMicStream;
    }

    try {
      const ctx = ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      if (window.FlowVoiceAQC && ctx.state === 'running') {
        micSourceNode = ctx.createMediaStreamSource(rawMicStream);
        micDestNode = ctx.createMediaStreamDestination();
        const aqcSession = window.FlowVoiceAQC.createChain(ctx, micSourceNode, profile);
        micSourceNode.connect(aqcSession.inputNode);
        aqcSession.outputNode.connect(micDestNode);

        processedMicStream = micDestNode.stream;
        processedMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
        activeTier = 'aqc-48k';
        return processedMicStream;
      }
    } catch (e) {
      cleanupMicNodes();
    }

    activeTier = 'pure-48k';
    return rawMicStream;
  }

  function stopLocalMic() {
    cleanupMicNodes();
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }
  }

  async function setHeadphonesMode(enabled) {
    headphonesMode = Boolean(enabled);
    saveHeadphonesPref(headphonesMode);

    if (headphonesMode) {
      window.FlowVoiceAQC?.setMode?.('bypass');
    }

    // Если звонок уже идёт — плавно подменяем аудиотрек без разрыва связи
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

  async function setProfile(nextProfile) {
    if (!PROFILES[nextProfile]) return;
    profile = nextProfile;
    if (nextProfile === 'max') {
      window.FlowVoiceAQC?.setMode?.('bypass');
    } else {
      window.FlowVoiceAQC?.setProfile?.(nextProfile);
    }

    if (rawMicStream && window.FlowVoiceNet?.replaceAudioTrack) {
      try {
        const nextStream = await startLocalMic(profile);
        await window.FlowVoiceNet.replaceAudioTrack(nextStream);
      } catch (e) {}
    }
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
    }
  }

  function emitTelemetry() {
    const peerStats = [];
    const speakingPeers = [];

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
        rms,
        speaking,
        pan: 0
      };
      peerStats.push(item);
      if (speaking) speakingPeers.push(item);
    });

    const overlapActive = speakingPeers.length === 2;
    if (overlapActive) {
      speakingPeers[0].pan = -0.68;
      speakingPeers[1].pan = 0.68;
    }

    const payload = {
      profile,
      activeTier,
      headphonesMode,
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
    detachRemoteStream(peerId);

    const audioEl = document.createElement('audio');
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    audioEl.playsInline = true;
    audioEl.muted = false;
    audioEl.volume = 1.0;
    audioEl.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none;';
    document.body.appendChild(audioEl);

    audioEl.play().catch(() => {});

    let analyser = null;
    let timeBuf = null;
    let analyserSrc = null;
    try {
      const ctx = ensureContext();
      analyserSrc = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.4;
      analyserSrc.connect(analyser);
      timeBuf = new Float32Array(analyser.fftSize);
    } catch (e) {}

    remotePeers.set(peerId, {
      peerId,
      name: meta.name || peerId.slice(-4),
      stream,
      audioEl,
      analyserSrc,
      analyser,
      timeBuf,
      holdFrames: 0
    });

    startTelemetryLoop();
    emitTelemetry();
  }

  function detachRemoteStream(peerId) {
    const p = remotePeers.get(peerId);
    if (!p) return;
    if (p.analyserSrc) {
      try { p.analyserSrc.disconnect(); } catch (e) {}
    }
    if (p.analyser) {
      try { p.analyser.disconnect(); } catch (e) {}
    }
    if (p.audioEl) {
      p.audioEl.pause();
      p.audioEl.srcObject = null;
      p.audioEl.remove();
    }
    remotePeers.delete(peerId);
    stopTelemetryLoopIfIdle();
    emitTelemetry();
  }

  function playKnockKnock() {
    try {
      const ctx = ensureContext();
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
    setHeadphonesMode,
    isHeadphonesMode: () => headphonesMode,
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
        headphonesMode,
        micMuted,
        remoteCount: remotePeers.size,
        peers: t.peers
      };
    }
  };
})();
