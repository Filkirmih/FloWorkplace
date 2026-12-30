/**
 * Модуль студийного звука «Audio Quality Controller» (voice-aqc.js)
 * Поддерживает 3 режима для A/B-сравнения на лету:
 * 'bypass' (чистый стандартный звук без улучшателей) | 'auto' (автопилот AQC) | 'manual' (ручной пульт)
 */
(() => {
  'use strict';

  const SAMPLE_INTERVAL_MS = 250;
  const SMOOTH_TIME_SEC = 0.25;

  let session = null;
  let controlMode = 'auto'; // 'bypass' | 'auto' | 'manual'
  const manualCfg = {
    lowDb: 4.0,       // Близость 165 Гц (-3 .. +8 дБ)
    presenceDb: 1.0,  // Присутствие 2.2 кГц (-2 .. +6 дБ)
    warmthPct: 45,    // Сатурация / теплота (0 .. 100%)
    deEssDb: -3.0     // Де-эссер 6.5 кГц (0 .. -8 дБ)
  };

  function createWarmthCurve(warmthPct = 45, samples = 2048) {
    const curve = new Float32Array(samples);
    const k = Math.max(0, Math.min(100, warmthPct)) / 100;
    if (k <= 0.01) {
      for (let i = 0; i < samples; i++) curve[i] = (i * 2) / (samples - 1) - 1;
      return curve;
    }
    const drive = 1.0 + k * 0.65;
    const asym = k * 0.12;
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

    const trimGain = audioCtx.createGain();
    trimGain.gain.value = 1.0;

    const proximityEq = audioCtx.createBiquadFilter();
    proximityEq.type = 'lowshelf';
    proximityEq.frequency.value = 165;
    proximityEq.gain.value = 3.5;

    const presenceEq = audioCtx.createBiquadFilter();
    presenceEq.type = 'peaking';
    presenceEq.frequency.value = 2200;
    presenceEq.Q.value = 1.1;
    presenceEq.gain.value = 0.5;

    const deEsserEq = audioCtx.createBiquadFilter();
    deEsserEq.type = 'peaking';
    deEsserEq.frequency.value = 6500;
    deEsserEq.Q.value = 2.4;
    deEsserEq.gain.value = -2.8;

    const warmthShaper = audioCtx.createWaveShaper();
    warmthShaper.curve = createWarmthCurve(45);
    warmthShaper.oversample = 'none';

    const airRolloff = audioCtx.createBiquadFilter();
    airRolloff.type = 'highshelf';
    airRolloff.frequency.value = 10500;
    airRolloff.gain.value = -2.2;

    trimGain
      .connect(proximityEq)
      .connect(presenceEq)
      .connect(deEsserEq)
      .connect(warmthShaper)
      .connect(airRolloff);

    const state = {
      active: true,
      profile: profileName,
      noiseFloorRms: 0.004,
      speechRms: 0.08,
      snrDb: 22,
      warmthDeltaDb: 0,
      appliedLowGain: 3.5,
      appliedPresenceGain: 0.5,
      appliedDeEssGain: -2.8,
      appliedWarmthPct: 45,
      appliedTrim: 1.0,
      modeLabel: 'Автопилот AQC',
      speechFrames: 0
    };

    const applyBypass = () => {
      const t = audioCtx.currentTime;
      trimGain.gain.setTargetAtTime(1.0, t, 0.06);
      proximityEq.gain.setTargetAtTime(0, t, 0.06);
      presenceEq.gain.setTargetAtTime(0, t, 0.06);
      deEsserEq.gain.setTargetAtTime(0, t, 0.06);
      airRolloff.gain.setTargetAtTime(0, t, 0.06);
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
      trimGain.gain.setTargetAtTime(1.05, t, 0.08);
      proximityEq.gain.setTargetAtTime(manualCfg.lowDb, t, 0.08);
      presenceEq.gain.setTargetAtTime(manualCfg.presenceDb, t, 0.08);
      deEsserEq.gain.setTargetAtTime(manualCfg.deEssDb, t, 0.08);
      airRolloff.gain.setTargetAtTime(manualCfg.warmthPct > 10 ? -2.0 : 0, t, 0.08);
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
        const sibDb = avgBandDb(freqBuf, sr, fftSize, 5200, 8200);

        if (lowDb > -90 && midDb > -90) {
          const curWarmth = lowDb - midDb;
          state.warmthDeltaDb = state.speechFrames === 1
            ? curWarmth
            : state.warmthDeltaDb * 0.82 + curWarmth * 0.18;
        }

        let targetDeEss = -2.5;
        if (sibDb > -85 && midDb > -85) {
          const sibilanceExcess = sibDb - (midDb - 8);
          if (sibilanceExcess > 0) {
            targetDeEss = Math.max(-5.5, -2.5 - sibilanceExcess * 0.45);
          }
        }
        state.appliedDeEssGain = targetDeEss;
        deEsserEq.gain.setTargetAtTime(targetDeEss, audioCtx.currentTime, SMOOTH_TIME_SEC);
      }

      const snr = 20 * Math.log10(Math.max(0.005, state.speechRms) / Math.max(0.0004, state.noiseFloorRms));
      state.snrDb = Math.round(Math.max(0, Math.min(45, state.snrDb * 0.75 + snr * 0.25)));

      let targetTrim = 0.105 / Math.max(0.025, state.speechRms);
      targetTrim = Math.max(0.7, Math.min(1.5, targetTrim));
      if (peak > 0.92) targetTrim = Math.min(targetTrim, 0.82);
      state.appliedTrim = targetTrim;
      trimGain.gain.setTargetAtTime(targetTrim, audioCtx.currentTime, 0.25);

      const desiredWarmth = 4.5;
      let warmthCorrection = Math.max(-1.5, Math.min(5.5, desiredWarmth - state.warmthDeltaDb));
      if (state.snrDb < 16) {
        warmthCorrection *= Math.max(0.2, (state.snrDb - 6) / 10);
      }

      let targetPresence = 0.5;
      const targetWarmthPct = state.profile === 'eco' ? 20 : 45;

      if (isOverlap) {
        warmthCorrection = Math.min(1.2, warmthCorrection * 0.35);
        targetPresence = 2.6;
        state.modeLabel = 'Авто: Чёткий';
      } else if (isGroup) {
        warmthCorrection *= 0.78;
        targetPresence = 1.2;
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
      airRolloff.gain.setTargetAtTime(-2.2, audioCtx.currentTime, SMOOTH_TIME_SEC);
    };

    const timerId = setInterval(stepAutoPilot, SAMPLE_INTERVAL_MS);
    stepAutoPilot();

    session = {
      inputNode: trimGain,
      outputNode: airRolloff,
      syncNow: stepAutoPilot,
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
        try { trimGain.disconnect(); } catch (e) {}
        try { proximityEq.disconnect(); } catch (e) {}
        try { presenceEq.disconnect(); } catch (e) {}
        try { deEsserEq.disconnect(); } catch (e) {}
        try { warmthShaper.disconnect(); } catch (e) {}
        try { airRolloff.disconnect(); } catch (e) {}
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
