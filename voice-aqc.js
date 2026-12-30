/**
 * Модуль студийного звука «Audio Quality Controller» (voice-aqc.js)
 * Деликатная студийная обработка без роботизации:
 * Proximity LowShelf (150Hz) -> Presence Peak (2.2kHz) -> De-Esser (6.8kHz) -> Gentle Saturator -> Air Shelf (9.5kHz) -> Output Trim
 */
(() => {
  'use strict';

  const SAMPLE_INTERVAL_MS = 250;
  const SMOOTH_TIME_SEC = 0.25;

  let session = null;
  let controlMode = 'auto'; // 'bypass' | 'auto' | 'manual'
  const manualCfg = {
    lowDb: 2.5,       // Близость 150 Гц (-3 .. +6 дБ)
    presenceDb: 0.5,  // Присутствие 2.2 кГц (-2 .. +5 дБ)
    warmthPct: 25,    // Мягкая теплота (0 .. 100%)
    deEssDb: -1.5     // Мягкий де-эссер 6.8 кГц (0 .. -6 дБ)
  };

  // Ультрамягкая ламповая характеристика без перегруза и металлических призвуков
  function createWarmthCurve(warmthPct = 25, samples = 2048) {
    const curve = new Float32Array(samples);
    const k = Math.max(0, Math.min(100, warmthPct)) / 100;
    if (k <= 0.01) {
      for (let i = 0; i < samples; i++) curve[i] = (i * 2) / (samples - 1) - 1;
      return curve;
    }
    const drive = 1.0 + k * 0.24;
    const asym = k * 0.035;
    const norm = Math.tanh(drive);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      const shaped = Math.tanh(x * drive + asym * x * x) / norm;
      curve[i] = Math.max(-1, Math.min(1, shaped));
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
    if (count === 0 || sumLin <= 0) return -100;
    return 10 * Math.log10(sumLin / count);
  }

  function createChain(audioCtx, rawSourceNode, profileName = 'standard') {
    dispose();

    const sr = audioCtx.sampleRate || 48000;
    const fftSize = 2048;

    const rawAnalyser = audioCtx.createAnalyser();
    rawAnalyser.fftSize = fftSize;
    rawAnalyser.smoothingTimeConstant = 0.45;
    rawSourceNode.connect(rawAnalyser);

    const timeBuf = new Float32Array(fftSize);
    const freqBuf = new Float32Array(rawAnalyser.frequencyBinCount);

    // Эффект близости (мягкий грудной объём 150 Гц)
    const proximityEq = audioCtx.createBiquadFilter();
    proximityEq.type = 'lowshelf';
    proximityEq.frequency.value = 150;
    proximityEq.gain.value = 2.5;

    // Разборчивость (2.2 кГц)
    const presenceEq = audioCtx.createBiquadFilter();
    presenceEq.type = 'peaking';
    presenceEq.frequency.value = 2200;
    presenceEq.Q.value = 1.0;
    presenceEq.gain.value = 0.5;

    // Деликатный де-эссер (6.8 кГц)
    const deEsserEq = audioCtx.createBiquadFilter();
    deEsserEq.type = 'peaking';
    deEsserEq.frequency.value = 6800;
    deEsserEq.Q.value = 2.6;
    deEsserEq.gain.value = -1.5;

    // Деликатная сатурация (с 2x передискретизацией против алиасинга)
    const warmthShaper = audioCtx.createWaveShaper();
    warmthShaper.curve = createWarmthCurve(25);
    warmthShaper.oversample = '2x';

    // Лёгкий «воздух» (9.5 кГц — сохраняет живое дыхание речи)
    const airShelf = audioCtx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.value = 9500;
    airShelf.gain.value = 1.0;

    // Выходной гейн стоит ПОСЛЕ сатуратора, чтобы никогда не перегружать его
    const trimGain = audioCtx.createGain();
    trimGain.gain.value = 1.0;

    proximityEq
      .connect(presenceEq)
      .connect(deEsserEq)
      .connect(warmthShaper)
      .connect(airShelf)
      .connect(trimGain);

    const state = {
      active: true,
      profile: profileName,
      noiseFloorRms: 0.004,
      speechRms: 0.08,
      snrDb: 22,
      warmthDeltaDb: 0,
      appliedLowGain: 2.5,
      appliedPresenceGain: 0.5,
      appliedDeEssGain: -1.5,
      appliedWarmthPct: 25,
      appliedTrim: 1.0,
      modeLabel: 'Авто: Тёплый 1×1',
      speechFrames: 0
    };

    const applyBypass = () => {
      const t = audioCtx.currentTime;
      trimGain.gain.setTargetAtTime(1.0, t, 0.06);
      proximityEq.gain.setTargetAtTime(0, t, 0.06);
      presenceEq.gain.setTargetAtTime(0, t, 0.06);
      deEsserEq.gain.setTargetAtTime(0, t, 0.06);
      airShelf.gain.setTargetAtTime(0, t, 0.06);
      if (state.appliedWarmthPct !== 0) {
        state.appliedWarmthPct = 0;
        warmthShaper.curve = createWarmthCurve(0);
      }
      state.appliedLowGain = 0;
      state.appliedPresenceGain = 0;
      state.appliedDeEssGain = 0;
      state.modeLabel = 'Чистый (Bypass)';
    };

    const applyManual = () => {
      const t = audioCtx.currentTime;
      trimGain.gain.setTargetAtTime(1.0, t, 0.08);
      proximityEq.gain.setTargetAtTime(manualCfg.lowDb, t, 0.08);
      presenceEq.gain.setTargetAtTime(manualCfg.presenceDb, t, 0.08);
      deEsserEq.gain.setTargetAtTime(manualCfg.deEssDb, t, 0.08);
      airShelf.gain.setTargetAtTime(manualCfg.warmthPct > 5 ? 1.0 : 0, t, 0.08);
      if (state.appliedWarmthPct !== manualCfg.warmthPct) {
        state.appliedWarmthPct = manualCfg.warmthPct;
        warmthShaper.curve = createWarmthCurve(manualCfg.warmthPct);
      }
      state.appliedLowGain = manualCfg.lowDb;
      state.appliedPresenceGain = manualCfg.presenceDb;
      state.appliedDeEssGain = manualCfg.deEssDb;
      state.modeLabel = 'Ручной пульт';
    };

    const stepAutoPilot = () => {
      if (!session || audioCtx.state !== 'running') return;

      if (controlMode === 'bypass') {
        applyBypass();
        return;
      }
      if (controlMode === 'manual') {
        applyManual();
        return;
      }

      rawAnalyser.getFloatTimeDomainData(timeBuf);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < timeBuf.length; i++) {
        const v = Math.abs(timeBuf[i]);
        sumSq += v * v;
        if (v > peak) peak = v;
      }
      const rms = Math.sqrt(sumSq / timeBuf.length);

      const dspDiag = window.FlowVoiceDSP?.getDiagnostics?.() || {};
      const peersCount = Array.isArray(dspDiag.peers) ? dspDiag.peers.length : 0;
      const isOverlap = Boolean(dspDiag.overlapActive);
      const isGroup = peersCount >= 2;

      const vadThreshold = Math.max(0.012, state.noiseFloorRms * 2.5);
      const isUserSpeaking = rms > vadThreshold;

      if (!isUserSpeaking) {
        state.noiseFloorRms = state.noiseFloorRms * 0.88 + Math.max(0.0005, rms) * 0.12;
      } else {
        state.speechFrames += 1;
        state.speechRms = state.speechRms * 0.85 + rms * 0.15;

        rawAnalyser.getFloatFrequencyData(freqBuf);
        const lowDb = avgBandDb(freqBuf, sr, fftSize, 100, 240);
        const midDb = avgBandDb(freqBuf, sr, fftSize, 1000, 2600);
        const sibDb = avgBandDb(freqBuf, sr, fftSize, 5500, 8500);

        if (lowDb > -90 && midDb > -90) {
          const curWarmth = lowDb - midDb;
          state.warmthDeltaDb = state.speechFrames === 1
            ? curWarmth
            : state.warmthDeltaDb * 0.82 + curWarmth * 0.18;
        }

        let targetDeEss = -1.5;
        if (sibDb > -85 && midDb > -85) {
          const sibilanceExcess = sibDb - (midDb - 7);
          if (sibilanceExcess > 0) {
            targetDeEss = Math.max(-4.0, -1.5 - sibilanceExcess * 0.35);
          }
        }
        state.appliedDeEssGain = targetDeEss;
        deEsserEq.gain.setTargetAtTime(targetDeEss, audioCtx.currentTime, SMOOTH_TIME_SEC);
      }

      const snr = 20 * Math.log10(Math.max(0.005, state.speechRms) / Math.max(0.0004, state.noiseFloorRms));
      state.snrDb = Math.round(Math.max(0, Math.min(45, state.snrDb * 0.75 + snr * 0.25)));

      let targetTrim = 0.10 / Math.max(0.03, state.speechRms);
      targetTrim = Math.max(0.75, Math.min(1.35, targetTrim));
      if (peak > 0.90) targetTrim = Math.min(targetTrim, 0.85);
      state.appliedTrim = targetTrim;
      trimGain.gain.setTargetAtTime(targetTrim, audioCtx.currentTime, 0.25);

      const desiredWarmth = 3.2;
      let warmthCorrection = Math.max(-1.0, Math.min(3.5, desiredWarmth - state.warmthDeltaDb));
      if (state.snrDb < 16) {
        warmthCorrection *= Math.max(0.25, (state.snrDb - 6) / 10);
      }

      let targetPresence = 0.5;
      const targetWarmthPct = state.profile === 'eco' ? 10 : 25;

      if (isOverlap) {
        warmthCorrection = Math.min(1.0, warmthCorrection * 0.4);
        targetPresence = 2.0;
        state.modeLabel = 'Авто: Чёткий';
      } else if (isGroup) {
        warmthCorrection *= 0.8;
        targetPresence = 1.0;
        state.modeLabel = 'Авто: Близкий';
      } else {
        state.modeLabel = 'Авто: Тёплый 1×1';
      }

      if (state.appliedWarmthPct !== targetWarmthPct) {
        state.appliedWarmthPct = targetWarmthPct;
        warmthShaper.curve = createWarmthCurve(targetWarmthPct);
      }

      state.appliedLowGain = warmthCorrection;
      state.appliedPresenceGain = targetPresence;

      proximityEq.gain.setTargetAtTime(warmthCorrection, audioCtx.currentTime, SMOOTH_TIME_SEC);
      presenceEq.gain.setTargetAtTime(targetPresence, audioCtx.currentTime, 0.22);
      airShelf.gain.setTargetAtTime(1.0, audioCtx.currentTime, SMOOTH_TIME_SEC);
    };

    const timerId = setInterval(stepAutoPilot, SAMPLE_INTERVAL_MS);
    stepAutoPilot();

    session = {
      inputNode: proximityEq,
      outputNode: trimGain,
      syncNow: stepAutoPilot,
      copyAutoToManual() {
        // Если сейчас не автопилот — временно прогоняем расчёт автопилота, чтобы снять актуальные значения
        const prevMode = controlMode;
        if (prevMode !== 'auto') {
          controlMode = 'auto';
          stepAutoPilot();
        }
        manualCfg.lowDb = Number((Math.round(state.appliedLowGain * 2) / 2).toFixed(1));
        manualCfg.presenceDb = Number((Math.round(state.appliedPresenceGain * 2) / 2).toFixed(1));
        manualCfg.warmthPct = Math.round(state.appliedWarmthPct / 5) * 5;
        manualCfg.deEssDb = Number((Math.round(state.appliedDeEssGain * 2) / 2).toFixed(1));
        controlMode = 'manual';
        stepAutoPilot();
      },
      setProfile(nextProf) {
        state.profile = nextProf;
        stepAutoPilot();
      },
      getTelemetry() {
        return {
          active: true,
          controlMode,
          modeLabel: state.modeLabel,
          snrDb: state.snrDb,
          lowGainDb: Number(state.appliedLowGain.toFixed(1)),
          presenceDb: Number(state.appliedPresenceGain.toFixed(1)),
          warmthPct: state.appliedWarmthPct,
          deEssDb: Number(state.appliedDeEssGain.toFixed(1)),
          manualCfg: { ...manualCfg }
        };
      },
      destroy() {
        clearInterval(timerId);
        try { rawSourceNode.disconnect(rawAnalyser); } catch (e) {}
        try { proximityEq.disconnect(); } catch (e) {}
        try { presenceEq.disconnect(); } catch (e) {}
        try { deEsserEq.disconnect(); } catch (e) {}
        try { warmthShaper.disconnect(); } catch (e) {}
        try { airShelf.disconnect(); } catch (e) {}
        try { trimGain.disconnect(); } catch (e) {}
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
    setMode(nextMode) {
      if (['bypass', 'auto', 'manual'].includes(nextMode)) {
        controlMode = nextMode;
        session?.syncNow?.();
      }
    },
    syncManualFromAQC() {
      if (session) {
        session.copyAutoToManual();
      } else {
        manualCfg.lowDb = 2.5;
        manualCfg.presenceDb = 0.5;
        manualCfg.warmthPct = 25;
        manualCfg.deEssDb = -1.5;
        controlMode = 'manual';
      }
    },
    getMode: () => controlMode,
    getManualCfg: () => ({ ...manualCfg }),
    updateManual(patch) {
      Object.assign(manualCfg, patch);
      controlMode = 'manual';
      session?.syncNow?.();
    },
    getTelemetry: () => session ? session.getTelemetry() : { active: false, controlMode, manualCfg: { ...manualCfg } }
  };
})();
