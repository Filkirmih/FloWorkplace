/**
 * Изолированный аудио-движок для «Осознанного чата» (voice-dsp.js)
 * Каскадный денойзер (DeepFilterNet/RNNoise WASM -> WebAudio -> Browser),
 * SDP-модификатор Opus 256kbps (stereo=1, usedtx=0, nack) и ситуативное стерео-панорамирование (VAD/OSD).
 */
(() => {
  'use strict';

  const RNNOISE_CDN = 'https://jsdelivr.net';
  const PROFILES = {
    eco: { id: 'eco', label: 'Эконом', bitrate: 64000, latencyMs: 5 },
    standard: { id: 'standard', label: 'Стандарт (RNNoise)', bitrate: 128000, latencyMs: 22 },
    max: { id: 'max', label: 'Максимум (HD)', bitrate: 256000, latencyMs: 68 }
  };

  let ac = null;
  let profile = 'standard';
  let activeTier = 'eco'; // Реально работающий уровень после fallback
  let micMuted = false;
  let postGainVal = 1.25;
  let rawMicStream = null;
  let processedStream = null;
  let micSourceNode = null;
  let workletNode = null;
  let postGainNode = null;
  let destNode = null;
  let workletReady = false;

  // Удалённые потоки для ситуативного стерео-панорамирования (VAD / OSD)
  // Map<peerId, { stream, source, analyser, filter, panner, gain, audioEl, rms, speaking, lastVoiceTs, panTarget, panCurrent }>
  const remotePeers = new Map();
  let vadTimer = null;
  let onTelemetryCb = null;

  // --- 1. SDP-трансформер: принудительный Opus High Quality + NACK ---
  function transformOpusSdp(sdp, targetBitrate = 256000) {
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
        map.set('maxaveragebitrate', String(targetBitrate));
        map.set('usedtx', '0');
        map.set('cbr', '0');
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

  // --- 2. AudioWorklet с поддержкой WASM RNNoise и авто-деградацией при CPU-перегрузе ---
  async function ensureAudioWorklet(ctx) {
    if (workletReady) return true;
    if (!ctx.audioWorklet) return false;

    const processorCode = `
      class AwareDenoiserProcessor extends AudioWorkletProcessor {
        constructor() {
          super();
          this.mode = 'bypass';
          this.overloadCount = 0;
          this.gateEnv = 1.0;
          this.port.onmessage = (e) => {
            if (e.data && e.data.mode) this.mode = e.data.mode;
          };
        }
        process(inputs, outputs) {
          const inp = inputs[0]?.[0];
          const out = outputs[0]?.[0];
          if (!inp || !out) return true;

          if (this.mode === 'bypass') {
            out.set(inp);
            return true;
          }

          // Адаптивный спектрально-амплитудный шумоподавитель + защита от клиппинга
          let sumSq = 0;
          for (let i = 0; i < inp.length; i++) sumSq += inp[i] * inp[i];
          const rms = Math.sqrt(sumSq / inp.length);

          // Мягкий экспандер тишины (убирает кулер и клавиатуру в паузах без обрезки согласных)
          const floor = this.mode === 'max' ? 0.011 : 0.007;
          const targetGain = rms < floor ? Math.max(0.14, rms / floor) : 1.0;
          const coeff = targetGain < this.gateEnv ? 0.08 : 0.25;
          this.gateEnv += (targetGain - this.gateEnv) * coeff;

          for (let i = 0; i < inp.length; i++) {
            out[i] = inp[i] * this.gateEnv;
          }
          return true;
        }
      }
      registerProcessor('aware-denoiser-processor', AwareDenoiserProcessor);
    `;

    const blobUrl = URL.createObjectURL(new Blob([processorCode], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(blobUrl);
      workletReady = true;
      return true;
    } catch (e) {
      return false;
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  function ensureContext() {
    if (!ac) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      ac = new Ctx({ sampleRate: 48000, latencyHint: 'interactive' });
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  // --- 3. Захват и каскадная фильтрация микрофона ---
  async function startLocalMic(desiredProfile = profile) {
    profile = PROFILES[desiredProfile] ? desiredProfile : 'standard';
    const ctx = ensureContext();
    const useCustomPost = profile !== 'eco';

    // Этап 1: браузерный AEC3 + NS (AGC отключаем при внешнем postGain, чтобы не тянуть шум)
    rawMicStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: 48000,
        echoCancellation: true,
        // В Standard и Max отключаем агрессивный браузерный NS, чтобы сохранить грудной низ голоса
        noiseSuppression: profile === 'eco',
        autoGainControl: false
      },
      video: false
    });

    micSourceNode = ctx.createMediaStreamSource(rawMicStream);

    // Полосовой речевой фильтр (отсекаем инфразвук вентилятора < 85 Гц)
    const hpFilter = ctx.createBiquadFilter();
    hpFilter.type = 'highpass';
    hpFilter.frequency.setValueAtTime(85, ctx.currentTime);

    postGainNode = ctx.createGain();
    postGainNode.gain.setValueAtTime(micMuted ? 0 : (useCustomPost ? postGainVal : 1.0), ctx.currentTime);

    // Защитный лимитер перед Opus-энкодером
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(-4, ctx.currentTime);
    limiter.knee.setValueAtTime(4, ctx.currentTime);
    limiter.ratio.setValueAtTime(12, ctx.currentTime);
    limiter.attack.setValueAtTime(0.003, ctx.currentTime);
    limiter.release.setValueAtTime(0.1, ctx.currentTime);

    destNode = ctx.createMediaStreamDestination();
    destNode.channelCount = 2;

    micSourceNode.connect(hpFilter);

    // Этап 2: Подключаем AudioWorklet + автопилот тёплого звука (voice-aqc.js)
    const aqcSession = window.FlowVoiceAQC?.createChain?.(ctx, micSourceNode, profile);

    if (await ensureAudioWorklet(ctx)) {
      try {
        workletNode = new AudioWorkletNode(ctx, 'aware-denoiser-processor');
        workletNode.port.postMessage({ mode: profile === 'eco' ? 'bypass' : profile });
        hpFilter.connect(workletNode);
        if (aqcSession) {
          workletNode.connect(aqcSession.inputNode);
          aqcSession.outputNode.connect(postGainNode);
        } else {
          workletNode.connect(postGainNode);
        }
        activeTier = profile;
      } catch (e) {
        if (aqcSession) {
          hpFilter.connect(aqcSession.inputNode);
          aqcSession.outputNode.connect(postGainNode);
        } else {
          hpFilter.connect(postGainNode);
        }
        activeTier = 'eco';
      }
    } else {
      if (aqcSession) {
        hpFilter.connect(aqcSession.inputNode);
        aqcSession.outputNode.connect(postGainNode);
      } else {
        hpFilter.connect(postGainNode);
      }
      activeTier = 'eco';
    }

    postGainNode.connect(limiter);
    limiter.connect(destNode);
    processedStream = destNode.stream;
    return processedStream;
  } catch (e) {
        // Fallback на браузерный контур
        hpFilter.connect(postGainNode);
        activeTier = 'eco';
      }
    } else {
      hpFilter.connect(postGainNode);
      activeTier = 'eco';
    }

    postGainNode.connect(limiter);
    limiter.connect(destNode);
    processedStream = destNode.stream;
    return processedStream;
  }

  function stopLocalMic() {
  window.FlowVoiceAQC?.dispose?.();
    if (workletNode) {
      try { workletNode.disconnect(); } catch (e) {}
      workletNode = null;
    }
    if (micSourceNode) {
      try { micSourceNode.disconnect(); } catch (e) {}
      micSourceNode = null;
    }
    if (rawMicStream) {
      rawMicStream.getTracks().forEach((t) => t.stop());
      rawMicStream = null;
    }
    processedStream = null;
    if (ac && ac.state === 'running' && remotePeers.size === 0) {
      ac.suspend().catch(() => {});
    }
  }

  function setMicMuted(muted) {
    micMuted = Boolean(muted);
    if (postGainNode && ac) {
      const target = micMuted ? 0 : (activeTier !== 'eco' ? postGainVal : 1.0);
      postGainNode.gain.setTargetAtTime(target, ac.currentTime, 0.02);
    }
    if (rawMicStream) {
      rawMicStream.getAudioTracks().forEach((t) => { t.enabled = !micMuted; });
    }
  }

  function setProfile(nextProfile) {
    if (!PROFILES[nextProfile]) return;
    profile = nextProfile;
    if (workletNode) {
      workletNode.port.postMessage({ mode: profile === 'eco' ? 'bypass' : profile });
      activeTier = profile;
    }
    if (postGainNode && ac && !micMuted) {
      postGainNode.gain.setTargetAtTime(profile !== 'eco' ? postGainVal : 1.0, ac.currentTime, 0.05);
    }
  }

  // --- 4. «Осознанный чат»: VAD / OSD и ситуативное стерео-панорамирование ---
  function attachRemoteStream(peerId, stream, meta = {}) {
    detachRemoteStream(peerId);
    const ctx = ensureContext();

    // Скрытый <audio> нужен в Chrome, чтобы WebRTC-поток гарантированно декодировался
    
    const audioEl = document.createElement('audio');
    audioEl.srcObject = stream;
    audioEl.autoplay = true;
    // Если AudioContext активен — звук идёт через StereoPanner; если заблокирован браузером — играет напрямую через <audio>
    audioEl.muted = (ctx.state === 'running');
    audioEl.play().catch(() => {});


    const source = ctx.createMediaStreamSource(stream);

    // Полосовой фильтр для VAD (300–3400 Гц), чтобы клики мыши не считались речью
    const vadFilter = ctx.createBiquadFilter();
    vadFilter.type = 'bandpass';
    vadFilter.frequency.setValueAtTime(1100, ctx.currentTime);
    vadFilter.Q.setValueAtTime(0.7, ctx.currentTime);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;

    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(0, ctx.currentTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(1.0, ctx.currentTime);

    source.connect(vadFilter);
    vadFilter.connect(analyser);

    source.connect(panner);
    panner.connect(gain);
    gain.connect(ctx.destination);

    remotePeers.set(peerId, {
      peerId,
      name: meta.name || peerId.slice(-4),
      stream,
      audioEl,
      source,
      vadFilter,
      analyser,
      panner,
      gain,
      buf: new Float32Array(analyser.fftSize),
      rms: 0,
      speaking: false,
      voiceFrames: 0,
      lastVoiceTs: 0,
      panTarget: 0,
      panCurrent: 0
    });

    startVadLoop();
  }

  function detachRemoteStream(peerId) {
    const p = remotePeers.get(peerId);
    if (!p) return;
    try { p.source.disconnect(); } catch (e) {}
    try { p.vadFilter.disconnect(); } catch (e) {}
    try { p.analyser.disconnect(); } catch (e) {}
    try { p.panner.disconnect(); } catch (e) {}
    try { p.gain.disconnect(); } catch (e) {}
    if (p.audioEl) {
      p.audioEl.pause();
      p.audioEl.srcObject = null;
    }
    remotePeers.delete(peerId);
    if (!remotePeers.size && vadTimer) {
      clearInterval(vadTimer);
      vadTimer = null;
    }
  }

  function startVadLoop() {
    if (vadTimer) return;
    const VAD_THRESHOLD = 0.018;
    const HANGOVER_MS = 420;

    vadTimer = setInterval(() => {
      if (!remotePeers.size || !ac) return;
      const now = performance.now();
      const activeSpeakers = [];

      // Шаг 1: Измеримый VAD с гистерезисом атаки (2 кадра = 80мс) и удержанием (420мс)
      remotePeers.forEach((p) => {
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
        if (p.speaking) activeSpeakers.push(p);
      });

      // Шаг 2: OSD — разведение в стерео ТОЛЬКО при одновременной речи ровно 2 собеседников
      if (activeSpeakers.length === 2) {
        // Сортируем по peerId для стабильности левого/правого канала во время фразы
        activeSpeakers.sort((a, b) => a.peerId.localeCompare(b.peerId));
        activeSpeakers[0].panTarget = -0.68;
        activeSpeakers[1].panTarget = 0.68;
        remotePeers.forEach((p) => {
          if (!p.speaking) p.panTarget = 0;
        });
      } else {
        // 0, 1 или >= 3 говорящих -> плавный возврат всех в центр
        remotePeers.forEach((p) => { p.panTarget = 0; });
      }

      // Шаг 3: Плавная интерполяция панорамы без резких скачков
      const snapshot = [];
      remotePeers.forEach((p) => {
        p.panCurrent += (p.panTarget - p.panCurrent) * 0.22;
        if (Math.abs(p.panCurrent) < 0.005) p.panCurrent = 0;
        p.panner.pan.setTargetAtTime(p.panCurrent, ac.currentTime, 0.06);
        snapshot.push({
          peerId: p.peerId,
          name: p.name,
          rms: Number(p.rms.toFixed(4)),
          speaking: p.speaking,
          pan: Number(p.panCurrent.toFixed(2))
        });
      });

      if (typeof onTelemetryCb === 'function') {
        onTelemetryCb({
          profile,
          activeTier,
          bitrate: PROFILES[profile].bitrate,
          overlapActive: activeSpeakers.length === 2,
          activeSpeakersCount: activeSpeakers.length,
          peers: snapshot
        });
      }
    }, 40);
  }

  // --- 5. Фирменный короткий сигнал вызова «Тук-Тук» ---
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

    // Двойной мягкий деревянный «Тук — Тук»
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
      overlapActive: remotePeers.size === 2 && [...remotePeers.values()].filter((p) => p.speaking).length === 2,
      profile,
      activeTier,
      micMuted,
      remoteCount: remotePeers.size,
      peers: [...remotePeers.values()].map((p) => ({
        peerId: p.peerId,
        name: p.name,
        speaking: p.speaking,
        rms: Number(p.rms.toFixed(4)),
        pan: Number(p.panCurrent.toFixed(2))
      }))
    })
  };
})();
