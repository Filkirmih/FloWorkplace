/**
 * Ядро таймеров «Поток» и «Помидоро» (timer.js)
 * Управляет вкладками режимов, звуковым синтезатором (белый шум и сигналы), WakeLock и журналом сессий.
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

  // --- Состояние звука и синтезатора ---
  let ac = null;
  let noiseType = 'none';
  let signalType = 'gong';
  let noiseVol = 0.5;
  let signalVol = 0.8;
  let bgGain = null;
  let bgNodes = [];
  let previewTimer = null;
  let schedTimers = [];
  let manualTimers = [];
  let lastMatchedDeadline = 0;
  let wakeLock = null;
  let sleepTimer = null;

  function ensureAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!ac) ac = new Ctx();
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  function wakeAudio() {
    ensureAudio();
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
    window.FlowWorkspace?.emit('media:duck', { hold: 2000 });
    window.FlowMedia?.duck?.(2000);
    window.FlowRadio?.duck?.(2000);

    const v = Math.min(0.45, signalVol * 0.36 * volMult);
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
        g.connect(ctx.destination);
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
        g.connect(ctx.destination);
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
        g.connect(ctx.destination);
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
        g.connect(ctx.destination);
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

  function stopBg(fadeSec = 0.35) {
    clearTimeout(previewTimer);
    if (!ac || !bgGain) {
      bgNodes.forEach((n) => { try { n.stop?.(); n.disconnect?.(); } catch (e) {} });
      bgNodes = [];
      return;
    }
    const g = bgGain;
    const nodes = [...bgNodes];
    bgGain = null;
    bgNodes = [];
    try {
      const t = ac.currentTime;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + fadeSec);
      setTimeout(() => {
        nodes.forEach((n) => { try { n.stop?.(); n.disconnect?.(); } catch (e) {} });
        try { g.disconnect(); } catch (e) {}
      }, fadeSec * 1000 + 60);
    } catch (e) {}
  }

  function startBg(fadeSec = 0.5) {
    stopBg(0.15);
    if (noiseType === 'none' || noiseVol <= 0.01) return;
    const ctx = ensureAudio();
    if (!ctx) return;

    const master = ctx.createGain();
    const targetGain = Math.min(0.28, noiseVol * 0.22);
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + fadeSec);
    master.connect(ctx.destination);
    bgGain = master;

    if (noiseType === 'drone') {
      [110, 164.81, 220].forEach((freq) => {
        const osc = ctx.createOscillator();
        const lp = ctx.createBiquadFilter();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, ctx.currentTime);
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(340, ctx.currentTime);
        osc.connect(lp);
        lp.connect(master);
        osc.start();
        bgNodes.push(osc, lp);
      });
      return;
    }

    const bufSize = ctx.sampleRate * 2;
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
        data[i] = white * 0.45;
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = noiseType === 'rain' ? 'bandpass' : 'lowpass';
    filter.frequency.setValueAtTime(noiseType === 'rain' ? 1100 : 380, ctx.currentTime);

    src.connect(filter);
    filter.connect(master);
    src.start();
    bgNodes.push(src, filter);
  }

  function previewBg(keepCheckFn) {
    startBg(0.25);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (!keepCheckFn || !keepCheckFn()) stopBg(0.4);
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
      if (bgGain && ac) bgGain.gain.setValueAtTime(Math.min(0.28, noiseVol * 0.22), ac.currentTime);
    },
    getSignalVol: () => signalVol,
    setSignalVol: (v) => { signalVol = Math.max(0, Math.min(1, v)); },
    startBg,
    stopBg,
    previewBg,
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
