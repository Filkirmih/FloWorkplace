/**
 * Базовый аудио-движок «Осознанного чата» (voice-dsp.js)
 * Захват микрофона -> студийная обработка AQC -> живой анализ уровня речи (VAD)
 * + гарантированное воспроизведение входящего звука через <audio> в Chrome/Яндекс.Браузере.
 */
(() => {
  'use strict';

  const PROFILES = {
    eco: { id: 'eco', label: 'Эконом', bitrate: 64000, latencyMs: 10 },
    standard: { id: 'standard', label: 'Стандарт', bitrate: 128000, latencyMs: 15 },
    max: { id: 'max', label: 'Максимум (HD)', bitrate: 256000, latencyMs: 20 }
  };

  let ac = null;
  let profile = 'standard';
  let micMuted = false;
  let rawMicStream = null;
  let processedMicStream = null;
  let micSourceNode = null;
  let micDestNode = null;
  let activeTier = 'native';

  const remotePeers = new Map();
  let telemetryTimer = null;
  let onTelemetryCb = null;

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
      ac = new Ctx({ latencyHint: 'interactive' });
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
    activeTier = 'native';
  }

  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    stopLocalMic();

    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });

    rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });

    // Подключаем студийный тракт AQC, если доступен AudioContext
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
        activeTier = 'aqc-dsp';
        return processedMicStream;
      }
    } catch (e) {
      cleanupMicNodes();
    }

    activeTier = 'native';
    return rawMicStream;
  }

  function stopLocalMic() {
    cleanupMicNodes();
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }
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
    window.FlowVoiceAQC?.setProfile?.(nextProfile);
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

    // Если говорят ровно 2 собеседника одновременно — разводим их в стерео L / R для разборчивости
    const overlapActive = speakingPeers.length === 2;
    if (overlapActive) {
      speakingPeers[0].pan = -0.68;
      speakingPeers[1].pan = 0.68;
    }

    const payload = {
      profile,
      activeTier,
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

    const tryPlay = () => {
      audioEl.play().catch(() => {});
    };
    tryPlay();

    // Подключаем пассивный анализатор уровня речи (VAD) без разрыва основного <audio>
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
        micMuted,
        remoteCount: remotePeers.size,
        peers: t.peers
      };
    }
  };
})();
