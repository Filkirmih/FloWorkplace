/**
 * Audio Quality Controller (voice-aqc.js)
 * Автопилот студийного качества речи:
 * - Измерение только сырого входа (Sidechain AnalyserNode) без feedback-петли
 * - Адаптивная калибровка шумового пола и речи (сохраняется в localStorage)
 * - 3-слойный контроллер: Классификация (гистерезис) -> Deadband -> Плавные рампы + Guardrails
 */
(() => {
  'use strict';

  const CALIB_STORAGE_KEY = 'flow_voice_aqc_calib_v1';
  const TICK_MS = 180;
  const RAMP_SEC = 0.32;

  // Целевые профили сценариев
  const SCENARIOS = {
    warm: {
      id: 'warm',
      label: 'Тёплый 1×1',
      targetWarmthDelta: 3.0,   // Желаемая разница НЧ (100-240 Гц) к СЧ (1-2.6 кГц)
      presenceDb: 0.5,
      airDb: 1.0,
      compRatio: 2.0,
      compThreshold: -22,
      warmthPct: 18
    },
    intelligible: {
      id: 'intelligible',
      label: 'Разборчивый (наложение)',
      targetWarmthDelta: 0.5,   // Меньше низа, чтобы голоса не сливались
      presenceDb: 2.5,          // Подъём 2.2 кГц для читаемости
      airDb: 1.5,
      compRatio: 2.8,
      compThreshold: -20,
      warmthPct: 0              // Без сатурации при наложении голосов
    },
    safe: {
      id: 'safe',
      label: 'Защитный (шум/клип)',
      targetWarmthDelta: -1.0,  // Прибираем гул при низком SNR
      presenceDb: 1.5,
      airDb: 0.0,
      compRatio: 2.2,
      compThreshold: -24,
      warmthPct: 0
    }
  };

  // Жёсткие предохранители (Guardrails) и мёртвые зоны (Deadbands)
  const GUARDRAILS = {
    lowDb: [-3.0, 4.5],
    presenceDb: [-1.0, 4.0],
    deEssDb: [-5.0, 0.0],
    gainLinear: [0.65, 1.45] // примерно от -3.7 дБ до +3.2 дБ поверх нативного сигнала
  };

  const DEADBAND = {
    lowDb: 0.6,
    presenceDb: 0.4,
    gainLinear: 0.06
  };

  let session = null;

  function loadCalibration() {
    try {
      const raw = JSON.parse(localStorage.getItem(CALIB_STORAGE_KEY) || 'null');
      if (raw && Number.isFinite(raw.noiseFloorRms) && Number.isFinite(raw.speechRms)) {
        return raw;
      }
    } catch (e) {}
    return {
      noiseFloorRms: 0.004,
      speechRms: 0.075,
      baseWarmthDelta: 0,
      calibratedSamples: 0
    };
  }

  function saveCalibration(calib) {
    try {
      localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify({
        noiseFloorRms: Number(calib.noiseFloorRms.toFixed(6)),
        speechRms: Number(calib.speechRms.toFixed(5)),
        baseWarmthDelta: Number(calib.baseWarmthDelta.toFixed(2)),
        calibratedSamples: calib.calibratedSamples
      }));
    } catch (e) {}
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function createWarmthCurve(warmthPct = 18, samples = 2048) {
    const curve = new Float32Array(samples);
    const k = clamp(warmthPct, 0, 100) / 100;
    if (k <= 0.01) {
      for (let i = 0; i < samples; i++) curve[i] = (i * 2) / (samples - 1) - 1;
      return curve;
    }
    const drive = 1.0 + k * 0.22;
    const asym = k * 0.03;
    const norm = Math.tanh(drive);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      curve[i] = clamp(Math.tanh(x * drive + asym * x * x) / norm, -1, 1);
    }
    return curve;
  }

  function avgBandDb(freqBins, sampleRate, fftSize, fLow, fHigh) {
    const binHz = sampleRate / fftSize;
    const i0 = Math.max(1, Math.floor(fLow / binHz));
    const i1 = Math.min(freqBins.length - 1, Math.ceil(fHigh / binHz));
    if (i1 <= i0) return -100;
    let sumLin = 0;
    let count = 0;
    for (let i = i0; i <= i1; i++) {
      const db = freqBins[i];
      if (Number.isFinite(db) && db > -130) {
        sumLin += Math.pow(10, db / 10);
        count += 1;
      }
    }
    return (count === 0 || sumLin <= 0) ? -100 : 10 * Math.log10(sumLin / count);
  }

  function createChain(audioCtx, rawSourceNode) {
    dispose();

    const sr = audioCtx.sampleRate || 48000;
    const fftSize = 2048;

    // 1. SIDECHAIN: измеряем ТОЛЬКО сырой вход, параллельно основной цепи
    const sidechainAnalyser = audioCtx.createAnalyser();
    sidechainAnalyser.fftSize = fftSize;
    sidechainAnalyser.smoothingTimeConstant = 0.45;
    rawSourceNode.connect(sidechainAnalyser);

    const timeBuf = new Float32Array(fftSize);
    const freqBuf = new Float32Array(sidechainAnalyser.frequencyBinCount);

    // 2. ЦЕПЬ ОБРАБОТКИ: HPF (85Hz) -> LowShelf -> Presence -> DeEsser -> Comp -> Saturator -> Air -> OutGain
    const hpf = audioCtx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 85; // Guardrail: отсекаем инфразвук и гул сети 50 Гц
    hpf.Q.value = 0.7;

    const lowEq = audioCtx.createBiquadFilter();
    lowEq.type = 'lowshelf';
    lowEq.frequency.value = 160;
    lowEq.gain.value = 0;

    const presenceEq = audioCtx.createBiquadFilter();
    presenceEq.type = 'peaking';
    presenceEq.frequency.value = 2200;
    presenceEq.Q.value = 1.0;
    presenceEq.gain.value = 0.5;

    const deEsserEq = audioCtx.createBiquadFilter();
    deEsserEq.type = 'peaking';
    deEsserEq.frequency.value = 6800;
    deEsserEq.Q.value = 2.6;
    deEsserEq.gain.value = -1.0;

    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -22;
    compressor.knee.value = 12;
    compressor.ratio.value = 2.0; // Guardrail: не агрессивнее 4:1
    compressor.attack.value = 0.015;
    compressor.release.value = 0.18;

    const warmthShaper = audioCtx.createWaveShaper();
    warmthShaper.curve = createWarmthCurve(18);
    warmthShaper.oversample = '2x';

    const airShelf = audioCtx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.value = 9500;
    airShelf.gain.value = 1.0;

    const outGain = audioCtx.createGain();
    outGain.gain.value = 1.0;

    hpf
      .connect(lowEq)
      .connect(presenceEq)
      .connect(deEsserEq)
      .connect(compressor)
      .connect(warmthShaper)
      .connect(airShelf)
      .connect(outGain);

    const calib = loadCalibration();
    const state = {
      situation: 'silence',
      scenarioId: 'warm',
      holdUntil: 0,
      snrDb: 24,
      clipping: false,
      appliedLowDb: 0,
      appliedPresenceDb: 0.5,
      appliedDeEssDb: -1.0,
      appliedWarmthPct: 18,
      appliedGain: 1.0,
      lastSaveAt: Date.now()
    };

    const tick = () => {
      if (!session || audioCtx.state !== 'running') return;
      const now = Date.now();
      const t = audioCtx.currentTime;

      // --- Измерение сырого входа ---
      sidechainAnalyser.getFloatTimeDomainData(timeBuf);
      let sumSq = 0;
      let peak = 0;
      let clipSamples = 0;
      for (let i = 0; i < timeBuf.length; i++) {
        const v = Math.abs(timeBuf[i]);
        sumSq += v * v;
        if (v > peak) peak = v;
        if (v >= 0.98) clipSamples += 1;
      }
      const rms = Math.sqrt(sumSq / timeBuf.length);
      const clipRatio = clipSamples / timeBuf.length;
      state.clipping = clipRatio > 0.002 || peak >= 0.99;

      const vadThreshold = Math.max(0.012, calib.noiseFloorRms * 2.6);
      const isSpeaking = rms > vadThreshold;

      // Адаптивная калибровка
      if (!isSpeaking) {
        calib.noiseFloorRms = calib.noiseFloorRms * 0.90 + Math.max(0.0004, rms) * 0.10;
      } else {
        calib.speechRms = calib.speechRms * 0.88 + rms * 0.12;
        calib.calibratedSamples += 1;

        sidechainAnalyser.getFloatFrequencyData(freqBuf);
        const lowDb = avgBandDb(freqBuf, sr, fftSize, 100, 240);
        const midDb = avgBandDb(freqBuf, sr, fftSize, 1000, 2600);
        const sibDb = avgBandDb(freqBuf, sr, fftSize, 5500, 8500);

        if (lowDb > -90 && midDb > -90) {
          const curWarmth = lowDb - midDb;
          calib.baseWarmthDelta = calib.calibratedSamples === 1
            ? curWarmth
            : calib.baseWarmthDelta * 0.85 + curWarmth * 0.15;
        }

        // Де-эссер по резким сибилянтам
        let targetDeEss = -1.0;
        if (sibDb > -85 && midDb > -85) {
          const excess = sibDb - (midDb - 6.5);
          if (excess > 0) targetDeEss = clamp(-1.0 - excess * 0.35, GUARDRAILS.deEssDb[0], GUARDRAILS.deEssDb[1]);
        }
        state.appliedDeEssDb = targetDeEss;
        deEsserEq.gain.setTargetAtTime(targetDeEss, t, RAMP_SEC);
      }

      if (now - state.lastSaveAt > 6000 && calib.calibratedSamples > 5) {
        state.lastSaveAt = now;
        saveCalibration(calib);
      }

      const snr = 20 * Math.log10(Math.max(0.005, calib.speechRms) / Math.max(0.0004, calib.noiseFloorRms));
      state.snrDb = Math.round(clamp(state.snrDb * 0.75 + snr * 0.25, 0, 45));

      // --- Слой 1: Классификация ситуации с гистерезисом (удержание 750 мс) ---
      const dspDiag = window.FlowVoiceDSP?.getDiagnostics?.() || {};
      const isOverlap = Boolean(dspDiag.overlapActive);

      if (state.clipping) {
        state.situation = 'clipping';
        state.scenarioId = 'safe';
        state.holdUntil = now + 900;
      } else if (now >= state.holdUntil) {
        if (state.snrDb < 14) {
          state.situation = 'noisy';
          state.scenarioId = 'safe';
          state.holdUntil = now + 750;
        } else if (isOverlap) {
          state.situation = 'overlap';
          state.scenarioId = 'intelligible';
          state.holdUntil = now + 750;
        } else if (isSpeaking) {
          state.situation = 'single';
          state.scenarioId = 'warm';
          state.holdUntil = now + 600;
        } else {
          state.situation = 'silence';
        }
      }

      const scen = SCENARIOS[state.scenarioId] || SCENARIOS.warm;

      // --- Слой 2 и 3: Расчёт целевых параметров + Deadband + Guardrails + Ramp ---
      const desiredLow = clamp(
        scen.targetWarmthDelta - calib.baseWarmthDelta,
        GUARDRAILS.lowDb[0],
        GUARDRAILS.lowDb[1]
      );
      if (Math.abs(desiredLow - state.appliedLowDb) > DEADBAND.lowDb) {
        state.appliedLowDb = desiredLow;
        lowEq.gain.setTargetAtTime(desiredLow, t, RAMP_SEC);
      }

      const desiredPres = clamp(scen.presenceDb, GUARDRAILS.presenceDb[0], GUARDRAILS.presenceDb[1]);
      if (Math.abs(desiredPres - state.appliedPresenceDb) > DEADBAND.presenceDb) {
        state.appliedPresenceDb = desiredPres;
        presenceEq.gain.setTargetAtTime(desiredPres, t, RAMP_SEC);
      }

      let desiredGain = 0.085 / Math.max(0.03, calib.speechRms);
      if (state.clipping) desiredGain = Math.min(desiredGain, 0.72);
      desiredGain = clamp(desiredGain, GUARDRAILS.gainLinear[0], GUARDRAILS.gainLinear[1]);

      if (state.clipping || Math.abs(desiredGain - state.appliedGain) > DEADBAND.gainLinear) {
        state.appliedGain = desiredGain;
        outGain.gain.setTargetAtTime(desiredGain, t, state.clipping ? 0.05 : RAMP_SEC);
      }

      compressor.ratio.setTargetAtTime(Math.min(4.0, scen.compRatio), t, RAMP_SEC);
      compressor.threshold.setTargetAtTime(scen.compThreshold, t, RAMP_SEC);
      airShelf.gain.setTargetAtTime(scen.airDb, t, RAMP_SEC);

      if (state.appliedWarmthPct !== scen.warmthPct) {
        state.appliedWarmthPct = scen.warmthPct;
        warmthShaper.curve = createWarmthCurve(scen.warmthPct);
      }
    };

    const timerId = setInterval(tick, TICK_MS);
    tick();

    session = {
      inputNode: hpf,
      outputNode: outGain,
      destroy() {
        clearInterval(timerId);
        try { rawSourceNode.disconnect(sidechainAnalyser); } catch (e) {}
        try { hpf.disconnect(); } catch (e) {}
        try { lowEq.disconnect(); } catch (e) {}
        try { presenceEq.disconnect(); } catch (e) {}
        try { deEsserEq.disconnect(); } catch (e) {}
        try { compressor.disconnect(); } catch (e) {}
        try { warmthShaper.disconnect(); } catch (e) {}
        try { airShelf.disconnect(); } catch (e) {}
        try { outGain.disconnect(); } catch (e) {}
      },
      getTelemetry() {
        const scen = SCENARIOS[state.scenarioId] || SCENARIOS.warm;
        return {
          active: true,
          situation: state.situation,
          scenarioLabel: scen.label,
          snrDb: state.snrDb,
          lowDb: Number(state.appliedLowDb.toFixed(1)),
          presenceDb: Number(state.appliedPresenceDb.toFixed(1)),
          gainDb: Number((20 * Math.log10(state.appliedGain)).toFixed(1))
        };
      }
    };

    return session;
  }

  function dispose() {
    if (session) {
      session.destroy();
      session = null;
    }
  }

  window.FlowVoiceAQC = {
    createChain,
    dispose,
    getTelemetry: () => session ? session.getTelemetry() : { active: false }
  };
})();
