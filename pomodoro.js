/**
 * Режим «Помидоро» (pomodoro.js)
 * Стили вынесены в style.css. Кнопки управления закреплены в нижнем футере карточки.
 */
(() => {
  'use strict';

  const POMO_KEY = 'flow_pomodoro_v1';
  const PREFS_KEY = 'flow_timer_prefs_v1';
  const NOISE_LABELS = { none: 'Без шума', brown: 'Водопад', rain: 'Дождь', drone: 'Эмбиент' };
  const NOISE_TYPES = ['none', 'brown', 'rain', 'drone'];
  const SIGNAL_TYPES = ['gong', 'bowl', 'chime', 'pulse'];
  const PRESETS = {
    '15-3-10':  { work: 900,  short: 180, long: 600,  label: '15 / 3 / 10' },
    '25-5-15':  { work: 1500, short: 300, long: 900,  label: '25 / 5 / 15' },
    '50-10-20': { work: 3000, short: 600, long: 1200, label: '50 / 10 / 20' }
  };

  let preset = '25-5-15';
  let phase = 'work';
  let round = 1;
  const totalRounds = 4;
  let state = 'idle';
  let remMs = 1500000;
  let endAt = 0;
  let phaseElapsedMs = 0;
  let phaseStartAt = 0;
  let activeSessionId = '';
  let lastSec = -1;
  let lastTitle = '';
  let tickId = null;
  let modalEl = null;
  let activeNotif = null;
  let footEl = null;
  let dom = {};
  let pendingResume = false;
  let alarmActive = false;

  const core = () => window.FlowTimerCore;

  const HAPPY_TOMATO_SVG = `<svg class="pomo-hero" viewBox="0 0 140 140" xmlns="http://${'www.w3.org/2000/svg'}">
    <defs>
      <radialGradient id="tomBody" cx="38%" cy="32%" r="65%">
        <stop offset="0%" stop-color="#ff8a80"/>
        <stop offset="55%" stop-color="#e05a5a"/>
        <stop offset="100%" stop-color="#a83232"/>
      </radialGradient>
    </defs>
    <ellipse cx="70" cy="128" rx="36" ry="6" fill="rgba(0,0,0,.35)"/>
    <circle cx="70" cy="76" r="46" fill="url(#tomBody)"/>
    <ellipse cx="52" cy="54" rx="11" ry="6" transform="rotate(-28 52 54)" fill="rgba(255,255,255,.32)"/>
    <path d="M70 33 C66 20, 56 16, 48 20 C56 24, 62 28, 66 35 Z" fill="#4caf50"/>
    <path d="M70 33 C74 18, 86 14, 94 19 C85 23, 78 28, 74 35 Z" fill="#68b88e"/>
    <path d="M70 34 C58 28, 44 33, 40 42 C51 39, 61 38, 68 38 Z" fill="#388e3c"/>
    <path d="M70 34 C82 28, 96 33, 100 42 C89 39, 79 38, 72 38 Z" fill="#4caf50"/>
    <path d="M70 34 C69 24, 71 16, 75 11" stroke="#2e7d32" stroke-width="4" stroke-linecap="round" fill="none"/>
    <path d="M49 69 Q55 62 61 69" stroke="#1b1f29" stroke-width="3.5" stroke-linecap="round" fill="none"/>
    <path d="M79 69 Q85 62 91 69" stroke="#1b1f29" stroke-width="3.5" stroke-linecap="round" fill="none"/>
    <ellipse cx="45" cy="78" rx="6" ry="3.5" fill="rgba(255,180,180,.55)"/>
    <ellipse cx="95" cy="78" rx="6" ry="3.5" fill="rgba(255,180,180,.55)"/>
    <path d="M55 82 Q70 98 85 82 Z" fill="#1b1f29"/>
    <path d="M61 88 Q70 95 79 88 Q70 84 61 88 Z" fill="#ff7675"/>
  </svg>`;

  let tomatoIconUrl = '';

  function getTomatoIcon() {
    if (tomatoIconUrl) return tomatoIconUrl;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d');
    x.fillStyle = '#181a1f';
    x.beginPath();
    x.roundRect(0, 0, 128, 128, 28);
    x.fill();
    const g = x.createRadialGradient(52, 48, 8, 64, 70, 48);
    g.addColorStop(0, '#ff8a80');
    g.addColorStop(0.55, '#e05a5a');
    g.addColorStop(1, '#a83232');
    x.fillStyle = g;
    x.beginPath();
    x.arc(64, 70, 42, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#4caf50';
    x.beginPath();
    x.moveTo(64, 31);
    x.quadraticCurveTo(46, 18, 36, 28);
    x.quadraticCurveTo(50, 34, 64, 34);
    x.fill();
    x.beginPath();
    x.moveTo(64, 31);
    x.quadraticCurveTo(82, 18, 92, 28);
    x.quadraticCurveTo(78, 34, 64, 34);
    x.fill();
    x.strokeStyle = '#2e7d32';
    x.lineWidth = 4;
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(64, 32);
    x.quadraticCurveTo(63, 21, 69, 15);
    x.stroke();
    x.strokeStyle = '#1b1f29';
    x.lineWidth = 3.8;
    x.beginPath();
    x.arc(50, 62, 6, Math.PI, 0);
    x.stroke();
    x.beginPath();
    x.arc(78, 62, 6, Math.PI, 0);
    x.stroke();
    x.fillStyle = 'rgba(255,180,180,.55)';
    x.beginPath();
    x.ellipse(41, 72, 6, 3.5, 0, 0, Math.PI * 2);
    x.fill();
    x.beginPath();
    x.ellipse(87, 72, 6, 3.5, 0, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = '#1b1f29';
    x.beginPath();
    x.arc(64, 75, 14, 0, Math.PI);
    x.fill();
    x.fillStyle = '#ff7675';
    x.beginPath();
    x.ellipse(64, 83, 8, 4.5, 0, 0, Math.PI * 2);
    x.fill();
    tomatoIconUrl = c.toDataURL('image/png');
    return tomatoIconUrl;
  }

  function fmt(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
  }

  function phaseSec(p = phase) {
    const pr = PRESETS[preset] || PRESETS['25-5-15'];
    return p === 'work' ? pr.work : p === 'long' ? pr.long : pr.short;
  }

  function closeBrowserNotif() {
    if (activeNotif) {
      try { activeNotif.close(); } catch (e) {}
      activeNotif = null;
    }
  }

  function makeTomatoBanner(title) {
    const c = document.createElement('canvas');
    c.width = 360;
    c.height = 180;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 360, 180);
    g.addColorStop(0, '#2b1318');
    g.addColorStop(1, '#10261d');
    x.fillStyle = g;
    x.fillRect(0, 0, 360, 180);
    x.fillStyle = '#e06c75';
    x.fillRect(0, 0, 8, 180);
    x.font = 'bold 11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = '#8ce0b3';
    x.fillText('POMODORO · ВРЕМЯ ОТДЫХА', 26, 42);
    x.font = 'bold 20px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = '#f4f7fb';
    x.fillText(title.replace(/^🍅\s*/, '').slice(0, 28), 26, 82);
    x.font = '500 14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = '#f28b93';
    x.fillText('Flow Workplace · Фокус завершён', 26, 120);
    return c.toDataURL('image/png');
  }

  function sendTomatoNotification(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const icon = getTomatoIcon();
    const image = makeTomatoBanner(title);
    try {
      closeBrowserNotif();
      const n = new Notification(title, {
        body,
        icon,
        image,
        badge: icon,
        tag: 'flow-pomo-done',
        renotify: true,
        requireInteraction: true
      });
      activeNotif = n;
      n.onclick = () => {
        try { window.parent?.focus?.(); } catch (e) {}
        window.focus();
        n.close();
        activeNotif = null;
      };
      n.onclose = () => { if (activeNotif === n) activeNotif = null; };
    } catch (e) {}
  }

  function hideModal() {
    if (modalEl) modalEl.classList.remove('open');
    closeBrowserNotif();
    if (alarmActive) {
      alarmActive = false;
      updateTab();
    }
  }

  function showCompleteModal(doneRound, nextPh) {
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.className = 'pomo-modal-bg';
      modalEl.addEventListener('click', (e) => { if (e.target === modalEl) hideModal(); });
      document.body.appendChild(modalEl);
    }
    const restMin = Math.round(phaseSec(nextPh) / 60);
    const isLong = nextPh === 'long';
    const title = isLong ? 'Отличная серия! Все 4 помидора готовы' : 'Помидор завершён! Время отдохнуть';
    const desc = isLong
      ? `Вы провели 4 фокуса подряд. Заслуженный длинный перерыв на ${restMin} мин.`
      : `Отличная работа! Сделайте паузу на ${restMin} мин, разомнитесь и выпейте воды.`;

    alarmActive = true;
    updateTab();

    modalEl.innerHTML = `<div class="pomo-modal">
      <button type="button" class="pomo-modal-close" data-pm="close">✕</button>
      ${HAPPY_TOMATO_SVG}
      <span class="pomo-modal-badge">🍅 Круг ${doneRound} из ${totalRounds} завершён</span>
      <div class="pomo-modal-title">${title}</div>
      <div class="pomo-modal-desc">${desc}</div>
      <div class="pomo-modal-acts">
        <button type="button" class="fw-btn-rest" data-pm="rest">☕ Отдых (${restMin} мин)</button>
        <button type="button" class="fw-btn-sec" data-pm="close">Позже</button>
      </div>
    </div>`;

    modalEl.querySelectorAll('[data-pm="close"]').forEach((b) => { b.onclick = hideModal; });
    modalEl.querySelector('[data-pm="rest"]').onclick = () => { hideModal(); start(); };
    modalEl.classList.add('open');
    sendTomatoNotification('🍅 ' + title, desc);
  }

  function save() {
    try {
      localStorage.setItem(POMO_KEY, JSON.stringify({
        preset,
        phase,
        round,
        state,
        remMs,
        endAt,
        phaseElapsedMs,
        phaseStartAt,
        activeSessionId,
        savedAt: Date.now()
      }));
    } catch (e) {}
  }

  function saveAudioPrefs() {
    const c = core();
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      p.noise = c?.getNoise() || 'none';
      p.signal = c?.getSignal() || 'gong';
      p.noiseVol = c?.getNoiseVol() ?? 0.5;
      p.signalVol = c?.getSignalVol() ?? 0.8;
      localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch (e) {}
  }

  function syncAudioControls() {
    const c = core();
    if (!dom.container || !c) return;
    const n = c.getNoise() || 'none';
    const sig = c.getSignal() || 'gong';
    const nPct = Math.round((c.getNoiseVol() ?? 0.5) * 100);
    const sPct = Math.round((c.getSignalVol() ?? 0.8) * 100);
    if (dom.noiseStatus) dom.noiseStatus.textContent = NOISE_LABELS[n];
    NOISE_TYPES.forEach((t) => dom.container.querySelector('[data-pm-noise="' + t + '"]')?.classList.toggle('rest-active', t === n));
    SIGNAL_TYPES.forEach((t) => dom.container.querySelector('[data-pm-sig="' + t + '"]')?.classList.toggle('active', t === sig));
    if (dom.noiseVol) {
      dom.noiseVol.value = nPct;
      c.paintSlider?.(dom.noiseVol, nPct, 'rgba(104,184,142,.85)');
    }
    if (dom.noiseVolLbl) dom.noiseVolLbl.textContent = nPct + '%';
    if (dom.sigVol) {
      dom.sigVol.value = sPct;
      c.paintSlider?.(dom.sigVol, sPct, 'rgba(91,155,213,.85)');
    }
    if (dom.sigVolLbl) dom.sigVolLbl.textContent = sPct + '%';
  }

  function updateTab() {
    if (core()?.getActiveMode() !== 'pomodoro') return;
    const isRest = phase !== 'work';
    const titleText = state === 'running' ? `${fmt(remMs)} — ${isRest ? 'Перерыв' : 'Помидоро'}` : 'Flow Workplace';
    if (titleText !== lastTitle) {
      document.title = titleText;
      lastTitle = titleText;
    }
    const iconKey = alarmActive ? 'crit' : (state === 'running' && isRest) ? 'warn' : 'work';
    core()?.setFavicon(iconKey);
  }

  function renderFooter() {
    const f = footEl || core()?.getFooterElement?.();
    if (!f || core()?.getActiveMode() !== 'pomodoro') return;
    const cardMode = window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal';
    if (cardMode === 'mini') {
      f.innerHTML = '';
      return;
    }

    const isRest = phase !== 'work';
    if (state === 'idle') {
      const cls = isRest ? 'fw-btn-rest' : 'fw-btn-pomo';
      const txt = isRest ? 'Начать перерыв' : 'Старт Помидоро';
      f.innerHTML = `<button type="button" class="${cls} fw-t-btn" data-act="start">${txt}</button>` +
        (isRest ? '<button type="button" class="fw-btn-sec fw-t-btn-sm" data-act="skip">Пропустить</button>' : '');
      f.querySelector('[data-act="start"]').onclick = start;
      const sk = f.querySelector('[data-act="skip"]');
      if (sk) sk.onclick = () => completePhase(false);
    } else if (state === 'running') {
      f.innerHTML =
        '<button type="button" class="fw-btn-sec fw-t-btn" data-act="pause">Пауза</button>' +
        '<button type="button" class="fw-btn-sec fw-t-btn" data-act="skip">Завершить шаг</button>';
      f.querySelector('[data-act="pause"]').onclick = pause;
      f.querySelector('[data-act="skip"]').onclick = () => completePhase(false);
    } else if (state === 'paused') {
      const cls = isRest ? 'fw-btn-rest' : 'fw-btn-pomo';
      f.innerHTML = `<button type="button" class="${cls} fw-t-btn" data-act="resume">Продолжить</button>` +
        '<button type="button" class="fw-btn-sec fw-t-btn-sm" data-act="reset">Сброс</button>';
      f.querySelector('[data-act="resume"]').onclick = start;
      f.querySelector('[data-act="reset"]').onclick = resetAll;
    }
  }

  function renderUI() {
    const timeStr = fmt(remMs);
    if (dom.mTime) dom.mTime.textContent = timeStr;
    if (dom.mBtn) dom.mBtn.textContent = state === 'running' ? '⏸' : '▶';
    if (!dom.mode) return;
    const isRest = phase !== 'work';
    if (dom.round) dom.round.textContent = `🍅 ${round} / ${totalRounds}`;
    if (dom.dispWrap) {
      dom.dispWrap.classList.toggle('rest-glow', isRest);
      dom.dispWrap.classList.toggle('pomo-glow', !isRest);
    }
    if (dom.display) dom.display.textContent = timeStr;

    const label = phase === 'work' ? 'Фокус Помидоро' : phase === 'long' ? 'Длинный перерыв' : 'Короткий перерыв';
    dom.mode.textContent = state === 'paused' ? `${label} · Пауза` : label;
    dom.mode.className = 'fw-t-mode ' + (isRest ? 'rest' : 'pomo');

    if (dom.container) {
      Object.keys(PRESETS).forEach((k) => dom.container.querySelector('[data-pr="' + k + '"]')?.classList.toggle('pomo-active', k === preset));
    }
    renderFooter();
    syncAudioControls();
    updateTab();
  }

  function stopTicker() {
    if (tickId) {
      clearInterval(tickId);
      tickId = null;
    }
  }

  function startTicker() {
    if (!tickId) tickId = setInterval(tick, 500);
  }

  function getActualPhaseSec(now = Date.now()) {
    const liveMs = state === 'running' && phaseStartAt > 0 ? Math.max(0, now - phaseStartAt) : 0;
    const totalMs = Math.min(phaseSec(phase) * 1000, phaseElapsedMs + liveMs);
    return Math.max(0, Math.round(totalMs / 1000));
  }

  function completePhase(naturalEnd = true) {
    const now = Date.now();
    const actualSec = getActualPhaseSec(now);
    stopTicker();
    core()?.clearScheduledSignal();
    core()?.setWakeLock(false);
    if (phase === 'work') core()?.stopBg(0.45);
    const wasWork = phase === 'work';
    const doneRound = round;
    let nextPh = 'work';

    if (wasWork) {
      nextPh = round >= totalRounds ? 'long' : 'short';
      const wSec = naturalEnd ? phaseSec('work') : actualSec;
      if (wSec > 0) {
        activeSessionId = core()?.addSessionEntry({ mode: 'pomodoro', workSec: wSec, restSec: 0, restPending: false }) || '';
      } else {
        activeSessionId = '';
      }
      phase = nextPh;
    } else {
      const rSec = naturalEnd ? phaseSec(phase) : actualSec;
      if (activeSessionId) {
        core()?.updateSessionRest(activeSessionId, rSec, false);
        activeSessionId = '';
      }
      round = phase === 'long' ? 1 : Math.min(totalRounds, round + 1);
      phase = 'work';
    }
    state = 'idle';
    endAt = 0;
    phaseElapsedMs = 0;
    phaseStartAt = 0;
    remMs = phaseSec(phase) * 1000;
    lastSec = -1;
    renderUI();
    save();
    window.FlowShiftWalk?.refresh?.();
    core()?.scheduleSleep(2500);

    if (wasWork && naturalEnd) {
      showCompleteModal(doneRound, nextPh);
    }
  }

  function tick() {
    if (state !== 'running') return;
    const now = Date.now();
    if (phase === 'work') core()?.keepWave();
    remMs = Math.max(0, endAt - now);
    const sec = Math.max(0, Math.ceil(remMs / 1000));
    if (sec !== lastSec) {
      lastSec = sec;
      if (sec % 5 === 0) save();
      if (document.visibilityState === 'visible') renderUI();
    }
    if (remMs <= 0) {
      const ok = core()?.isDeadlineMatched(now);
      core()?.triggerVibe([260, 120, 260, 120, 380]);
      if (!ok) {
        core()?.clearScheduledSignal();
        core()?.playSignal();
      }
      completePhase(true);
    }
  }

  function start() {
    if (state === 'running') return;
    alarmActive = false;
    hideModal();
    pendingResume = false;
    core()?.setWakeLock(true);
    core()?.wakeAudio();
    core()?.clearScheduledSignal();
    core()?.clearManualSignal();
    if (remMs <= 0) {
      remMs = phaseSec(phase) * 1000;
      phaseElapsedMs = 0;
    }
    const now = Date.now();
    phaseStartAt = now;
    endAt = now + remMs;
    state = 'running';
    lastSec = -1;
    if (phase !== 'work' && activeSessionId) {
      core()?.updateSessionRest(activeSessionId, 0, true);
    }
    if (phase === 'work' && core()?.getNoise() !== 'none') {
      core()?.startBg(0.6);
    } else {
      core()?.stopBg(0.35);
    }
    core()?.playSignal(remMs / 1000, true);
    startTicker();
    renderUI();
    save();
    window.FlowShiftWalk?.refresh?.();
  }

  function pause() {
    alarmActive = false;
    pendingResume = false;
    const now = Date.now();
    if (state === 'running') {
      remMs = Math.max(0, endAt - now);
      if (phaseStartAt > 0) phaseElapsedMs += Math.max(0, now - phaseStartAt);
      phaseStartAt = 0;
    }
    state = 'paused';
    stopTicker();
    core()?.clearScheduledSignal();
    core()?.clearManualSignal();
    core()?.setWakeLock(false);
    if (phase === 'work') core()?.stopBg(0.45);
    renderUI();
    save();
  }

  function resetAll() {
    alarmActive = false;
    hideModal();
    pendingResume = false;
    stopTicker();
    core()?.clearScheduledSignal();
    core()?.clearManualSignal();
    core()?.setWakeLock(false);
    if (phase === 'work') core()?.stopBg(0.45);
    if (phase !== 'work' && activeSessionId) {
      core()?.updateSessionRest(activeSessionId, getActualPhaseSec(), false);
    }
    activeSessionId = '';
    state = 'idle';
    phase = 'work';
    round = 1;
    endAt = 0;
    phaseElapsedMs = 0;
    phaseStartAt = 0;
    remMs = phaseSec('work') * 1000;
    lastSec = -1;
    renderUI();
    save();
    window.FlowShiftWalk?.refresh?.();
    core()?.scheduleSleep(1500);
  }

  function setPreset(k) {
    if (!PRESETS[k]) return;
    preset = k;
    if (state === 'idle') {
      remMs = phaseSec(phase) * 1000;
      phaseElapsedMs = 0;
      phaseStartAt = 0;
    }
    renderUI();
    save();
  }

  function selectNoise(type) {
    core()?.setNoise(type);
    syncAudioControls();
    saveAudioPrefs();
    if (state === 'running' && phase === 'work') core()?.startBg(0.5);
    else if (type !== 'none') core()?.previewBg(() => state === 'running' && phase === 'work');
    else core()?.stopBg(0.35);
  }

  function selectSignal(type) {
    core()?.setSignal(type);
    syncAudioControls();
    saveAudioPrefs();
    core()?.playSignal();
    if (state === 'running') {
      const rem = Math.max(0, endAt - Date.now());
      if (rem > 150) core()?.playSignal(rem / 1000, true);
    }
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(POMO_KEY) || 'null');
      if (!d) return;
      if (d.preset && PRESETS[d.preset]) preset = d.preset;
      if (['work', 'short', 'long'].includes(d.phase)) phase = d.phase;
      if (typeof d.round === 'number') round = Math.max(1, Math.min(totalRounds, d.round));
      activeSessionId = typeof d.activeSessionId === 'string' ? d.activeSessionId : '';
      phaseElapsedMs = Math.max(0, Number(d.phaseElapsedMs) || 0);
      const now = Date.now();
      if (d.state === 'running') {
        endAt = Number(d.endAt) || 0;
        phaseStartAt = Number(d.phaseStartAt) || Number(d.savedAt) || now;
        const rem = endAt - now;
        if (rem > 1000) {
          remMs = rem;
          state = 'running';
          startTicker();
          core()?.setWakeLock(true);
          pendingResume = true;
        } else {
          completePhase(true);
          pendingResume = true;
        }
      } else if (d.state === 'paused') {
        remMs = Math.max(1000, Number(d.remMs) || phaseSec(phase) * 1000);
        phaseStartAt = 0;
        state = 'paused';
      } else {
        remMs = phaseSec(phase) * 1000;
        phaseElapsedMs = 0;
        phaseStartAt = 0;
      }
    } catch (e) {}
  }

  function mount(container, card, foot) {
    footEl = foot || null;
    dom.container = container;
    container.innerHTML =
      '<div class="fw-t-mini-bar">' +
        '<span class="fw-t-mini-time" data-role="m-time">25:00</span>' +
        '<button type="button" class="fw-btn-pomo fw-t-mini-btn" data-role="m-btn">▶</button>' +
      '</div>' +
      '<div class="fw-t-wrap">' +
        '<div class="fw-t-top"><div data-role="mode" class="fw-t-mode pomo">Фокус Помидоро</div><span data-role="round" class="fw-t-pomo-pill">🍅 1 / 4</span><button type="button" class="fw-t-pomo-rst" data-act="rst-top" title="Обнулить круги">↺ 1/4</button></div>' +
        '<div class="fw-t-hint"></div>' +
        '<div class="fw-t-disp-wrap pomo-glow" data-role="disp-wrap"><svg class="fw-t-svg" viewBox="0 0 278 96"><text data-role="display" x="139" y="88" text-anchor="middle">25:00</text></svg></div>' +
        '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Фон фокуса (выкл. на перерыве)</span><span data-role="noise-status" style="color:var(--rest)">Без шума</span></div>' +
        '<div class="fw-t-chips"><button type="button" data-pm-noise="none" class="fw-t-chip rest-active">Без шума</button><button type="button" data-pm-noise="brown" class="fw-t-chip">Водопад</button><button type="button" data-pm-noise="rain" class="fw-t-chip">Дождь</button><button type="button" data-pm-noise="drone" class="fw-t-chip">Эмбиент</button></div></div>' +
        '<div class="fw-t-vol"><span>Громкость фона</span><input type="range" data-role="noise-vol" class="rest-slider" min="0" max="100" value="50"><span class="fw-t-vval" data-role="noise-vol-lbl">50%</span></div>' +
        '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Звук сигнала</span><button type="button" class="fw-t-mini" data-act="test-sig">Проверить</button></div>' +
        '<div class="fw-t-chips"><button type="button" data-pm-sig="gong" class="fw-t-chip active">Гонг</button><button type="button" data-pm-sig="bowl" class="fw-t-chip">Чаша</button><button type="button" data-pm-sig="chime" class="fw-t-chip">Перезвон</button><button type="button" data-pm-sig="pulse" class="fw-t-chip">Пульс</button></div></div>' +
        '<div class="fw-t-vol"><span>Громкость сигнала</span><input type="range" data-role="sig-vol" min="0" max="100" value="80"><span class="fw-t-vval" data-role="sig-vol-lbl">80%</span></div>' +
        '<div class="fw-t-sets">' +
          '<div class="fw-t-srow"><span>Интервалы:</span><div class="fw-t-sgrp"><button type="button" data-pr="15-3-10">15 / 3 / 10</button><button type="button" data-pr="25-5-15" class="pomo-active">25 / 5 / 15</button><button type="button" data-pr="50-10-20">50 / 10 / 20</button></div></div>' +
        '</div>' +
        '<div class="fw-t-log" data-role="log"></div>' +
      '</div>';

    dom.mTime = container.querySelector('[data-role="m-time"]');
    dom.mBtn = container.querySelector('[data-role="m-btn"]');
    dom.mode = container.querySelector('[data-role="mode"]');
    dom.round = container.querySelector('[data-role="round"]');
    dom.dispWrap = container.querySelector('[data-role="disp-wrap"]');
    dom.display = container.querySelector('[data-role="display"]');
    dom.noiseStatus = container.querySelector('[data-role="noise-status"]');
    dom.noiseVol = container.querySelector('[data-role="noise-vol"]');
    dom.noiseVolLabel = container.querySelector('[data-role="noise-vol-lbl"]');
    dom.sigVol = container.querySelector('[data-role="sig-vol"]');
    dom.sigVolLabel = container.querySelector('[data-role="sig-vol-lbl"]');
    dom.log = container.querySelector('[data-role="log"]');

    dom.mBtn.onclick = (e) => {
      e.stopPropagation();
      if (state === 'running') pause();
      else start();
    };
    container.querySelector('[data-act="rst-top"]').onclick = resetAll;
    container.querySelector('[data-act="test-sig"]').onclick = () => core()?.playSignal();
    container.querySelectorAll('[data-pm-noise]').forEach((b) => { b.onclick = () => selectNoise(b.dataset.pmNoise); });
    container.querySelectorAll('[data-pm-sig]').forEach((b) => { b.onclick = () => selectSignal(b.dataset.pmSig); });
    container.querySelectorAll('[data-pr]').forEach((b) => { b.onclick = () => setPreset(b.dataset.pr); });

    dom.noiseVol.oninput = (e) => {
      const pct = parseInt(e.target.value, 10) || 0;
      core()?.setNoiseVol(pct / 100);
      syncAudioControls();
      saveAudioPrefs();
    };
    dom.sigVol.oninput = (e) => {
      const pct = parseInt(e.target.value, 10) || 0;
      core()?.setSignalVol(pct / 100);
      syncAudioControls();
      saveAudioPrefs();
      if (state === 'running') {
        const rem = Math.max(0, endAt - Date.now());
        if (rem > 150) core()?.playSignal(rem / 1000, true);
      }
    };

    core()?.attachLogContainer(dom.log);
    load();
    renderUI();
  }

  window.FlowTimerCore?.registerMode({
    id: 'pomodoro',
    label: '🍅 Помидоро',
    defaultActive: false,
    mount,
    onResize: renderFooter,
    canDeactivate() {
      if (state === 'running') {
        return {
          title: phase === 'work' ? '🍅 Фокус Помидоро ещё идёт' : '☕ Перерыв Помидоро ещё идёт',
          desc: 'Таймер сейчас запущен. При переходе на вкладку «Поток» он будет поставлен на паузу.',
          okLabel: 'Пауза и перейти'
        };
      }
      return null;
    },
    onActivate() {
      syncAudioControls();
      updateTab();
      renderFooter();
    },
    onDeactivate() {
      hideModal();
      if (state === 'running') pause();
    },
    onVisibility(vis) {
      if (vis) {
        if (state === 'running') {
          lastSec = -1;
          core()?.setWakeLock(true);
          core()?.wakeAudio();
          tick();
        }
        updateTab();
      } else if (state === 'running') {
        save();
      }
    },
    onPageHide() {
      if (state === 'running') save();
    },
    onUnlockAudio() {
      if (!pendingResume) return;
      pendingResume = false;
      core()?.wakeAudio();
      if (state === 'running') {
        remMs = Math.max(0, endAt - Date.now());
        if (phase === 'work' && core()?.getNoise() !== 'none') core()?.startBg(0.6);
        if (remMs > 150) core()?.playSignal(remMs / 1000, true);
      } else if (state === 'idle') {
        core()?.playSignal();
        core()?.triggerVibe([260, 120, 260, 120, 380]);
      }
    }
  });
})();
