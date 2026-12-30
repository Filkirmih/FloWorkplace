/**
 * Модуль автопилота студийного звука «Audio Quality Controller» (voice-aqc.js)
 * Создаёт эффект «большого, близкого и тёплого» голоса без ручек для пользователя.
 * Измеряет СЫРОЙ сигнал микрофона (до обработки) и плавно управляет цепочкой:
 * Input Trim -> Proximity LowShelf (165Hz) -> Presence Peak (2.2kHz) -> De-Esser (6.5kHz) -> Warm Saturator -> Air Roll-off (10.5kHz)
 */
(() => {
  'use strict';

  const SAMPLE_INTERVAL_MS = 250; // 4 замера в секунду (нагрузка < 0.3% CPU)
  const SMOOTH_TIME_SEC = 0.35;    // Плавность крутилок без щелчков

  let session = null;

  // Генератор мягкой ламповой/ленточной сатурации (обогащает голос тёплыми гармониками)
  function createWarmthCurve(drive = 1.22, samples = 2048) {
    const curve = new Float32Array(samples);
    const norm = Math.tanh(drive);
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1;
      // Асимметричная мягкая характеристика (добавляет 2-ю и 3-ю гармоники как у лампового предусилителя)
      const shaped = Math.tanh(x * drive + 0.06 * x * x) / norm;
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

    // 1. Параллельный анализатор СЫРОГО входа (никакой обратной связи)
    const rawAnalyser = audioCtx.createAnalyser();
    rawAnalyser.fftSize = fftSize;
    rawAnalyser.smoothingTimeConstant = 0.45;
    rawSourceNode.connect(rawAnalyser);

    const timeBuf = new Float32Array(fftSize);
    const freqBuf = new Float32Array(rawAnalyser.frequencyBinCount);

    // 2. Цепочка формирования «большого, близкого и тёплого» тембра
    const trimGain = audioCtx.createGain();
    trimGain.gain.value = 1.0;

    // Эффект близости (Proximity Effect — грудной объём 165 Гц)
    const proximityEq = audioCtx.createBiquadFilter();
    proximityEq.type = 'lowshelf';
    proximityEq.frequency.value = 165;
    proximityEq.gain.value = profileName === 'eco' ? 1.5 : 3.6;

    // Разборчивость / присутствие (2.2 кГц — усиливается только при одновременной речи в группе)
    const presenceEq = audioCtx.createBiquadFilter();
    presenceEq.type = 'peaking';
    presenceEq.frequency.value = 2200;
    presenceEq.Q.value = 1.1;
    presenceEq.gain.value = 0.5;

    // Мягкий де-эссер (убирает резкие шипящие с/ш на 6.5 кГц)
    const deEsserEq = audioCtx.createBiquadFilter();
    deEsserEq.type = 'peaking';
    deEsserEq.frequency.value = 6500;
    deEsserEq.Q.value = 2.4;
    deEsserEq.gain.value = -2.8;

    // Аналоговая сатурация (теплота)
    const warmthShaper = audioCtx.createWaveShaper();
    warmthShaper.curve = createWarmthCurve(profileName === 'eco' ? 1.08 : 1.24);
    warmthShaper.oversample = profileName === 'max' ? '2x' : 'none';

    // Мягкий срез цифрового «песка» выше 10.5 кГц
    const airRolloff = audioCtx.createBiquadFilter();
    airRolloff.type = 'highshelf';
    airRolloff.frequency.value = 10500;
    airRolloff.gain.value = -2.5;

    trimGain
      .connect(proximityEq)
      .connect(presenceEq)
      .connect(deEsserEq)
      .connect(warmthShaper)
      .connect(airRolloff);

    // Состояние автопилота
    const state = {
      active: true,
      profile: profileName,
      noiseFloorRms: 0.004,
      speechRms: 0.08,
      snrDb: 22,
      warmthDeltaDb: 0,       // Измеренная разница НЧ - СЧ на сыром микрофоне
      appliedLowGain: proximityEq.gain.value,
      appliedPresenceGain: presenceEq.gain.value,
      appliedDeEssGain: deEsserEq.gain.value,
      appliedTrim: 1.0,
      modeLabel: 'Близкий (1×1)',
      speechFrames: 0
    };

    const stepAutoPilot = () => {
      if (!session || audioCtx.state !== 'running') return;

      rawAnalyser.getFloatTimeDomainData(timeBuf);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < timeBuf.length; i++) {
        const v = Math.abs(timeBuf[i]);
        sumSq += v * v;
        if (v > peak) peak = v;
      }
      const rms = Math.sqrt(sumSq / timeBuf.length);

      // Читаем контекст из voice-dsp (идёт ли сейчас разговор в группе или наложение голосов)
      const dspDiag = window.FlowVoiceDSP?.getDiagnostics?.() || {};
      const peersCount = Array.isArray(dspDiag.peers) ? dspDiag.peers.length : 0;
      const isOverlap = Boolean(dspDiag.overlapActive);
      const isGroup = peersCount >= 2;

      // Определяем, говорит ли сейчас пользователь (порог с запасом над шумовым полом)
      const vadThreshold = Math.max(0.014, state.noiseFloorRms * 2.6);
      const isUserSpeaking = rms > vadThreshold;

      if (!isUserSpeaking) {
        // В паузах плавно отслеживаем шумовой пол комнаты
        state.noiseFloorRms = state.noiseFloorRms * 0.88 + Math.max(0.0005, rms) * 0.12;
      } else {
        // Во время речи оцениваем громкость и спектр микрофона
        state.speechFrames += 1;
        state.speechRms = state.speechRms * 0.85 + rms * 0.15;

        rawAnalyser.getFloatFrequencyData(freqBuf);
        const lowDb = avgBandDb(freqBuf, sr, fftSize, 100, 240);    // Грудной низ
        const midDb = avgBandDb(freqBuf, sr, fftSize, 1000, 2600);  // Разборчивая середина
        const sibDb = avgBandDb(freqBuf, sr, fftSize, 5200, 8200);  // Шипящие ВЧ

        if (lowDb > -90 && midDb > -90) {
          const curWarmth = lowDb - midDb;
          state.warmthDeltaDb = state.speechFrames === 1
            ? curWarmth
            : state.warmthDeltaDb * 0.82 + curWarmth * 0.18;
        }

        // Авто-де-эссер: если шипящие близки к уровню середины — мягко прибираем 6.5 кГц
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

      // Расчёт SNR (чистоты комнаты)
      const snr = 20 * Math.log10(Math.max(0.005, state.speechRms) / Math.max(0.0004, state.noiseFloorRms));
      state.snrDb = Math.round(Math.max(0, Math.min(45, state.snrDb * 0.75 + snr * 0.25)));

      // 1. Адаптивный входной гейн (якорь целевой громкости речи ~0.105 RMS + защита от клиппинга)
      let targetTrim = 0.105 / Math.max(0.025, state.speechRms);
      targetTrim = Math.max(0.65, Math.min(1.65, targetTrim));
      if (peak > 0.92) targetTrim = Math.min(targetTrim, 0.82); // Защита от перегруза
      state.appliedTrim = targetTrim;
      trimGain.gain.setTargetAtTime(targetTrim, audioCtx.currentTime, 0.25);

      // 2. Расчёт целевого «тепла и близости» (Proximity LowShelf 165 Гц)
      // Эталонный баланс дикторского микрофона: НЧ на +4.5 дБ выше СЧ
      const desiredWarmth = 4.5;
      let warmthCorrection = desiredWarmth - state.warmthDeltaDb;
      warmthCorrection = Math.max(-1.5, Math.min(5.5, warmthCorrection));

      // Если в комнате шумно (SNR < 16 дБ) — не раздуваем низкочастотный гул
      if (state.snrDb < 16) {
        const cleanFactor = Math.max(0.15, (state.snrDb - 6) / 10);
        warmthCorrection *= cleanFactor;
      }

      // Контекстная подстройка под 1x1 vs Группа / Одновременная речь
      let targetPresence = 0.5;
      if (isOverlap) {
        // Кто-то говорит одновременно — переключаемся в режим высокой разборчивости
        warmthCorrection = Math.min(1.2, warmthCorrection * 0.35);
        targetPresence = 2.6;
        state.modeLabel = 'Чёткий (наложение)';
      } else if (isGroup) {
        // Групповой звонок 1x3..4 — умеренная близость
        warmthCorrection *= 0.78;
        targetPresence = 1.2;
        state.modeLabel = 'Близкий (группа)';
      } else {
        // Режим 1x1 — максимальный эффект «человек рядом в кабинете»
        state.modeLabel = 'Тёплый 1×1';
      }

      if (state.profile === 'eco') {
        warmthCorrection *= 0.6;
      }

      state.appliedLowGain = warmthCorrection;
      state.appliedPresenceGain = targetPresence;

      proximityEq.gain.setTargetAtTime(warmthCorrection, audioCtx.currentTime, SMOOTH_TIME_SEC);
      presenceEq.gain.setTargetAtTime(targetPresence, audioCtx.currentTime, 0.22);
    };

    const timerId = setInterval(stepAutoPilot, SAMPLE_INTERVAL_MS);

    session = {
      inputNode: trimGain,
      outputNode: airRolloff,
      setProfile(nextProf) {
        state.profile = nextProf;
        warmthShaper.curve = createWarmthCurve(nextProf === 'eco' ? 1.08 : 1.24);
        warmthShaper.oversample = nextProf === 'max' ? '2x' : 'none';
      },
      getTelemetry() {
        return {
          active: true,
          modeLabel: state.modeLabel,
          snrDb: state.snrDb,
          lowGainDb: Number(state.appliedLowGain.toFixed(1)),
          presenceDb: Number(state.appliedPresenceGain.toFixed(1)),
          trimRatio: Number(state.appliedTrim.toFixed(2))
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
    getTelemetry: () => session ? session.getTelemetry() : { active: false }
  };
})();
