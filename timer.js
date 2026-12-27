/**
 * Ядро таймеров «Поток» и «Помидоро» (timer.js)
 * Управляет вкладками режимов, звуковым синтезатором (белый шум и сигналы), автоприглушением, WakeLock и журналом сессий.
 */
(() => {
  'use strict';

  const LOG_KEY = 'flow_timer_log_v1';
  const MODE_KEY = 'flow_timer_active_mode_v1';

  const modes = new Map();
  let activeModeId = localStorage.getItem(MODE_KEY) || 'flow';
  let dom = {};
  let cardEl = null;
  let footEl = null;
  let confirmModalEl = null;

  // --- Состояние звука и синтезатора (с автоприглушением и LFO-модуляцией) ---
  let ac = null;
  let noiseType = 'none';
  let signalType = 'gong';
  let noiseVol = 0.5;
  let signalVol = 0.8;
  let masterGain = null;
  let duckGain = null;
  let bgGain = null;
  let bgSubGain = null;
  let bgNodes = [];
  let duckRestoreTimer = null;
  let previewTimer = null;
  let schedTimers = [];
  let manualTimers = [];
  let lastMatchedDeadline = 0;
  let wakeLock = null;
  let sleepTimer = null;

  const NOISE_SUB_LEVELS = {
    brown: 0.42, // Водопад
    rain:  0.55, // Дождь
    drone: 0.34  // Эмбиент
  };

  function calcNoiseGain(vol) {
    const v = Math.max(0, Math.min(1, vol));
    return Math.pow(v, 2) * 0.55;
  }

  function calcSignalGain(vol) {
    const v = Math.max(0, Math.min(1, vol));
    return Math.pow(v, 1.6) * 0.52;
  }

  function ensureAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!ac) {
      ac = new Ctx();
      masterGain = ac.createGain();
      masterGain.gain.setValueAtTime(1.0, ac.currentTime);
      masterGain.connect(ac.destination);

      duckGain = ac.createGain();
      duckGain.gain.setValueAtTime(1.0, ac.currentTime);
      duckGain.connect(masterGain);
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  function wakeAudio() {
    ensureAudio();
  }

  // Плавное приглушение фонового шума при сигналах, голосе и активном медиаплеере
  function duckBg(holdMs = 2000, targetLevel = 0.16) {
    const ctx = ensureAudio();
    if (!ctx || !duckGain) return;
    clearTimeout(duckRestoreTimer);
    const now = ctx.currentTime;
    duckGain.gain.cancelScheduledValues(now);
    duckGain.gain.setTargetAtTime(Math.max(0.05, targetLevel), now, 0.08);
    duckRestoreTimer = setTimeout(() => {
      if (!ac || !duckGain) return;
      const mediaActive = Boolean(window.FlowMedia?.isAnyPlaying?.());
      const restoreTo = mediaActive ? 0.38 : 1.0;
      duckGain.gain.setTargetAtTime(restoreTo, ac.currentTime, 0.28);
    }, holdMs);
  }

  function syncBgWithMedia() {
    if (!ac || !duckGain) return;
    const mediaActive = Boolean(window.FlowMedia?.isAnyPlaying?.());
    duckGain.gain.setTargetAtTime(mediaActive ? 0.38 : 1.0, ac.currentTime, 0.35);
  }

  function clearScheduledSignal() {
    schedTimers.forEach((id) => clearTimeout(id));
    schedTimers = [];
  }

  function clearManualSignal() {
    manualTimers.forEach((id) => clearTimeout(id));
    manualTimers = [];
  }

  function triggerTone(volMult = 1) {
    const ctx = ensureAudio();
    if (!ctx || signalVol <= 0.01) return;
    duckBg(1800, 0.14);
    window.FlowWorkspace?.emit('media:duck', { hold: 2000 });
    window.FlowMedia?.duck?.(2000);
    window.FlowRadio?.duck?.(2000);

    const v = Math.min(0.65, calcSignalGain(signalVol) * volMult);
    const dest = masterGain || ctx.destination;
    const now = ctx.currentTime + 0.02;

    if (signalType === 'bowl') {
      [293.66, 440, 587.33].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(v / (idx + 1), now + 0.08);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 1.4);
        osc.connect(g);
        g.connect(dest);
        osc.start(now);
        osc.stop(now + 1.45);
      });
    } else if (signalType === 'chime') {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + idx * 0.14);
        g.gain.setValueAtTime(0.0001, now + idx * 0.14);
        g.gain.linearRampToValueAtTime(v * 0.85, now + idx * 0.14 + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.55);
        osc.connect(g);
        g.connect(dest);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.6);
      });
    } else if (signalType === 'pulse') {
      for (let i = 0; i < 3; i++) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(660, now + i * 0.22);
        g.gain.setValueAtTime(0.0001, now + i * 0.22);
        g.gain.linearRampToValueAtTime(v * 0.9, now + i * 0.22 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.22 + 0.15);
        osc.connect(g);
        g.connect(dest);
        osc.start(now + i * 0.22);
        osc.stop(now + i * 0.22 + 0.18);
      }
    } else {
      // gong
      [196.0, 293.66, 392.0].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = idx === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(f, now);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(v / (idx * 0.6 + 1), now + 0.04);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);
        osc.connect(g);
        g.connect(dest);
        osc.start(now);
        osc.stop(now + 1.2);
      });
    }
  }

  function playSignal(delaySec = 0, isScheduled = false) {
    if (!isScheduled || delaySec <= 0) {
      triggerTone(1);
      return;
    }
    clearScheduledSignal();
    const targetTs = Date.now() + delaySec * 1000;
    const tid = setTimeout(() => {
      lastMatchedDeadline = targetTs;
      triggerTone(1);
    }, Math.max(0, delaySec * 1000));
    schedTimers.push(tid);
  }

  function isDeadlineMatched(nowTs) {
    return lastMatchedDeadline > 0 && Math.abs(nowTs - lastMatchedDeadline) < 2500;
  }

  function stopBg(fadeSec = 0.45) {
    clearTimeout(previewTimer);
    if (!ac || !bgGain) {
      bgNodes.forEach((n) => { try { n.stop?.(); n.disconnect?.(); } catch (e) {} });
      bgNodes = [];
      bgSubGain = null;
      return;
    }
    const g = bgGain;
    const sub = bgSubGain;
    const nodes = [...bgNodes];
    bgGain = null;
    bgSubGain = null;
    bgNodes = [];
    try {
      const t = ac.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
      setTimeout(() => {
        nodes.forEach((n) => { try { n.stop?.(); n.disconnect?.(); } catch (e) {} });
        try { sub?.disconnect(); g.disconnect(); } catch (e) {}
      }, fadeSec * 1000 + 60);
    } catch (e) {}
  }

  function startBg(fadeSec = 0.65) {
    stopBg(0.18);
    if (noiseType === 'none' || noiseVol <= 0.01) return;
    const ctx = ensureAudio();
    if (!ctx) return;

    const envGain = ctx.createGain();
    const subGain = ctx.createGain();
    const targetGain = calcNoiseGain(noiseVol);
    const subLevel = NOISE_SUB_LEVELS[noiseType] ?? 0.45;

    envGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    envGain.gain.linearRampToValueAtTime(Math.max(0.0001, targetGain), ctx.currentTime + fadeSec);
    subGain.gain.setValueAtTime(subLevel, ctx.currentTime);

    subGain.connect(envGain);
    envGain.connect(duckGain || masterGain || ctx.destination);
    bgGain = envGain;
    bgSubGain = subGain;
    syncBgWithMedia();

    if (noiseType === 'drone') {
      [110, 164.81, 220].forEach((freq) => {
        const osc = ctx.createOscillator();
        const lp = ctx.createBiquadFilter();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, ctx.currentTime);
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(320, ctx.currentTime);
        osc.connect(lp);
        lp.connect(subGain);
        osc.start();
        bgNodes.push(osc, lp);
      });
      return;
    }

    const bufSize = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufSize; i++) {
      const white = Math.random() * 2 - 1;
      if (noiseType === 'brown') {
        data[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = data[i];
        data[i] *= 2.8;
      } else {
        data[i] = white * 0.48;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = noiseType === 'rain' ? 'bandpass' : 'lowpass';
    filter.frequency.setValueAtTime(noiseType === 'rain' ? 1050 : 360, ctx.currentTime);
    if (noiseType === 'rain') filter.Q.setValueAtTime(0.85, ctx.currentTime);

    // Мягкая живая волна громкости (LFO), чтобы шум дышал как настоящий водопад/дождь
    const lfo = ctx.createOscillator();
    const lfoDepth = ctx.createGain();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(noiseType === 'rain' ? 0.14 : 0.09, ctx.currentTime);
    lfoDepth.gain.setValueAtTime(subLevel * 0.16, ctx.currentTime);
    lfo.connect(lfoDepth);
    lfoDepth.connect(subGain.gain);
    lfo.start();

    src.connect(filter);
    filter.connect(subGain);
    src.start();
    bgNodes.push(src, filter, lfo, lfoDepth);
  }

  function previewBg(keepCheckFn) {
    startBg(0.35);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (!keepCheckFn || !keepCheckFn()) stopBg(0.5);
    }, 2400);
  }
  // --- Журнал сессий дня ---
  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadLogs() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOG_KEY) || 'null');
      if (!raw || raw.date !== getTodayTag() || !Array.isArray(raw.items)) return [];
      return raw.items;
    } catch (e) {
      return [];
    }
  }

  let sessionLogs = loadLogs();
  const logContainers = new Set();

  function saveLogs() {
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify({ date: getTodayTag(), items: sessionLogs.slice(0, 60) }));
    } catch (e) {}
  }

  function fmtDurShort(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}м ${r}с` : `${r}с`;
  }

  function renderAllLogs() {
    const totalWork = sessionLogs.reduce((acc, x) => acc + (Number(x.workSec) || 0), 0);
    const html = `
      <div class="fw-t-lhdr">
        <span>Журнал дня · Фокус: <strong>${Math.floor(totalWork / 60)} мин</strong></span>
        ${sessionLogs.length ? '<button type="button" class="fw-t-lclr" data-log-clr="1">Очистить</button>' : ''}
      </div>
      <div class="fw-t-llist">
        ${sessionLogs.length ? sessionLogs.map((it) => `
          <div class="fw-t-litem ${it.mode === 'pomodoro' ? 'pomo' : ''}">
            <span><span class="fw-t-ldot"></span>${it.mode === 'pomodoro' ? 'Помидоро' : 'Поток'} · ${it.tm}</span>
            <span>Работа: ${fmtDurShort(it.workSec)} · Отдых: ${fmtDurShort(it.restSec)}</span>
          </div>
        `).join('') : '<div style="font-size:11px;color:var(--muted);text-align:center;padding:6px 0">Завершённых сессий сегодня пока нет</div>'}
      </div>
    `;

    logContainers.forEach((box) => {
      box.innerHTML = html;
      const clr = box.querySelector('[data-log-clr]');
      if (clr) {
        clr.onclick = () => {
          sessionLogs = [];
          saveLogs();
          renderAllLogs();
        };
      }
    });
  }

  function addSessionEntry({ mode, workSec, restSec, restPending }) {
    const now = new Date();
    const tm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const id = 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    sessionLogs.unshift({ id, mode, workSec: Math.max(0, workSec), restSec: Math.max(0, restSec), restPending: Boolean(restPending), tm });
    saveLogs();
    renderAllLogs();
    return id;
  }

  function updateSessionRest(id, restSec, restPending) {
    const item = sessionLogs.find((x) => x.id === id);
    if (!item) return;
    item.restSec = Math.max(0, restSec);
    item.restPending = Boolean(restPending);
    saveLogs();
    renderAllLogs();
  }

  function attachLogContainer(el) {
    if (!el) return;
    logContainers.add(el);
    renderAllLogs();
  }

  // --- WakeLock, уведомления и палитра ---
  async function setWakeLock(enable) {
    if (!('wakeLock' in navigator)) return;
    try {
      if (enable && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!enable && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch (e) {}
  }

  function triggerVibe(pattern) {
    try { navigator.vibrate?.(pattern); } catch (e) {}
  }

  function sendNotif(lvl, title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, { body, tag: 'flow-anchor-' + lvl, renotify: true });
      n.onclick = () => { window.focus(); n.close(); };
    } catch (e) {}
  }

  function setFavicon() {}
  function keepWave() { document.body.classList.remove('paused-anim', 'bg-sleep'); }
  function scheduleSleep(delayMs = 2000) {
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => {
      document.body.classList.add('paused-anim');
    }, delayMs);
  }

  function paintSlider(el, pct, color) {
    if (!el) return;
    el.style.setProperty('--track-bg', `linear-gradient(to right,${color} 0%,${color} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  // --- Управление вкладками «Поток» и «Помидоро» ---
  function showSwitchConfirm(info, onConfirm) {
    if (!confirmModalEl) {
      confirmModalEl = document.createElement('div');
      confirmModalEl.className = 'pomo-modal-bg';
      confirmModalEl.addEventListener('click', (e) => {
        if (e.target === confirmModalEl) confirmModalEl.classList.remove('open');
      });
      document.body.appendChild(confirmModalEl);
    }
    confirmModalEl.innerHTML = `
      <div class="pomo-modal">
        <div class="pomo-modal-title">${info.title}</div>
        <div class="pomo-modal-desc">${info.desc}</div>
        <div class="pomo-modal-acts">
          <button type="button" class="fw-btn-warn" id="fwt-sw-ok">${info.okLabel || 'Перейти'}</button>
          <button type="button" class="fw-btn-sec" id="fwt-sw-cancel">Остаться</button>
        </div>
      </div>
    `;
    confirmModalEl.querySelector('#fwt-sw-cancel').onclick = () => confirmModalEl.classList.remove('open');
    confirmModalEl.querySelector('#fwt-sw-ok').onclick = () => {
      confirmModalEl.classList.remove('open');
      onConfirm();
    };
    confirmModalEl.classList.add('open');
  }

  function performSwitchMode(nextId) {
    if (!modes.has(nextId) || nextId === activeModeId) return;
    const prev = modes.get(activeModeId);
    prev?.onDeactivate?.();
    activeModeId = nextId;
    try { localStorage.setItem(MODE_KEY, activeModeId); } catch (e) {}
    renderTabs();
    modes.forEach((m, id) => {
      if (m.paneEl) m.paneEl.style.display = id === activeModeId ? 'flex' : 'none';
    });
    const cur = modes.get(activeModeId);
    cur?.onActivate?.();
    cur?.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
  }

  function switchMode(nextId) {
    if (!modes.has(nextId) || nextId === activeModeId) return;
    const prev = modes.get(activeModeId);
    const guard = prev?.canDeactivate?.();
    if (guard) {
      showSwitchConfirm(guard, () => performSwitchMode(nextId));
      return;
    }
    performSwitchMode(nextId);
  }

  function renderTabs() {
    if (!dom.tabs) return;
    const ordered = ['flow', 'pomodoro'].map((id) => modes.get(id)).filter(Boolean);
    dom.tabs.innerHTML = ordered.map((m) => `
      <button type="button" class="fw-t-tab ${m.id === activeModeId ? 'active' : ''}" data-tmode="${m.id}">
        ${m.label}
      </button>
    `).join('');
    dom.tabs.querySelectorAll('[data-tmode]').forEach((btn) => {
      btn.onclick = () => switchMode(btn.dataset.tmode);
    });
  }

  function mountModePane(def) {
    if (!dom.panes || def.mounted) return;
    def.mounted = true;
    const pane = document.createElement('div');
    pane.className = 'fw-t-pane';
    pane.style.display = def.id === activeModeId ? 'flex' : 'none';
    dom.panes.appendChild(pane);
    def.paneEl = pane;
    def.mount(pane, cardEl, footEl);
  }

  function registerMode(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    modes.set(def.id, def);
    if (!localStorage.getItem(MODE_KEY) && def.defaultActive) {
      activeModeId = def.id;
    }
    if (dom.panes) {
      mountModePane(def);
      renderTabs();
      if (def.id === activeModeId) {
        def.onActivate?.();
        def.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
      }
    }
  }

  function mount(container, card, foot) {
    cardEl = card;
    footEl = foot || null;
    container.innerHTML = `
      <div class="fw-t-shell">
        <div class="fw-t-tabs" data-role="tabs"></div>
        <div class="fw-t-panes" data-role="panes"></div>
      </div>
    `;
    dom.tabs = container.querySelector('[data-role="tabs"]');
    dom.panes = container.querySelector('[data-role="panes"]');

    modes.forEach(mountModePane);
    if (!modes.has(activeModeId) && modes.size > 0) {
      activeModeId = [...modes.keys()][0];
    }
    renderTabs();
    const cur = modes.get(activeModeId);
    cur?.onActivate?.();
    cur?.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
  }

  window.FlowWorkspace?.on('media:duck', (p) => duckBg(p?.hold || 2000, 0.16));

  document.addEventListener('visibilitychange', () => {
    const vis = document.visibilityState === 'visible';
    modes.get(activeModeId)?.onVisibility?.(vis);
  });

  window.addEventListener('pagehide', () => {
    modes.get(activeModeId)?.onPageHide?.();
  });

  document.addEventListener('pointerdown', () => {
    modes.get(activeModeId)?.onUnlockAudio?.();
  }, { once: true });

  window.FlowWorkspace?.registerWidget({
    id: 'timer',
    title: 'Таймер Потока и Помидоро',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 130,
    mount,
    onResize(mode) {
      modes.get(activeModeId)?.onResize?.(mode);
    }
  });

  window.FlowTimerCore = {
    registerMode,
    getActiveMode: () => activeModeId,
    getFooterElement: () => footEl,
    getNoise: () => noiseType,
    setNoise: (t) => { noiseType = t; },
    getSignal: () => signalType,
    setSignal: (t) => { signalType = t; },
    getNoiseVol: () => noiseVol,
    setNoiseVol: (v) => {
      noiseVol = Math.max(0, Math.min(1, v));
      if (bgGain && ac) {
        const g = Math.max(0.0001, calcNoiseGain(noiseVol));
        bgGain.gain.setTargetAtTime(g, ac.currentTime, 0.04);
      }
    },
    getSignalVol: () => signalVol,
    setSignalVol: (v) => { signalVol = Math.max(0, Math.min(1, v)); },
    startBg,
    stopBg,
    previewBg,
    duckBg,
    syncBgWithMedia,
    playSignal,
    clearScheduledSignal,
    clearManualSignal,
    isDeadlineMatched,
    setWakeLock,
    wakeAudio,
    triggerVibe,
    sendNotif,
    setFavicon,
    keepWave,
    scheduleSleep,
    paintSlider,
    formatTime,
    addSessionEntry,
    updateSessionRest,
    attachLogContainer
  };
})();
