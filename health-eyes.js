/**
 * Вкладка «Гимнастика для глаз и правило 20-20-20» (health-eyes.js)
 * Стили вынесены в style.css. Кнопки управления закреплены в нижнем футере карточки.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v1';

  const STEPS_GYM = [
    { id: 'lr',     dur: 10, title: 'Влево — вправо',        desc: 'Двигайте взглядом за точкой по горизонтали, голова неподвижна.' },
    { id: 'ud',     dur: 10, title: 'Вверх — вниз',          desc: 'Плавно поднимайте и опускайте взгляд без напряжения.' },
    { id: 'circle', dur: 10, title: 'Круговые движения',     desc: 'Описывайте глазами плавный круг за зелёной точкой.' },
    { id: 'fig8',   dur: 10, title: 'Восьмёрка',             desc: 'Следите за точкой по траектории знака бесконечности.' },
    { id: 'blink',  dur: 5,  title: 'Быстрое моргание',      desc: 'Легко и часто поморгайте, чтобы увлажнить роговицу.' }
  ];

  const STEP_202020 = [
    { id: 'far', dur: 20, title: 'Взгляд вдаль (6 метров)', desc: 'Переведите взгляд в окно или на самый дальний предмет в комнате.' }
  ];

  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const today = getTodayTag();
    const fallback = {
      date: today,
      mode: 'gym',
      remindMin: 40,
      doneCount: 0,
      lastDoneAt: Date.now(),
      lastRemindAt: 0
    };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return fallback;
      const mode = raw.mode === '202020' ? '202020' : 'gym';
      const remindMin = [20, 30, 40, 60].includes(Number(raw.remindMin)) ? Number(raw.remindMin) : 40;
      if (raw.date !== today) return { ...fallback, mode, remindMin };
      return {
        date: today,
        mode,
        remindMin,
        doneCount: Math.max(0, Number(raw.doneCount) || 0),
        lastDoneAt: Number(raw.lastDoneAt) || Date.now(),
        lastRemindAt: Number(raw.lastRemindAt) || 0
      };
    } catch (e) {
      return fallback;
    }
  }

  let state = loadState();
  let paneEl = null;
  let running = false;
  let stepIdx = 0;
  let stepRemSec = 0;
  let rafId = 0;
  let lastTickMs = 0;
  let animPhase = 0;
  let currentCardMode = 'normal';

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureFreshDay() {
    const today = getTodayTag();
    if (state.date !== today) {
      state.date = today;
      state.doneCount = 0;
      state.lastDoneAt = Date.now();
      state.lastRemindAt = 0;
      saveState();
    }
  }

  function getSteps() {
    return state.mode === '202020' ? STEP_202020 : STEPS_GYM;
  }

  function updateTabBadge() {
    ensureFreshDay();
    window.FlowHealthCore?.setTabSub('eyes', `${state.doneCount} раз за день`);
  }

  function stopGym(reset = true) {
    running = false;
    cancelAnimationFrame(rafId);
    if (reset) {
      stepIdx = 0;
      stepRemSec = getSteps()[0].dur;
    }
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function finishSession() {
    running = false;
    cancelAnimationFrame(rafId);
    ensureFreshDay();
    state.doneCount++;
    state.lastDoneAt = Date.now();
    saveState();
    window.FlowHealthCore?.setTabAlert('eyes', false);
    window.FlowHealthCore?.playSoftCue?.();
    updateTabBadge();
    stepIdx = 0;
    stepRemSec = getSteps()[0].dur;
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function startGym() {
    if (running) {
      stopGym(false);
      return;
    }
    const steps = getSteps();
    if (stepIdx >= steps.length || stepRemSec <= 0) {
      stepIdx = 0;
      stepRemSec = steps[0].dur;
    }
    running = true;
    lastTickMs = performance.now();
    render();
    window.FlowHealthCore?.refreshFooter?.();
    rafId = requestAnimationFrame(loop);
  }

  function loop(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - lastTickMs) / 1000);
    lastTickMs = now;
    animPhase += dt * 2.4;
    stepRemSec -= dt;

    const steps = getSteps();
    if (stepRemSec <= 0) {
      stepIdx++;
      if (stepIdx >= steps.length) {
        finishSession();
        return;
      }
      stepRemSec = steps[stepIdx].dur;
      window.FlowHealthCore?.playSoftCue?.();
      render();
    } else {
      updateDotAndTimer();
    }

    rafId = requestAnimationFrame(loop);
  }

  function updateDotAndTimer() {
    if (!paneEl) return;
    const dot = paneEl.querySelector('#he-dot');
    const tEl = paneEl.querySelector('#he-timer');
    if (tEl) tEl.textContent = `${Math.max(1, Math.ceil(stepRemSec))} сек`;

    if (!dot) return;
    const cur = getSteps()[stepIdx] || getSteps()[0];
    let x = 50;
    let y = 50;
    let scale = 1;

    if (cur.id === 'lr') {
      x = 50 + Math.sin(animPhase) * 38;
    } else if (cur.id === 'ud') {
      y = 50 + Math.sin(animPhase) * 34;
    } else if (cur.id === 'circle') {
      x = 50 + Math.cos(animPhase) * 34;
      y = 50 + Math.sin(animPhase) * 32;
    } else if (cur.id === 'fig8') {
      x = 50 + Math.sin(animPhase) * 38;
      y = 50 + Math.sin(animPhase * 2) * 26;
    } else if (cur.id === 'blink') {
      scale = 0.75 + Math.abs(Math.sin(animPhase * 3.5)) * 0.65;
    } else if (cur.id === 'far') {
      scale = 0.7 + Math.sin(animPhase * 0.8) * 0.25;
    }

    dot.style.left = `${x}%`;
    dot.style.top = `${y}%`;
    dot.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(2)})`;
  }

  function renderFooter(footEl) {
    if (!footEl) return;
    const btnLabel = running
      ? '⏸ Пауза'
      : (state.mode === '202020' ? '▶ Старт 20 сек' : '▶ Начать гимнастику');

    footEl.innerHTML = `
      <button type="button" class="fw-btn-rest he-act-btn" id="he-start-btn">${btnLabel}</button>
      <button type="button" class="fw-btn-sec he-rst-btn" id="he-rst-btn" title="Сбросить подход">↺</button>
    `;

    footEl.querySelector('#he-start-btn').onclick = startGym;
    footEl.querySelector('#he-rst-btn').onclick = () => stopGym(true);
  }

  function render() {
    if (!paneEl) return;
    ensureFreshDay();
    const steps = getSteps();
    const cur = steps[stepIdx] || steps[0];
    const rem = running ? Math.max(1, Math.ceil(stepRemSec)) : cur.dur;
    const isFull = currentCardMode === 'full';

    paneEl.innerHTML = `
      <div class="he-modes">
        <button type="button" class="he-mbtn ${state.mode === 'gym' ? 'active' : ''}" data-he-mode="gym">👁 Гимнастика (45с)</button>
        <button type="button" class="he-mbtn ${state.mode === '202020' ? 'active' : ''}" data-he-mode="202020">🪟 Правило 20-20-20</button>
      </div>

      <div class="he-stage">
        <div class="he-grid-lines"></div>
        <div class="he-dot" id="he-dot" style="left:50%;top:50%"></div>
        <div class="he-step-title">${running ? `${stepIdx + 1}/${steps.length} · ${cur.title}` : cur.title}</div>
        <div class="he-step-timer" id="he-timer">${rem} сек</div>
      </div>

      ${isFull ? `<div class="he-desc">${cur.desc}</div>` : ''}

      <div class="he-foot-row">
        <span>Разминок: <strong>${state.doneCount}</strong></span>
        <div class="he-seg">
          ${[20, 30, 40, 60].map((m) => `<button type="button" class="${state.remindMin === m ? 'active' : ''}" data-he-rem="${m}">${m}м</button>`).join('')}
        </div>
      </div>
    `;

    paneEl.querySelectorAll('[data-he-mode]').forEach((b) => {
      b.onclick = () => {
        if (running) stopGym(true);
        state.mode = b.dataset.heMode === '202020' ? '202020' : 'gym';
        stepIdx = 0;
        stepRemSec = getSteps()[0].dur;
        saveState();
        render();
        window.FlowHealthCore?.refreshFooter?.();
      };
    });

    paneEl.querySelectorAll('[data-he-rem]').forEach((b) => {
      b.onclick = () => {
        state.remindMin = Number(b.dataset.heRem) || 40;
        saveState();
        render();
      };
    });
  }

  function checkEyesReminder() {
    if (window.FlowShiftWalk?.isWorkingNow && !window.FlowShiftWalk.isWorkingNow()) return;
    if (!window.FlowHealthCore?.isTabEnabled?.('eyes')) return;
    if (running) return;
    ensureFreshDay();
    const now = Date.now();
    const minSinceDone = (now - state.lastDoneAt) / 60000;
    const minSinceRem = (now - state.lastRemindAt) / 60000;
    if (minSinceDone >= state.remindMin && minSinceRem >= state.remindMin) {
      state.lastRemindAt = now;
      saveState();
      window.FlowHealthCore?.notify({
        tabId: 'eyes',
        title: '👁 Дайте глазам отдохнуть от экрана',
        body: 'Посмотрите вдаль на 20 секунд или сделайте короткую разминку для глаз.',
        accent: '#68b88e',
        bg: '#10291e',
        tagLabel: 'ЗАБОТА О ЗРЕНИИ'
      });
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'eyes',
    icon: '👁',
    label: 'Глаза',
    defaultSub: '0 раз за день',
    mount(pane) {
      paneEl = pane;
      currentCardMode = window.FlowHealthCore?.getMode?.() || 'normal';
      stepRemSec = getSteps()[0].dur;
      updateTabBadge();
      render();
      setInterval(checkEyesReminder, 30000);
    },
    renderFooter,
    onModeChange(mode) {
      currentCardMode = mode;
      render();
    },
    onActivate() {
      updateTabBadge();
      render();
    }
  });
})();
