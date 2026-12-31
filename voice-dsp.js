/**
 * Базовый аудио-движок «Осознанного чата» (voice-dsp.js)
 * Нейросетевое шумоподавление RNNoise WASM (48 кГц, 10 мс) + плавный VAD Noise Gate (0 шума в тишине)
 * + автоматический fallback на нативный WebRTC 3A браузера.
 */
(() => {
  'use strict';

  const RNNOISE_CDN_URL = 'https://jsdelivr.net';
  const RNNOISE_FRAME_SIZE = 480; // 10 мс при 48000 Гц
  const INT16_SCALE = 32768;

  const PROFILES = {
    eco: { id: 'eco', label: 'Эконом', bitrate: 64000, latencyMs: 10 },
    standard: { id: 'standard', label: 'Стандарт', bitrate: 128000, latencyMs: 15 },
    max: { id: 'max', label: 'Максимум (HD)', bitrate: 192000, latencyMs: 10 }
  };

  let ac = null;
  let profile = 'standard';
  let micMuted = false;
  let rawMicStream = null;
  let processedMicStream = null;
  let activeTier = 'rnnoise-loading';

  let rnnoiseLibPromise = null;
  let rnnoiseNode = null;
  let rnnoiseState = null;
  let micSourceNode = null;
  let micDestNode = null;
  let lastLocalVad = 0;

  const remotePeers = new Map();
  let telemetryTimer = null;
  let onTelemetryCb = null;

  function loadRnnoiseModule() {
    if (!rnnoiseLibPromise) {
      rnnoiseLibPromise = import(RNNOISE_CDN_URL)
        .then((mod) => mod.Rnnoise.load())
        .catch((err) => {
          rnnoiseLibPromise = null;
          throw err;
        });
    }
    return rnnoiseLibPromise;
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
        map.set('maxplaybackrate', '48000');
        map.set('sprop-maxcapturerate', '48000');
        map.set('useinbandfec', '1');
        map.set('usedtx', '0');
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

  function cleanupRnnoiseGraph() {
    if (rnnoiseNode) {
      try { rnnoiseNode.disconnect(); } catch (e) {}
      rnnoiseNode.onaudioprocess = null;
      rnnoiseNode = null;
    }
    if (rnnoiseState) {
      try { rnnoiseState.destroy(); } catch (e) {}
      rnnoiseState = null;
    }
    if (micSourceNode) {
      try { micSourceNode.disconnect(); } catch (e) {}
      micSourceNode = null;
    }
    if (micDestNode) {
      try { micDestNode.disconnect(); } catch (e) {}
      micDestNode = null;
    }
    processedMicStream = null;
    lastLocalVad = 0;
  }

  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    stopLocalMic();

    try {
      // Отключаем штатный NS и AGC браузера, чтобы RNNoise получил чистый спектр 48 кГц,
      // но оставляем echoCancellation против акустической петли колонок
      rawMicStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: { ideal: 48000 },
          channelCount: { ideal: 1 },
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false
        },
        video: false
      });

      const ctx = ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      const rnnoise = await loadRnnoiseModule();
      if (ctx.state !== 'running') {
        throw new Error('AudioContext suspended');
      }

      rnnoiseState = rnnoise.createDenoiseState();
      micSourceNode = ctx.createMediaStreamSource(rawMicStream);
      micDestNode = ctx.createMediaStreamDestination();

      // Буфер 1024 сэмпла (~21 мс) с внутренним кольцевым FIFO по 480 сэмплов для RNNoise
      const procNode = ctx.createScriptProcessor(1024, 1, 1);
      rnnoiseNode = procNode;

      const inRing = new Float32Array(4096);
      const outRing = new Float32Array(4096);
      let inWrite = 0;
      let inRead = 0;
      let outWrite = 0;
      let outRead = 0;

      const frameBuf = new Float32Array(RNNOISE_FRAME_SIZE);
      let gateGain = 0;
      let holdSamples = 0;
      const HOLD_LIMIT = Math.round(48000 * 0.16); // 160 мс удержания после окончания слова

      procNode.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const output = ev.outputBuffer.getChannelData(0);

        if (micMuted || !rnnoiseState) {
          output.fill(0);
          lastLocalVad = 0;
          return;
        }

        // Записываем входные сэмплы в кольцевой буфер
        for (let i = 0; i < input.length; i++) {
          inRing[inWrite & 4095] = input[i];
          inWrite++;
        }

        // Обрабатываем полные кадры по 480 сэмплов (10 мс) через RNNoise WASM
        while (inWrite - inRead >= RNNOISE_FRAME_SIZE) {
          for (let i = 0; i < RNNOISE_FRAME_SIZE; i++) {
            // RNNoise ожидает амплитуду в масштабе 16-битного PCM (-32768 .. +32767)
            frameBuf[i] = inRing[inRead & 4095] * INT16_SCALE;
            inRead++;
          }

          const vadProb = rnnoiseState.processFrame(frameBuf);
          lastLocalVad = vadProb;

          if (vadProb >= 0.35) {
            holdSamples = HOLD_LIMIT;
          } else if (holdSamples > 0) {
            holdSamples -= RNNOISE_FRAME_SIZE;
          }

          const targetGate = holdSamples > 0 ? 1.0 : 0.0;
          const step = targetGate > gateGain ? 0.015 : 0.0025; // Плавное открытие и закрытие гейта без щелчков

          for (let i = 0; i < RNNOISE_FRAME_SIZE; i++) {
            if (gateGain < targetGate) {
              gateGain = Math.min(targetGate, gateGain + step);
            } else if (gateGain > targetGate) {
              gateGain = Math.max(targetGate, gateGain - step);
            }
            outRing[outWrite & 4095] = (frameBuf[i] / INT16_SCALE) * gateGain;
            outWrite++;
          }
        }

        // Отдаём очищенные сэмплы в выходной поток
        for (let i = 0; i < output.length; i++) {
          if (outWrite - outRead > 0) {
            output[i] = outRing[outRead & 4095];
            outRead++;
          } else {
            output[i] = 0;
          }
        }
      };

      micSourceNode.connect(procNode);
      procNode.connect(micDestNode);

      processedMicStream = micDestNode.stream;
      processedMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
      activeTier = 'rnnoise-wasm+gate';
      return processedMicStream;
    } catch (err) {
      // Fallback: если CDN недоступен или AudioContext заблокирован, включаем штатный WebRTC 3A браузера
      cleanupRnnoiseGraph();
      if (rawMicStream) {
        rawMicStream.getTracks().forEach((t) => t.stop());
        rawMicStream = null;
      }

      rawMicStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
      rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
      activeTier = 'webrtc-fallback-3a';
      return rawMicStream;
    }
  }

  function stopLocalMic() {
    cleanupRnnoiseGraph();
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
      localVad: Number(lastLocalVad.toFixed(2)),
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
        localVad: t.localVad,
        micMuted,
        remoteCount: remotePeers.size,
        peers: t.peers
      };
    }
  };
})();
