/**
 * Чистый аудио-движок реального времени для «Осознанного чата» (voice-dsp.js)
 * Прямой захват микрофона WebRTC (минимальная задержка, аппаратный AEC3/NS/AGC),
 * SDP-оптимизация Opus (mono, FEC, NACK) и пассивный VAD-анализатор речи.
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

  const remotePeers = new Map();
  let vadTimer = null;
  let onTelemetryCb = null;

  // --- 1. SDP-трансформер: чистый моно Opus + FEC + NACK ---
  function transformOpusSdp(sdp, targetBitrate = 128000) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    const lines = sdp.split('\r\n');
    let opusPt = null;

    for (const line of lines) {
      const m = line.match(/^a=rtpmap:(\d+)\s+opus\/48000\/2/i);
      if (m) {
        opusPt = m[1];
        break;
      }
    }
    if (!opusPt) return sdp;

    const fmtpPrefix = `a=fmtp:${opusPt} `;
    const nackLine = `a=rtcp-fb:${opusPt} nack`;
    let hasFmtp = false;
    let hasNack = false;

    const out = lines.map((line) => {
      if (line.startsWith(fmtpPrefix)) {
        hasFmtp = true;
        const params = line.slice(fmtpPrefix.length).split(';').map((s) => s.trim()).filter(Boolean);
        const map = new Map();
        params.forEach((p) => {
          const [k, v] = p.split('=');
          if (k) map.set(k.toLowerCase(), v ?? '');
        });
        map.set('stereo', '0');
        map.set('sprop-stereo', '0');
        map.set('useinbandfec', '1');
        map.set('maxaveragebitrate', String(targetBitrate));
        map.set('usedtx', '0');
        const rebuilt = [...map.entries()].map(([k, v]) => (v !== '' ? `${k}=${v}` : k)).join(';');
        return fmtpPrefix + rebuilt;
      }
      if (line === nackLine) hasNack = true;
      return line;
    });

    const rtpmapIdx = out.findIndex((l) => l.startsWith(`a=rtpmap:${opusPt} `));
    if (rtpmapIdx !== -1) {
      if (!hasNack) out.splice(rtpmapIdx + 1, 0, nackLine);
      if (!hasFmtp) {
        out.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}minptime=10;useinbandfec=1;stereo=0;sprop-stereo=0;maxaveragebitrate=${targetBitrate};usedtx=0`);
      }
    }
    return out.join('\r\n');
  }

  function ensureContext() {
    if (!ac) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      ac = new Ctx({ latencyHint: 'interactive' });
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  // --- 2. Прямой захват микрофона без промежуточных буферов ---
  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }

    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });

    rawMicStream.getAudioTracks().forEach((t) => {
      t.enabled = !micMuted;
    });

    return rawMicStream;
  }

  function stopLocalMic() {
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }
    if (ac && ac.state === 'running' && remotePeers.size === 0) {
      ac.suspend().catch(() => {});
    }
  }

  function setMicMuted(muted) {
    micMuted = Boolean(muted);
    if (rawMicStream) {
      rawMicStream.getAudioTracks().forEach((t) => {
        t.enabled = !micMuted;
      });
    }
  }

  function setProfile(nextProfile) {
    if (PROFILES[nextProfile]) profile = nextProfile;
  }

  // --- 3. Прямой приём через штатный <audio> (работает аппаратный AEC3 без эха и задержки) ---
  function attachRemoteStream(peerId, stream, meta = {}) {
    detachRemoteStream(peerId);

    const audioEl = new Audio();
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    audioEl.muted = false;
    audioEl.volume = 1.0;
    audioEl.play().catch(() => {});

    let source = null;
    let analyser = null;
    let buf = null;

    try {
      const ctx = ensureContext();
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      buf = new Float32Array(analyser.fftSize);
    } catch (e) {}

    remotePeers.set(peerId, {
      peerId,
      name: meta.name || peerId.slice(-4),
      stream,
      audioEl,
      source,
      analyser,
      buf,
      rms: 0,
      speaking: false,
      voiceFrames: 0,
      lastVoiceTs: 0
    });

    startVadLoop();
  }

  function detachRemoteStream(peerId) {
    const p = remotePeers.get(peerId);
    if (!p) return;
    try { p.source?.disconnect(); } catch (e) {}
    try { p.analyser?.disconnect(); } catch (e) {}
    if (p.audioEl) {
      p.audioEl.pause();
      p.audioEl.srcObject = null;
      p.audioEl = null;
    }
    p.stream = null;
    p.buf = null;
    remotePeers.delete(peerId);
    if (!remotePeers.size && vadTimer) {
      clearInterval(vadTimer);
      vadTimer = null;
    }
  }

  function startVadLoop() {
    if (vadTimer) return;
    const VAD_THRESHOLD = 0.018;
    const HANGOVER_MS = 400;

    vadTimer = setInterval(() => {
      if (!remotePeers.size) return;
      const now = performance.now();
      let speakersCount = 0;
      const snapshot = [];

      remotePeers.forEach((p) => {
        if (p.analyser && p.buf) {
          p.analyser.getFloatTimeDomainData(p.buf);
          let sum = 0;
          for (let i = 0; i < p.buf.length; i++) sum += p.buf[i] * p.buf[i];
          p.rms = Math.sqrt(sum / p.buf.length);

          if (p.rms >= VAD_THRESHOLD) {
            p.voiceFrames += 1;
            if (p.voiceFrames >= 2) {
              p.speaking = true;
              p.lastVoiceTs = now;
            }
          } else {
            p.voiceFrames = 0;
            if (p.speaking && now - p.lastVoiceTs > HANGOVER_MS) {
              p.speaking = false;
            }
          }
        }
        if (p.speaking) speakersCount += 1;
        snapshot.push({
          peerId: p.peerId,
          name: p.name,
          rms: Number(p.rms.toFixed(4)),
          speaking: p.speaking,
          pan: 0
        });
      });

      if (typeof onTelemetryCb === 'function') {
        onTelemetryCb({
          profile,
          activeTier: 'native',
          bitrate: PROFILES[profile].bitrate,
          overlapActive: false,
          activeSpeakersCount: speakersCount,
          peers: snapshot
        });
      }
    }, 60);
  }

  // --- 4. Короткий сигнал «Тук-Тук» ---
  function playKnockKnock() {
    const ctx = ensureContext();
    window.FlowWorkspace?.emit('media:duck', { hold: 1800 });
    window.FlowMedia?.duck?.(1800);

    const strike = (offsetSec, baseFreq) => {
      const t = ctx.currentTime + offsetSec;
      const osc = ctx.createOscillator();
      const body = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq * 1.45, t);
      osc.frequency.exponentialRampToValueAtTime(baseFreq, t + 0.045);

      body.type = 'triangle';
      body.frequency.setValueAtTime(baseFreq * 0.5, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.36, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);

      osc.connect(gain);
      body.connect(gain);
      gain.connect(ctx.destination);

      osc.start(t);
      body.start(t);
      osc.stop(t + 0.16);
      body.stop(t + 0.16);
    };

    strike(0.02, 240);
    strike(0.24, 295);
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
    getDiagnostics: () => ({
      overlapActive: false,
      profile,
      activeTier: 'native',
      micMuted,
      remoteCount: remotePeers.size,
      peers: [...remotePeers.values()].map((p) => ({
        peerId: p.peerId,
        name: p.name,
        speaking: p.speaking,
        rms: Number(p.rms.toFixed(4)),
        pan: 0
      }))
    })
  };
})();
