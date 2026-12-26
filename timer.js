/**
 * Модуль «Таймер потока» (timer.js)
 * Исправлено: защита от дублирования таймеров (никаких звонков каждую минуту),
 * единый лимитер DynamicsCompressorNode и полная очистка аудиоузлов (без хрипа).
 */

(function () {
  'use strict';

  const STATE_KEY = 'flow_timer_state_v4';

  const NOISES = [
    { id: 'none', name: 'Без шума' },
    { id: 'white', name: 'Белый' },
    { id: 'pink', name: 'Розовый' },
    { id: 'brown', name: 'Коричневый' },
    { id: 'rain', name: 'Дождь' },
    { id: 'waves', name: 'Волны' },
    { id: 'wind', name: 'Ветер' },
    { id: 'stream', name: 'Ручей' }
  ];

  const ALARMS = [
    { id: 'none', name: 'Без звука' },
    { id: 'bell', name: 'Колокол' },
    { id: 'chime', name: 'Перезвон' },
    { id: 'gong', name: 'Гонг' },
    { id: 'pulse', name: 'Пульс' },
    { id: 'chord', name: 'Аккорд' }
  ];

  const PRESETS = {
    workMin: [15, 25, 45, 60, 90],
    restPct: [10, 15, 20, 25, 30],
    overtimeInt: [1, 3, 5, 10, 15]
  };

  let state = loadState();
  let tickTimer = null;
  let isMounted = false;
  let rootEl = null;
  let cardEl = null;

  // Единый аудиодвижок с лимитером против перегрузки и хрипа
  let audioCtx = null;
  let masterCompressor = null;
  let noiseGainNode = null;
  let activeNoiseCleanup = null;
  let activeNoiseType = 'none';
  let activeAlarmNodes = [];

  function defaultState() {
    return {
      mode: 'idle', // 'idle' | 'work' | 'rest'
      paused: false,
      startTime: 0,
      pausedElapsed: 0,
      restDuration: 300,
      workMin: 25,
      restPct: 20,
      overtimeInt: 5,
      noiseType: 'none',
      noiseVol: 0.35,
      alarmType: 'bell',
      alarmVol: 0.65,
      lastOvertimeStep: 0,
      logs: []
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, 40) : []
      };
    } catch (e) {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureAudioContext() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();

      // Лимитер защищает от цифрового клиппинга и хрипа при одновременной работе шума и сигнала
      masterCompressor = audioCtx.createDynamicsCompressor();
      masterCompressor.threshold.setValueAtTime(-10, audioCtx.currentTime);
      masterCompressor.knee.setValueAtTime(12, audioCtx.currentTime);
      masterCompressor.ratio.setValueAtTime(8, audioCtx.currentTime);
      masterCompressor.attack.setValueAtTime(0.003, audioCtx.currentTime);
      masterCompressor.release.setValueAtTime(0.15, audioCtx.currentTime);
      masterCompressor.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function stopNoise() {
    if (activeNoiseCleanup) {
      try {
        activeNoiseCleanup();
      } catch (e) {}
      activeNoiseCleanup = null;
    }
    if (noiseGainNode) {
      try {
        noiseGainNode.disconnect();
      } catch (e) {}
      noiseGainNode = null;
    }
    activeNoiseType = 'none';
  }

  function startNoise(type) {
    if (type === 'none') {
      stopNoise();
      return;
    }
    if (activeNoiseType === type && noiseGainNode && activeNoiseCleanup) {
      updateNoiseVolume();
      return;
    }

    stopNoise();
    const ctx = ensureAudioContext();
    if (!ctx || !masterCompressor) return;

    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 4;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let lastOut = 0;

    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (type === 'white') {
        data[i] = white * 0.25;
      } else if (type === 'pink' || type === 'rain' || type === 'stream') {
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
        b6 = white * 0.115926;
      } else {
        lastOut = (lastOut + 0.02 * white) / 1.02;
        data[i] = lastOut * 1.4;
      }
    }

    const fade = 2000;
    for (let i = 0; i < fade; i++) {
      const k = i / fade;
      data[i] = data[i] * k + data[length - fade + i] * (1 - k);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (type === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 0.7;
    } else if (type === 'waves') {
      filter.type = 'lowpass';
      filter.frequency.value = 420;
    } else if (type === 'wind') {
      filter.type = 'bandpass';
      filter.frequency.value = 340;
      filter.Q.value = 1.4;
    } else if (type === 'stream') {
      filter.type = 'highpass';
      filter.frequency.value = 500;
    } else {
      filter.type = 'lowpass';
      filter.frequency.value = type === 'white' ? 4500 : type === 'pink' ? 1800 : 600;
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.0001, state.noiseVol * 0.55), ctx.currentTime);

    let lfo = null;
    let lfoGain = null;
    if (type === 'waves' || type === 'wind') {
      lfo = ctx.createOscillator();
      lfo.frequency.value = type === 'waves' ? 0.12 : 0.18;
      lfoGain = ctx.createGain();
      lfoGain.gain.value = type === 'waves' ? 0.18 : 0.12;
      lfo.connect(lfoGain);
      lfoGain.connect(gain.gain);
      lfo.start();
    }

    src.connect(filter);
    filter.connect(gain);
    gain.connect(masterCompressor);
    src.start();

    noiseGainNode = gain;
    activeNoiseType = type;

    activeNoiseCleanup = () => {
      try { src.stop(); } catch (e) {}
      try { src.disconnect(); } catch (e) {}
      try { filter.disconnect(); } catch (e) {}
      if (lfo) {
        try { lfo.stop(); } catch (e) {}
        try { lfo.disconnect(); } catch (e) {}
      }
      if (lfoGain) {
        try { lfoGain.disconnect(); } catch (e) {}
      }
      try { gain.disconnect(); } catch (e) {}
    };
  }

  function updateNoiseVolume() {
    if (!audioCtx || !noiseGainNode) return;
    const target = Math.max(0.0001, state.noiseVol * 0.55);
    noiseGainNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.04);
  }

  function stopActiveAlarm() {
    activeAlarmNodes.forEach((node) => {
      try { if (node.stop) node.stop(); } catch (e) {}
      try { node.disconnect(); } catch (e) {}
    });
    activeAlarmNodes = [];
  }

  function playAlarm(type = state.alarmType) {
    if (!type || type === 'none') return;
    const ctx = ensureAudioContext();
    if (!ctx || !masterCompressor) return;

    stopActiveAlarm();

    const now = ctx.currentTime;
    const vol = Math.min(0.65, Math.max(0.05, state.alarmVol * 0.65));

    const freqs = type === 'bell' ? [523.25, 1046.5]
      : type === 'chime' ? [587.33, 880, 1174.66]
      : type === 'gong' ? [196, 293.66, 392]
      : type === 'pulse' ? [440, 440]
      : [440, 554.37, 659.25];

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === 'gong' ? 'triangle' : 'sine';

      const startAt = now + (type === 'chime' ? idx * 0.14 : type === 'pulse' ? idx * 0.22 : 0);
      const dur = type === 'gong' ? 1.8 : type === 'pulse' ? 0.16 : 1.1;

      osc.frequency.setValueAtTime(f, startAt);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(vol / freqs.length, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);

      osc.connect(gain);
      gain.connect(masterCompressor);

      osc.start(startAt);
      osc.stop(startAt + dur + 0.03);
      activeAlarmNodes.push(osc, gain);
    });
  }
  // --- 2. Логика расчёта времени, переработки и журнала ---
  let lastAlarmFiredAt = 0;

  function getElapsedSeconds() {
    if (state.mode === 'idle') return 0;
    if (state.paused) return Math.max(0, Math.floor(state.pausedElapsed));
    return Math.max(0, Math.floor((Date.now() - state.startTime) / 1000));
  }

  function formatMMSS(totalSec) {
    const abs = Math.max(0, Math.floor(totalSec));
    const m = Math.floor(abs / 60);
    const s = abs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function addLog(text, type = 'work') {
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    state.logs.unshift({ time: timeStr, text, type });
    if (state.logs.length > 40) state.logs.length = 40;
    saveState();
    renderLogs();
  }

  function startWork() {
    ensureAudioContext();
    state.mode = 'work';
    state.paused = false;
    state.startTime = Date.now();
    state.pausedElapsed = 0;
    state.lastOvertimeStep = 0;
    lastAlarmFiredAt = Date.now();
    saveState();

    if (state.noiseType !== 'none') {
      startNoise(state.noiseType);
    }
    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('timer:state', { mode: 'work', paused: false });
    }
    updateUI();
  }

  function togglePause() {
    if (state.mode === 'idle') return;
    ensureAudioContext();
    if (!state.paused) {
      state.pausedElapsed = getElapsedSeconds();
      state.paused = true;
      stopNoise();
    } else {
      state.startTime = Date.now() - state.pausedElapsed * 1000;
      state.paused = false;
      if (state.mode === 'work' && state.noiseType !== 'none') {
        startNoise(state.noiseType);
      }
    }
    saveState();
    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('timer:state', { mode: state.mode, paused: state.paused });
    }
    updateUI();
  }

  function startRest() {
    ensureAudioContext();
    const workedSec = getElapsedSeconds();
    const workedMin = Math.max(1, Math.round(workedSec / 60));
    const restSec = Math.max(60, Math.round(workedSec * (state.restPct / 100)));

    addLog(`Поток: ${workedMin} мин → отдых ${Math.round(restSec / 60)} мин`, 'work');

    stopNoise();
    state.mode = 'rest';
    state.paused = false;
    state.startTime = Date.now();
    state.pausedElapsed = 0;
    state.restDuration = restSec;
    state.lastOvertimeStep = 0;
    lastAlarmFiredAt = Date.now();
    saveState();

    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('timer:state', { mode: 'rest', paused: false });
    }
    updateUI();
  }

  function finishRest(autoFinished = false) {
    const restMin = Math.max(1, Math.round(state.restDuration / 60));
    addLog(`Отдых завершён (${restMin} мин)`, 'rest');
    if (autoFinished) {
      playAlarm();
    }
    stopNoise();
    stopActiveAlarm();
    state.mode = 'idle';
    state.paused = false;
    state.startTime = 0;
    state.pausedElapsed = 0;
    state.lastOvertimeStep = 0;
    saveState();

    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('timer:state', { mode: 'idle', paused: false });
    }
    updateUI();
  }

  function resetAll() {
    stopNoise();
    stopActiveAlarm();
    state.mode = 'idle';
    state.paused = false;
    state.startTime = 0;
    state.pausedElapsed = 0;
    state.lastOvertimeStep = 0;
    saveState();

    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('timer:state', { mode: 'idle', paused: false });
    }
    updateUI();
  }

  function tick() {
    if (state.mode === 'idle' || state.paused) {
      updateDisplayOnly();
      return;
    }

    const elapsed = getElapsedSeconds();

    if (state.mode === 'work') {
      const targetSec = state.workMin * 60;
      if (elapsed >= targetSec) {
        const overtimeSec = elapsed - targetSec;
        const intervalSec = Math.max(60, state.overtimeInt * 60);
        const currentStep = Math.floor(overtimeSec / intervalSec) + 1;

        // Защита от ежеминутного звонка: звоним строго при переходе на новый шаг
        // И не чаще, чем (intervalSec - 5) секунд с прошлого сигнала
        const now = Date.now();
        const minGapMs = Math.max(45000, (intervalSec - 5) * 1000);

        if (currentStep > state.lastOvertimeStep) {
          state.lastOvertimeStep = currentStep;
          saveState();
          if (now - lastAlarmFiredAt >= minGapMs || currentStep === 1) {
            lastAlarmFiredAt = now;
            playAlarm();
          }
        }
      }
    } else if (state.mode === 'rest') {
      const remaining = state.restDuration - elapsed;
      if (remaining <= 0) {
        finishRest(true);
        return;
      }
    }

    updateDisplayOnly();
  }

  // --- 3. Отрисовка интерфейса Таймера ---
  function injectStyles() {
    if (document.getElementById('fw-timer-styles')) return;
    const style = document.createElement('style');
    style.id = 'fw-timer-styles';
    style.textContent = `
      .fw-t-wrap { display: flex; flex-direction: column; height: 100%; color: var(--text); }
      .fw-t-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .fw-t-mode { font-size: 12px; font-weight: 600; letter-spacing: .5px; text-transform: uppercase; color: var(--work); }
      .fw-t-mode.is-rest { color: var(--rest); }
      .fw-t-mode.is-overtime { color: var(--w2); }
      .fw-t-hint { font-size: 11px; color: var(--muted); }
      .fw-t-svg text { fill: var(--text); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 700; font-variant-numeric: tabular-nums; }
      .fw-t-ctrls { display: flex; gap: 6px; }
      .fw-t-btn-main { flex: 1; background: var(--work); color: #0b111b; font-weight: 600; }
      .fw-t-btn-main.is-rest { background: var(--rest); }
      .fw-t-btn-sec { background: rgba(255,255,255,.08); color: var(--text); border: 1px solid var(--brd); }
      .fw-t-btn-sec:hover { background: rgba(255,255,255,.14); }
      .fw-t-box { background: rgba(255,255,255,.03); border: 1px solid var(--brd); }
      .fw-t-bhdr { display: flex; justify-content: space-between; color: var(--muted); }
      .fw-t-chips { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
      .fw-t-chips.is-6 { grid-template-columns: repeat(6, 1fr); }
      .fw-t-chip { background: rgba(255,255,255,.05); color: var(--muted); border-radius: 8px; border: 1px solid transparent; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fw-t-chip.active { background: rgba(91,155,213,.22); color: #fff; border-color: rgba(91,155,213,.55); }
      .fw-t-vol { display: flex; align-items: center; gap: 8px; color: var(--muted); }
      .fw-t-sets { display: flex; flex-direction: column; }
      .fw-t-srow { display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--muted); }
      .fw-t-sbtns { display: flex; gap: 3px; }
      .fw-t-sbtns button { background: rgba(255,255,255,.05); color: var(--muted); border-radius: 7px; border: 1px solid transparent; min-width: 28px; }
      .fw-t-sbtns button.active { background: rgba(91,155,213,.22); color: #fff; border-color: rgba(91,155,213,.55); }
      .fw-t-log { background: rgba(0,0,0,.22); border: 1px solid var(--brd); border-radius: 12px; display: flex; flex-direction: column; min-height: 0; }
      .fw-t-lhdr { display: flex; justify-content: space-between; align-items: center; color: var(--muted); font-size: 10px; margin-bottom: 3px; flex-shrink: 0; }
      .fw-t-llist { overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 2px; }
      .fw-t-litem { display: flex; justify-content: space-between; gap: 6px; color: var(--text); opacity: .88; }
      .fw-t-litem span:first-child { color: var(--muted); }
    `;
    document.head.appendChild(style);
  }

  function updateDisplayOnly() {
    if (!rootEl) return;
    const elapsed = getElapsedSeconds();
    const dispText = rootEl.querySelector('#fw-t-digits');
    const modeEl = rootEl.querySelector('#fw-t-mode');
    const hintEl = rootEl.querySelector('#fw-t-hint');

    let shownTime = '00:00';
    let modeLabel = 'ГОТОВ К ПОТОКУ';
    let hintLabel = `Цель: ${state.workMin} мин · Отдых: ${state.restPct}%`;
    let overtimeClass = '';

    if (state.mode === 'work') {
      shownTime = formatMMSS(elapsed);
      const targetSec = state.workMin * 60;
      if (elapsed >= targetSec) {
        const overMin = Math.floor((elapsed - targetSec) / 60);
        modeLabel = state.paused ? 'ПАУЗА (ПЕРЕРАБОТКА)' : `ПЕРЕРАБОТКА +${overMin} МИН`;
        hintLabel = `Пора отдохнуть (~${Math.max(1, Math.round(elapsed * state.restPct / 6000))} мин)`;
        overtimeClass = overMin >= state.overtimeInt * 2 ? 'overtime-3'
          : overMin >= state.overtimeInt ? 'overtime-2' : 'overtime-1';
      } else {
        modeLabel = state.paused ? 'ПОТОК НА ПАУЗЕ' : 'В ПОТОКЕ';
        const leftMin = Math.ceil((targetSec - elapsed) / 60);
        hintLabel = `До отдыха: ~${leftMin} мин`;
      }
    } else if (state.mode === 'rest') {
      const rem = Math.max(0, state.restDuration - elapsed);
      shownTime = formatMMSS(rem);
      modeLabel = state.paused ? 'ОТДЫХ НА ПАУЗЕ' : 'ВОССТАНОВЛЕНИЕ';
      hintLabel = 'Глаза и спина отдыхают';
    }

    if (dispText && dispText.textContent !== shownTime) {
      dispText.textContent = shownTime;
    }
    if (modeEl) {
      modeEl.textContent = modeLabel;
      modeEl.className = 'fw-t-mode' + (state.mode === 'rest' ? ' is-rest' : overtimeClass ? ' is-overtime' : '');
    }
    if (hintEl) {
      hintEl.textContent = hintLabel;
    }
    if (cardEl) {
      cardEl.classList.remove('overtime-1', 'overtime-2', 'overtime-3');
      if (overtimeClass) cardEl.classList.add(overtimeClass);
    }
    document.title = state.mode === 'idle' ? 'Flow Workplace' : `${shownTime} — ${modeLabel}`;
  }

  function renderLogs() {
    if (!rootEl) return;
    const list = rootEl.querySelector('#fw-t-llist');
    if (!list) return;
    if (!state.logs.length) {
      list.innerHTML = '<div style="color:var(--muted);opacity:.7">Завершенных циклов пока нет</div>';
      return;
    }
    list.innerHTML = state.logs.map((l) => `
      <div class="fw-t-litem"><span>${l.time}</span><span>${l.text}</span></div>
    `).join('');
  }

  function updateUI() {
    if (!rootEl) return;
    updateDisplayOnly();

    const ctrls = rootEl.querySelector('#fw-t-ctrls');
    if (ctrls) {
      if (state.mode === 'idle') {
        ctrls.innerHTML = `<button type="button" class="fw-t-btn-main" data-act="start">▶ Начать поток</button>`;
      } else if (state.mode === 'work') {
        ctrls.innerHTML = `
          <button type="button" class="fw-t-btn-sec" data-act="pause">${state.paused ? '▶ Продолжить' : '⏸ Пауза'}</button>
          <button type="button" class="fw-t-btn-main is-rest" data-act="rest">☕ Отдых</button>
          <button type="button" class="fw-t-btn-sec" data-act="reset" title="Сбросить">↺</button>
        `;
      } else {
        ctrls.innerHTML = `
          <button type="button" class="fw-t-btn-sec" data-act="pause">${state.paused ? '▶ Продолжить' : '⏸ Пауза'}</button>
          <button type="button" class="fw-t-btn-main" data-act="finish-rest">✓ Завершить отдых</button>
        `;
      }
    }

    rootEl.querySelectorAll('[data-noise]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.noise === state.noiseType);
    });
    rootEl.querySelectorAll('[data-alarm]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.alarm === state.alarmType);
    });
    rootEl.querySelectorAll('[data-work-min]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.workMin) === state.workMin);
    });
    rootEl.querySelectorAll('[data-rest-pct]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.restPct) === state.restPct);
    });
    rootEl.querySelectorAll('[data-over-int]').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.overInt) === state.overtimeInt);
    });
  }

  function mount(container, card) {
    rootEl = container;
    cardEl = card;
    injectStyles();

    container.innerHTML = `
      <div class="fw-t-wrap">
        <div class="fw-t-top">
          <span id="fw-t-mode" class="fw-t-mode">ГОТОВ К ПОТОКУ</span>
          <span id="fw-t-hint" class="fw-t-hint"></span>
        </div>

        <div class="fw-t-disp-wrap">
          <svg class="fw-t-svg" viewBox="0 0 240 68">
            <text id="fw-t-digits" x="120" y="52" text-anchor="middle" font-size="56">00:00</text>
          </svg>
        </div>

        <div id="fw-t-ctrls" class="fw-t-ctrls"></div>

        <div class="fw-t-box">
          <div class="fw-t-bhdr"><span>Фоновый шум потока</span><span>${Math.round(state.noiseVol * 100)}%</span></div>
          <div class="fw-t-chips">
            ${NOISES.map((n) => `<button type="button" class="fw-t-chip" data-noise="${n.id}">${n.name}</button>`).join('')}
          </div>
          <div class="fw-t-vol" style="margin-top:4px">
            <span>Громкость</span>
            <input type="range" id="fw-t-nvol" min="0" max="1" step="0.02" value="${state.noiseVol}" />
          </div>
        </div>

        <div class="fw-t-box">
          <div class="fw-t-bhdr"><span>Звуковой сигнал</span><button type="button" id="fw-t-test-alarm" style="background:none;color:var(--work);font-size:10px;padding:0">Проверка ♪</button></div>
          <div class="fw-t-chips is-6">
            ${ALARMS.map((a) => `<button type="button" class="fw-t-chip" data-alarm="${a.id}">${a.name}</button>`).join('')}
          </div>
          <div class="fw-t-vol" style="margin-top:4px">
            <span>Громкость</span>
            <input type="range" id="fw-t-avol" min="0" max="1" step="0.02" value="${state.alarmVol}" />
          </div>
        </div>

        <div class="fw-t-sets">
          <div class="fw-t-srow">
            <span>Поток (мин)</span>
            <div class="fw-t-sbtns">${PRESETS.workMin.map((v) => `<button type="button" data-work-min="${v}">${v}</button>`).join('')}</div>
          </div>
          <div class="fw-t-srow">
            <span>Отдых (%)</span>
            <div class="fw-t-sbtns">${PRESETS.restPct.map((v) => `<button type="button" data-rest-pct="${v}">${v}%</button>`).join('')}</div>
          </div>
          <div class="fw-t-srow">
            <span>Сигнал переработки</span>
            <div class="fw-t-sbtns">${PRESETS.overtimeInt.map((v) => `<button type="button" data-over-int="${v}">${v}м</button>`).join('')}</div>
          </div>
        </div>

        <div class="fw-t-log">
          <div class="fw-t-lhdr">
            <span>Журнал потока</span>
            <button type="button" id="fw-t-clear-log" style="background:none;color:var(--muted);font-size:10px;padding:0">Очистить</button>
          </div>
          <div id="fw-t-llist" class="fw-t-llist"></div>
        </div>
      </div>
    `;

    container.addEventListener('click', (e) => {
      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        const act = actBtn.dataset.act;
        if (act === 'start') startWork();
        else if (act === 'pause') togglePause();
        else if (act === 'rest') startRest();
        else if (act === 'finish-rest') finishRest(false);
        else if (act === 'reset') resetAll();
        return;
      }

      const noiseBtn = e.target.closest('[data-noise]');
      if (noiseBtn) {
        state.noiseType = noiseBtn.dataset.noise;
        saveState();
        if (state.noiseType === 'none') stopNoise();
        else if (state.mode === 'work' && !state.paused) startNoise(state.noiseType);
        updateUI();
        return;
      }

      const alarmBtn = e.target.closest('[data-alarm]');
      if (alarmBtn) {
        state.alarmType = alarmBtn.dataset.alarm;
        saveState();
        playAlarm(state.alarmType);
        updateUI();
        return;
      }

      const workBtn = e.target.closest('[data-work-min]');
      if (workBtn) {
        state.workMin = Number(workBtn.dataset.workMin);
        state.lastOvertimeStep = 0;
        saveState();
        updateUI();
        return;
      }

      const restBtn = e.target.closest('[data-rest-pct]');
      if (restBtn) {
        state.restPct = Number(restBtn.dataset.restPct);
        saveState();
        updateUI();
        return;
      }

      const overBtn = e.target.closest('[data-over-int]');
      if (overBtn) {
        state.overtimeInt = Number(overBtn.dataset.overInt);
        state.lastOvertimeStep = 0;
        lastAlarmFiredAt = Date.now();
        saveState();
        updateUI();
      }
    });

    container.querySelector('#fw-t-nvol').addEventListener('input', (e) => {
      state.noiseVol = Number(e.target.value);
      const hdrVal = e.target.closest('.fw-t-box').querySelector('.fw-t-bhdr span:last-child');
      if (hdrVal) hdrVal.textContent = `${Math.round(state.noiseVol * 100)}%`;
      updateNoiseVolume();
      saveState();
    });

    container.querySelector('#fw-t-avol').addEventListener('input', (e) => {
      state.alarmVol = Number(e.target.value);
      saveState();
    });

    container.querySelector('#fw-t-test-alarm').addEventListener('click', () => {
      playAlarm(state.alarmType);
    });

    container.querySelector('#fw-t-clear-log').addEventListener('click', () => {
      state.logs = [];
      saveState();
      renderLogs();
    });

    renderLogs();
    updateUI();

    if (!isMounted) {
      isMounted = true;
      if (tickTimer) clearInterval(tickTimer);
      tickTimer = setInterval(tick, 1000);
    }
  }

  if (window.FlowWorkspace) {
    window.FlowWorkspace.registerWidget({
      id: 'timer',
      title: 'Таймер потока',
      minHeight: 135,
      condenseHeight: 335,
      mount
    });
  }
})();
