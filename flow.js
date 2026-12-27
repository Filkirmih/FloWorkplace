/**
 * Режим «Поток (85%)» со стоп-краном (flow.js)
 * Стили вынесены в style.css. Кнопки управления закреплены в нижнем футере карточки.
 */
(() => {
  'use strict';

  const PREFS_KEY = 'flow_timer_prefs_v1';
  const SESSION_KEY = 'flow_timer_session_v1';
  const STOPKRAN_OPTIONS = [0, 1800, 2700, 3600, 5400];
  const RATIO_OPTIONS = [4, 5, 6];
  const NOISE_LABELS = { none: 'Без шума', brown: 'Водопад', rain: 'Дождь', drone: 'Эмбиент' };
  const NOISE_TYPES = ['none', 'brown', 'rain', 'drone'];
  const SIGNAL_TYPES = ['gong', 'bowl', 'chime', 'pulse'];

  let state = 'idle';
  let ratio = 5;
  let stopKranSec = 2700;
  let lastStopKranMilestone = 0;
  let elapsedMs = 0;
  let targetRestMs = 0;
  let workStartAt = 0;
  let restStartAt = 0;
  let restEndAt = 0;
  let lastRenderedSec = -1;
  let isWideDigits = false;
  let activeSessionId = '';

  let hitCount = 0;
  let nextTriggerSec = 0;
  let lastBaseSec = 0;
  let lastAnchorState = '';
  let lastTitle = '';
  let tickInterval = null;
  let restConfirmArmed = false;
  let restConfirmTimer = null;
  let pendingResume = false;

  let dom = {};
  let cardEl = null;
  let footEl = null;
  let toastEl = null;

  const core = () => window.FlowTimerCore;

  function ensureToastElement() {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'anc-toast lvl-1';
      document.body.appendChild(toastEl);
    }
    return toastEl;
  }

  function hideToast() {
    if (toastEl) toastEl.classList.remove('show');
  }

  function fmtStep(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m === 0 ? s + ' сек.' : (s ? `${m} мин. ${s} сек.` : `${m} мин.`);
  }

  function calcNextStep(baseSec, hitNum) {
    return Math.max(60, Math.round(baseSec / Math.pow(2, hitNum)));
  }

  function syncProgressionFromElapsed(baseSec, elSec) {
    if (baseSec <= 0 || elSec < baseSec) return { hits: 0, nextSec: baseSec };
    let hits = 1;
    let cursor = baseSec;
    while (true) {
      const step = calcNextStep(baseSec, hits);
      if (cursor + step <= elSec) {
        cursor += step;
        hits++;
      } else {
        return { hits, nextSec: cursor + step };
      }
    }
  }

  function showAnchorToast(hits, nextStepSec) {
    const el = ensureToastElement();
    const lvl = hits === 1 ? 1 : hits === 2 ? 2 : 3;
    const titles = {
      1: 'Стоп-кран: время сделать перерыв',
      2: 'Второе напоминание — пора отдохнуть',
      3: 'Пора завершить подход и выдохнуть'
    };
    const bodyTxt = 'Следующий сигнал через ' + fmtStep(nextStepSec) + ', если продолжите работу.';
    el.className = 'anc-toast lvl-' + lvl + ' show';
    el.innerHTML =
      '<div class="anc-top"><span class="anc-badge">⚓ Сигнал #' + hits + '</span><button type="button" class="anc-close" data-anc="close">✕</button></div>' +
      '<div class="anc-title">' + titles[lvl] + '</div><div class="anc-desc">Вы в потоке. ' + bodyTxt + '</div>' +
      '<div class="anc-bar"><button type="button" class="anc-btn prim" data-anc="rest">☕ Начать отдых</button><button type="button" class="anc-btn sec" data-anc="skip">Ещё поработаю</button></div>';

    el.querySelector('[data-anc="close"]').onclick = hideToast;
    el.querySelector('[data-anc="skip"]').onclick = hideToast;
    el.querySelector('[data-anc="rest"]').onclick = () => {
      hideToast();
      finishToRest();
    };
    core()?.sendNotif(hits, '⚓ ' + titles[lvl], bodyTxt);
  }

  function updateTabAndProgression() {
    if (core()?.getActiveMode() !== 'flow') return;
    const elSec = Math.floor(elapsedMs / 1000);
    if (state !== lastAnchorState) {
      if (state === 'idle' || state === 'rest') {
        hitCount = 0;
        nextTriggerSec = 0;
        hideToast();
      } else if (state === 'work') {
        lastBaseSec = stopKranSec;
        const synced = syncProgressionFromElapsed(stopKranSec, elSec);
        hitCount = synced.hits;
        nextTriggerSec = synced.nextSec;
        if (hitCount > 0) {
          lastStopKranMilestone = hitCount;
          setOvertimeUI(hitCount, elSec);
        }
      }
      lastAnchorState = state;
    }

    if (stopKranSec !== lastBaseSec) {
      lastBaseSec = stopKranSec;
      if (stopKranSec <= 0) {
        hitCount = 0;
        nextTriggerSec = 0;
        hideToast();
        lastStopKranMilestone = 0;
        setOvertimeUI(0, 0);
      } else if (state === 'work' || state === 'paused') {
        const synced = syncProgressionFromElapsed(stopKranSec, elSec);
        hitCount = synced.hits;
        nextTriggerSec = synced.nextSec;
        lastStopKranMilestone = hitCount;
        setOvertimeUI(hitCount, hitCount > 0 ? elSec : 0);
        if (hitCount === 0) hideToast();
      }
    }

    if (state === 'work' && stopKranSec > 0 && nextTriggerSec > 0 && elSec >= nextTriggerSec) {
      hitCount++;
      const step = calcNextStep(stopKranSec, hitCount);
      nextTriggerSec = elSec + step;
      lastStopKranMilestone = hitCount;
      setOvertimeUI(hitCount, elSec);
      core()?.playSignal();
      core()?.triggerVibe(hitCount === 1 ? [180, 100, 180] : [220, 100, 220, 100, 220]);
      saveSessionState();
      showAnchorToast(hitCount, step);
    }

    const fmt = core()?.formatTime || ((ms) => '00:00');
    const titleText = state === 'rest'
      ? `${fmt(targetRestMs)} — Отдых`
      : state === 'work' ? `${fmt(elapsedMs)} — Поток` : 'Flow Workplace';
    if (titleText !== lastTitle) {
      document.title = titleText;
      lastTitle = titleText;
    }
    core()?.setFavicon(state === 'rest' ? 'rest' : hitCount >= 3 ? 'crit' : hitCount === 2 ? 'warn' : 'work');
  }

  function setDisplayText(t) {
    if (dom.mTime) dom.mTime.textContent = t;
    if (!dom.display || !dom.displaySvg) return;
    dom.display.textContent = t;
    const w = t.length > 5;
    if (w !== isWideDigits) {
      isWideDigits = w;
      dom.displaySvg.setAttribute('viewBox', w ? '0 0 335 96' : '0 0 278 96');
      dom.display.setAttribute('x', w ? '167.5' : '139');
    }
  }

  function renderSliderTrack(el, pct, c) {
    if (el) {
      el.style.setProperty('--track-bg', `linear-gradient(to right,${c} 0%,${c} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
    }
  }

  function resetRestConfirm() {
    clearTimeout(restConfirmTimer);
    restConfirmTimer = null;
    restConfirmArmed = false;
  }

  function startTicker() {
    if (!tickInterval) tickInterval = setInterval(tick, 500);
  }

  function stopTicker() {
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
  }

  function setOvertimeUI(m = 0, p = 0) {
    if (cardEl) cardEl.classList.remove('overtime-1', 'overtime-2', 'overtime-3');
    if (!dom.hint || !dom.mode) return;
    dom.hint.classList.remove('visible', 'warn-1', 'warn-2', 'warn-3');
    if (m > 0) {
      const l = Math.min(3, m);
      if (cardEl) cardEl.classList.add('overtime-' + l);
      dom.hint.classList.add('visible', 'warn-' + l);
      if (p > 0) dom.hint.textContent = 'Пора сделать выдох — прошло ' + Math.floor(p / 60) + ' мин';
      dom.mode.textContent = 'Пора сделать выдох';
      dom.mode.className = 'fw-t-mode warn-' + l;
    } else if (state === 'work') {
      dom.mode.textContent = 'В потоке (темп 85%)';
      dom.mode.className = 'fw-t-mode work';
    }
  }

  function renderFooter() {
    const f = footEl || core()?.getFooterElement?.();
    if (!f || core()?.getActiveMode() !== 'flow') return;
    const cardMode = window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal';
    if (cardMode === 'mini') {
      f.innerHTML = '';
      return;
    }

    if (state === 'idle') {
      f.innerHTML = '<button type="button" class="fw-btn-prim fw-t-btn" data-act="start">Начать поток</button>';
      f.querySelector('[data-act="start"]').onclick = startWork;
    } else if (state === 'work') {
      f.innerHTML =
        '<button type="button" class="fw-btn-sec fw-t-btn" data-act="pause">Пауза</button>' +
        '<button type="button" class="fw-btn-rest fw-t-btn" data-act="rest">Выдох и отдых</button>';
      f.querySelector('[data-act="pause"]').onclick = pauseWork;
      f.querySelector('[data-act="rest"]').onclick = finishToRest;
    } else if (state === 'paused') {
      f.innerHTML =
        '<button type="button" class="fw-btn-prim fw-t-btn" data-act="resume">Продолжить</button>' +
        '<button type="button" class="fw-btn-rest fw-t-btn" data-act="rest">К отдыху</button>' +
        '<button type="button" class="fw-btn-sec fw-t-btn-sm" data-act="rst">Сброс</button>';
      f.querySelector('[data-act="resume"]').onclick = resumeWork;
      f.querySelector('[data-act="rest"]').onclick = finishToRest;
      f.querySelector('[data-act="rst"]').onclick = () => stopAll(false);
    } else if (state === 'rest') {
      f.innerHTML = restConfirmArmed
        ? '<button type="button" class="fw-btn-warn fw-t-btn" data-act="end-rest">Точно завершить?</button>'
        : '<button type="button" class="fw-btn-prim fw-t-btn" data-act="end-rest">Завершить отдых</button>';
      f.querySelector('[data-act="end-rest"]').onclick = endRest;
    }
  }

  function renderControls() {
    if (dom.mBtn) {
      dom.mBtn.textContent = state === 'work' ? '⏸' : '▶';
      dom.mBtn.className = (state === 'rest' ? 'fw-btn-rest' : 'fw-btn-prim') + ' fw-t-mini-btn';
    }
    if (dom.dispWrap && dom.mode) {
      dom.dispWrap.classList.toggle('rest-glow', state === 'rest');
      if (state === 'idle') {
        setOvertimeUI(0);
        dom.mode.textContent = 'Готов к потоку';
        dom.mode.className = 'fw-t-mode';
      } else if (state === 'work') {
        if (!lastStopKranMilestone) {
          dom.mode.textContent = 'В потоке (темп 85%)';
          dom.mode.className = 'fw-t-mode work';
        }
      } else if (state === 'paused') {
        dom.mode.textContent = 'Пауза';
        dom.mode.className = 'fw-t-mode';
      } else if (state === 'rest') {
        setOvertimeUI(0);
        dom.mode.textContent = 'Восстановление';
        dom.mode.className = 'fw-t-mode rest';
      }
    }
    renderFooter();
  }

  function tick() {
    const now = Date.now();
    const vis = document.visibilityState === 'visible';
    const fmt = core()?.formatTime || ((ms) => '00:00');
    if (state === 'work') {
      core()?.keepWave();
      elapsedMs = Math.max(0, now - workStartAt);
      const sec = Math.floor(elapsedMs / 1000);
      if (sec !== lastRenderedSec) {
        lastRenderedSec = sec;
        if (sec % 5 === 0) saveSessionState();
        if (vis) setDisplayText(fmt(elapsedMs));
      }
    } else if (state === 'rest') {
      targetRestMs = Math.max(0, restEndAt - now);
      const sec = Math.max(0, Math.ceil(targetRestMs / 1000));
      if (sec !== lastRenderedSec) {
        lastRenderedSec = sec;
        if (sec % 5 === 0) saveSessionState();
        if (vis) setDisplayText(fmt(targetRestMs));
      }
      if (targetRestMs <= 0) {
        const ok = core()?.isDeadlineMatched(now);
        core()?.triggerVibe([260, 120, 260, 120, 380]);
        if (!ok) {
          core()?.clearScheduledSignal();
          core()?.playSignal();
        }
        stopAll(true);
      }
    }
    updateTabAndProgression();
  }

  function startWork() {
    if (state === 'work') return;
    pendingResume = false;
    resetRestConfirm();
    core()?.setWakeLock(true);
    core()?.wakeAudio();
    core()?.clearScheduledSignal();
    core()?.clearManualSignal();
    elapsedMs = 0;
    workStartAt = Date.now();
    restStartAt = 0;
    activeSessionId = '';
    lastRenderedSec = 0;
    lastStopKranMilestone = 0;
    state = 'work';
    startTicker();
    core()?.startBg(0.6);
    setDisplayText('00:00');
    renderControls();
    saveSessionState();
    updateTabAndProgression();
    window.FlowShiftWalk?.refresh?.();
  }

  function pauseWork() {
    pendingResume = false;
    if (state === 'work') elapsedMs = Math.max(0, Date.now() - workStartAt);
    state = 'paused';
    stopTicker();
    core()?.clearScheduledSignal();
    core()?.clearManualSignal();
    core()?.setWakeLock(false);
    core()?.stopBg(0.45);
    renderControls();
    saveSessionState();
    updateTabAndProgression();
  }

  function resumeWork() {
    pendingResume = false;
    core()?.setWakeLock(true);
    core()?.wakeAudio();
    workStartAt = Date.now() - elapsedMs;
    state = 'work';
    startTicker();
    core()?.startBg(0.6);
    renderControls();
    saveSessionState();
    updateTabAndProgression();
  }

  function finishToRest() {
    pendingResume = false;
    resetRestConfirm();
    hideToast();
    core()?.setWakeLock(true);
    core()?.wakeAudio();
    core()?.stopBg(0.45);
    const now = Date.now();
    if (state === 'work') elapsedMs = Math.max(0, now - workStartAt);
    const fmt = core()?.formatTime || ((ms) => '00:00');
    const ws = Math.max(0, Math.floor(elapsedMs / 1000));
    targetRestMs = Math.max(10000, Math.round(elapsedMs / ratio));
    restStartAt = now;
    restEndAt = now + targetRestMs;
    const rs = Math.max(0, Math.floor(targetRestMs / 1000));
    const rt = fmt(targetRestMs);
    activeSessionId = core()?.addSessionEntry({ mode: 'flow', workSec: ws, restSec: rs, restPending: true }) || '';
    state = 'rest';
    lastRenderedSec = Math.ceil(targetRestMs / 1000);
    core()?.playSignal(targetRestMs / 1000, true);
    startTicker();
    setDisplayText(rt);
    renderControls();
    saveSessionState();
    updateTabAndProgression();
    window.FlowShiftWalk?.refresh?.();
  }

  function endRest() {
    if (!restConfirmArmed) {
      restConfirmArmed = true;
      renderControls();
      clearTimeout(restConfirmTimer);
      restConfirmTimer = setTimeout(() => {
        restConfirmArmed = false;
        if (state === 'rest') renderControls();
      }, 3000);
      return;
    }
    resetRestConfirm();
    core()?.clearScheduledSignal();
    core()?.triggerVibe([140, 80, 140]);
    stopAll(true);
    core()?.playSignal();
  }

  function stopAll(keep = false) {
    if (state === 'rest' && activeSessionId) {
      const now = Date.now();
      const plannedSec = Math.max(0, Math.round((restEndAt - restStartAt) / 1000));
      const actualSec = restStartAt > 0 ? Math.max(0, Math.round((now - restStartAt) / 1000)) : plannedSec;
      const finalRestSec = plannedSec > 0 ? Math.min(plannedSec, actualSec) : actualSec;
      core()?.updateSessionRest(activeSessionId, finalRestSec, false);
    }
    activeSessionId = '';
    restStartAt = 0;
    pendingResume = false;
    resetRestConfirm();
    stopTicker();
    core()?.clearManualSignal();
    if (!keep) core()?.clearScheduledSignal();
    hideToast();
    state = 'idle';
    elapsedMs = 0;
    targetRestMs = 0;
    workStartAt = 0;
    restEndAt = 0;
    lastStopKranMilestone = 0;
    core()?.setWakeLock(false);
    core()?.stopBg(0.45);
    setDisplayText('00:00');
    renderControls();
    saveSessionState();
    updateTabAndProgression();
    window.FlowShiftWalk?.refresh?.();
    core()?.scheduleSleep(keep ? 4500 : 1500);
  }

  function selectNoise(type, silent = false) {
    core()?.setNoise(type);
    if (dom.noiseStatus) dom.noiseStatus.textContent = NOISE_LABELS[type];
    if (dom.container) {
      NOISE_TYPES.forEach((t) => dom.container.querySelector('[data-noise="' + t + '"]')?.classList.toggle('rest-active', t === type));
    }
    if (silent) return;
    savePrefs();
    if (state === 'work') core()?.startBg(0.5);
    else if (type !== 'none') core()?.previewBg(() => state === 'work');
    else core()?.stopBg(0.35);
  }

  function selectSignal(type, silent = false) {
    core()?.setSignal(type);
    if (dom.container) {
      SIGNAL_TYPES.forEach((t) => dom.container.querySelector('[data-sig="' + t + '"]')?.classList.toggle('active', t === type));
    }
    if (!silent) {
      savePrefs();
      core()?.playSignal();
      reschedulePendingSignal();
    }
  }

  function updateNoiseVolume(v) {
    const pct = parseInt(v, 10) || 0;
    core()?.setNoiseVol(pct / 100);
    if (dom.noiseVolLabel) dom.noiseVolLabel.textContent = pct + '%';
    renderSliderTrack(dom.noiseVol, pct, 'rgba(104,184,142,.85)');
    savePrefs();
  }

  function updateSignalVolume(v) {
    const pct = parseInt(v, 10) || 0;
    core()?.setSignalVol(pct / 100);
    if (dom.signalVolLabel) dom.signalVolLabel.textContent = pct + '%';
    renderSliderTrack(dom.signalVol, pct, 'rgba(91,155,213,.85)');
    savePrefs();
    reschedulePendingSignal();
  }

  function reschedulePendingSignal() {
    if (state === 'rest') {
      const rem = Math.max(0, restEndAt - Date.now());
      if (rem > 150) core()?.playSignal(rem / 1000, true);
    } else if (state === 'work') {
      core()?.clearScheduledSignal();
    }
  }

  function setRatio(r, silent = false) {
    ratio = r;
    if (dom.container) {
      RATIO_OPTIONS.forEach((v) => dom.container.querySelector('[data-ratio="' + v + '"]')?.classList.toggle('active', r === v));
    }
    if (!silent) savePrefs();
  }

  function setStopKran(sec, silent = false) {
    stopKranSec = sec;
    if (dom.container) {
      STOPKRAN_OPTIONS.forEach((v) => dom.container.querySelector('[data-sk="' + v + '"]')?.classList.toggle('warn-active', v === sec));
    }
    if (!silent) {
      savePrefs();
      if (sec > 0) core()?.playSignal();
    }
    if (state === 'work') {
      core()?.clearScheduledSignal();
      saveSessionState();
    }
    updateTabAndProgression();
  }

  function savePrefs() {
    const c = core();
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        noise: c?.getNoise() || 'none',
        signal: c?.getSignal() || 'gong',
        noiseVol: c?.getNoiseVol() ?? 0.5,
        signalVol: c?.getSignalVol() ?? 0.8,
        ratio,
        stopKranSec
      }));
    } catch (e) {}
  }

  function saveSessionState() {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({
        state,
        elapsedMs,
        targetRestMs,
        workStartAt,
        restStartAt,
        restEndAt,
        activeSessionId,
        savedAt: Date.now(),
        lastStopKranMilestone
      }));
    } catch (e) {}
  }

  function loadPrefsAndSession() {
    const c = core();
    const fmt = c?.formatTime || ((ms) => '00:00');
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
      if (p) {
        if (typeof p.noiseVol === 'number') {
          const v = Math.max(0, Math.min(1, p.noiseVol));
          c?.setNoiseVol(v);
          const pct = Math.round(v * 100);
          if (dom.noiseVol) dom.noiseVol.value = pct;
          if (dom.noiseVolLabel) dom.noiseVolLabel.textContent = pct + '%';
        }
        if (typeof p.signalVol === 'number') {
          const v = Math.max(0, Math.min(1, p.signalVol));
          c?.setSignalVol(v);
          const pct = Math.round(v * 100);
          if (dom.signalVol) dom.signalVol.value = pct;
          if (dom.signalVolLabel) dom.signalVolLabel.textContent = pct + '%';
        }
        if (p.noise && NOISE_LABELS[p.noise]) selectNoise(p.noise, true);
        if (p.signal && SIGNAL_TYPES.includes(p.signal)) selectSignal(p.signal, true);
        if (RATIO_OPTIONS.includes(p.ratio)) setRatio(p.ratio, true);
        if (typeof p.stopKranSec === 'number' && STOPKRAN_OPTIONS.includes(p.stopKranSec)) setStopKran(p.stopKranSec, true);
      }
    } catch (e) {}

    renderSliderTrack(dom.noiseVol, Math.round((c?.getNoiseVol() ?? 0.5) * 100), 'rgba(104,184,142,.85)');
    renderSliderTrack(dom.signalVol, Math.round((c?.getSignalVol() ?? 0.8) * 100), 'rgba(91,155,213,.85)');

    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (!d || typeof d !== 'object') return;
      const now = Date.now();
      if (d.state === 'work') {
        workStartAt = Number(d.workStartAt) || now - (Number(d.elapsedMs) || 0) - Math.max(0, now - (Number(d.savedAt) || now));
        elapsedMs = Math.max(0, now - workStartAt);
        state = 'work';
        lastRenderedSec = -1;
        setDisplayText(fmt(elapsedMs));
        renderControls();
        startTicker();
        c?.setWakeLock(true);
        pendingResume = true;
        saveSessionState();
      } else if (d.state === 'paused') {
        elapsedMs = Number(d.elapsedMs) || 0;
        state = 'paused';
        lastStopKranMilestone = Number(d.lastStopKranMilestone) || 0;
        setDisplayText(fmt(elapsedMs));
        renderControls();
      } else if (d.state === 'rest') {
        restEndAt = Number(d.restEndAt) || ((Number(d.savedAt) || now) + (Number(d.targetRestMs) || 0));
        restStartAt = Number(d.restStartAt) || (restEndAt - (Number(d.targetRestMs) || 0));
        activeSessionId = typeof d.activeSessionId === 'string' ? d.activeSessionId : '';
        const rem = restEndAt - now;
        if (rem > 1000) {
          targetRestMs = rem;
          state = 'rest';
          lastRenderedSec = -1;
          setDisplayText(fmt(targetRestMs));
          renderControls();
          startTicker();
          c?.setWakeLock(true);
          pendingResume = true;
          saveSessionState();
        } else {
          if (activeSessionId) {
            const plannedSec = Math.max(0, Math.round((restEndAt - restStartAt) / 1000));
            c?.updateSessionRest(activeSessionId, plannedSec, false);
          }
          activeSessionId = '';
          restStartAt = 0;
          state = 'idle';
          elapsedMs = 0;
          targetRestMs = 0;
          workStartAt = 0;
          restEndAt = 0;
          lastStopKranMilestone = 0;
          setDisplayText('00:00');
          renderControls();
          saveSessionState();
          pendingResume = true;
        }
      }
    } catch (e) {}
    updateTabAndProgression();
  }

  function mount(container, card, foot) {
    cardEl = card;
    footEl = foot || null;
    dom.container = container;
    container.innerHTML =
      '<div class="fw-t-mini-bar">' +
        '<span class="fw-t-mini-time" data-role="m-time">00:00</span>' +
        '<button type="button" class="fw-btn-prim fw-t-mini-btn" data-role="m-btn">▶</button>' +
      '</div>' +
      '<div class="fw-t-wrap">' +
        '<div class="fw-t-top"><div data-role="mode" class="fw-t-mode">Готов к потоку</div></div>' +
        '<div data-role="hint" class="fw-t-hint">Пора сделать выдох — отметка пройдена</div>' +
        '<div class="fw-t-disp-wrap" data-role="disp-wrap"><svg class="fw-t-svg" data-role="disp-svg" viewBox="0 0 278 96"><text data-role="display" x="139" y="88" text-anchor="middle">00:00</text></svg></div>' +
        '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Фон потока (выкл. на отдыхе)</span><span data-role="noise-status" style="color:var(--rest)">Без шума</span></div>' +
        '<div class="fw-t-chips"><button type="button" data-noise="none" class="fw-t-chip rest-active">Без шума</button><button type="button" data-noise="brown" class="fw-t-chip">Водопад</button><button type="button" data-noise="rain" class="fw-t-chip">Дождь</button><button type="button" data-noise="drone" class="fw-t-chip">Эмбиент</button></div></div>' +
        '<div class="fw-t-vol"><span>Громкость фона</span><input type="range" data-role="noise-vol" class="rest-slider" min="0" max="100" value="50"><span class="fw-t-vval" data-role="noise-vol-lbl">50%</span></div>' +
        '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Звук сигнала</span><button type="button" class="fw-t-mini" data-act="test-sig">Проверить</button></div>' +
        '<div class="fw-t-chips"><button type="button" data-sig="gong" class="fw-t-chip active">Гонг</button><button type="button" data-sig="bowl" class="fw-t-chip">Чаша</button><button type="button" data-sig="chime" class="fw-t-chip">Перезвон</button><button type="button" data-sig="pulse" class="fw-t-chip">Пульс</button></div></div>' +
        '<div class="fw-t-vol"><span>Громкость сигнала</span><input type="range" data-role="sig-vol" min="0" max="100" value="80"><span class="fw-t-vval" data-role="sig-vol-lbl">80%</span></div>' +
        '<div class="fw-t-sets"><div class="fw-t-srow"><span>Доля отдыха:</span><div class="fw-t-sgrp"><button type="button" data-ratio="6">1/6 (17%)</button><button type="button" data-ratio="5" class="active">1/5 (20%)</button><button type="button" data-ratio="4">1/4 (25%)</button></div></div>' +
        '<div class="fw-t-srow"><span>Стоп-кран:</span><div class="fw-t-sgrp"><button type="button" data-sk="0">Выкл</button><button type="button" data-sk="1800">30м</button><button type="button" data-sk="2700" class="warn-active">45м</button><button type="button" data-sk="3600">60м</button><button type="button" data-sk="5400">90м</button></div></div></div>' +
        '<div class="fw-t-log" data-role="log"></div>' +
      '</div>';

    dom.mTime = container.querySelector('[data-role="m-time"]');
    dom.mBtn = container.querySelector('[data-role="m-btn"]');
    dom.mode = container.querySelector('[data-role="mode"]');
    dom.hint = container.querySelector('[data-role="hint"]');
    dom.dispWrap = container.querySelector('[data-role="disp-wrap"]');
    dom.displaySvg = container.querySelector('[data-role="disp-svg"]');
    dom.display = container.querySelector('[data-role="display"]');
    dom.noiseStatus = container.querySelector('[data-role="noise-status"]');
    dom.noiseVol = container.querySelector('[data-role="noise-vol"]');
    dom.noiseVolLabel = container.querySelector('[data-role="noise-vol-lbl"]');
    dom.signalVol = container.querySelector('[data-role="sig-vol"]');
    dom.signalVolLabel = container.querySelector('[data-role="sig-vol-lbl"]');
    dom.log = container.querySelector('[data-role="log"]');

    dom.mBtn.onclick = (e) => {
      e.stopPropagation();
      if (state === 'work') pauseWork();
      else if (state === 'paused') resumeWork();
      else if (state === 'rest') endRest();
      else startWork();
    };
    container.querySelector('[data-act="test-sig"]').onclick = () => core()?.playSignal();
    container.querySelectorAll('[data-noise]').forEach((b) => { b.onclick = () => selectNoise(b.dataset.noise); });
    container.querySelectorAll('[data-sig]').forEach((b) => { b.onclick = () => selectSignal(b.dataset.sig); });
    container.querySelectorAll('[data-ratio]').forEach((b) => { b.onclick = () => setRatio(Number(b.dataset.ratio)); });
    container.querySelectorAll('[data-sk]').forEach((b) => { b.onclick = () => setStopKran(Number(b.dataset.sk)); });
    dom.noiseVol.oninput = (e) => updateNoiseVolume(e.target.value);
    dom.signalVol.oninput = (e) => updateSignalVolume(e.target.value);

    core()?.attachLogContainer(dom.log);
    loadPrefsAndSession();
    renderControls();
  }

  window.FlowTimerCore?.registerMode({
    id: 'flow',
    label: '🌊 Поток (85%)',
    defaultActive: true,
    mount,
    onResize: renderFooter,
    canDeactivate() {
      if (state === 'work') {
        return {
          title: '🌊 Поток ещё идёт',
          desc: 'Таймер потока сейчас активен. При переходе на Помидоро он будет поставлен на паузу.',
          okLabel: 'Пауза и перейти'
        };
      }
      if (state === 'rest') {
        return {
          title: '☕ Идёт время отдыха',
          desc: 'Отдых ещё не закончился. При переходе на Помидоро текущий отдых будет завершён.',
          okLabel: 'Завершить и перейти'
        };
      }
      return null;
    },
    onActivate() {
      updateTabAndProgression();
      renderFooter();
    },
    onDeactivate() {
      hideToast();
      if (state === 'work') pauseWork();
      else if (state === 'rest') stopAll(false);
    },
    onVisibility(vis) {
      if (vis) {
        if (state === 'work' || state === 'rest') {
          lastRenderedSec = -1;
          core()?.setWakeLock(true);
          core()?.wakeAudio();
          core()?.keepWave();
          tick();
        }
        updateTabAndProgression();
      } else if (state === 'work' || state === 'rest') {
        saveSessionState();
      }
    },
    onPageHide() {
      if (state === 'work' || state === 'rest') saveSessionState();
    },
    onUnlockAudio() {
      if (!pendingResume) return;
      pendingResume = false;
      core()?.wakeAudio();
      if (state === 'work') {
        elapsedMs = Math.max(0, Date.now() - workStartAt);
        core()?.startBg(0.6);
      } else if (state === 'rest') {
        targetRestMs = Math.max(0, restEndAt - Date.now());
        if (targetRestMs > 150) core()?.playSignal(targetRestMs / 1000, true);
      } else if (state === 'idle') {
        core()?.playSignal();
        core()?.triggerVibe([260, 120, 260, 120, 380]);
      }
    }
  });
})();
