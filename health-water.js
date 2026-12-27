/**
 * Вкладка «Водный баланс» (health-water.js)
 * Стили вынесены в style.css. Кнопки приёма воды закреплены в нижнем футере карточки.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_water_v1';

  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const today = getTodayTag();
    const fallback = {
      date: today,
      goalMl: 2000,
      intervalMin: 60,
      drunkMl: 0,
      coffeeCount: 0,
      lastDrinkAt: Date.now(),
      lastRemindAt: 0,
      logs: []
    };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return fallback;
      const goalMl = Math.min(4500, Math.max(1000, Number(raw.goalMl) || 2000));
      const intervalMin = Math.min(180, Math.max(20, Number(raw.intervalMin) || 60));
      if (raw.date !== today) {
        return { ...fallback, goalMl, intervalMin };
      }
      return {
        date: today,
        goalMl,
        intervalMin,
        drunkMl: Math.max(0, Number(raw.drunkMl) || 0),
        coffeeCount: Math.max(0, Number(raw.coffeeCount) || 0),
        lastDrinkAt: Number(raw.lastDrinkAt) || Date.now(),
        lastRemindAt: Number(raw.lastRemindAt) || 0,
        logs: Array.isArray(raw.logs) ? raw.logs.slice(0, 40) : []
      };
    } catch (e) {
      return fallback;
    }
  }

  let state = loadState();
  let paneEl = null;
  let cfgExpanded = false;
  let currentMode = 'normal';

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureFreshDay() {
    const today = getTodayTag();
    if (state.date !== today) {
      state.date = today;
      state.drunkMl = 0;
      state.coffeeCount = 0;
      state.lastDrinkAt = Date.now();
      state.lastRemindAt = 0;
      state.logs = [];
      saveState();
    }
  }

  function updateTabBadge() {
    const pct = Math.min(999, Math.round((state.drunkMl / Math.max(1, state.goalMl)) * 100));
    window.FlowHealthCore?.setTabSub('water', `${state.drunkMl} мл · ${pct}%`);
  }

  function addDrink(ml, isCoffee = false) {
    ensureFreshDay();
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (isCoffee) {
      state.coffeeCount++;
      state.goalMl = Math.min(4500, state.goalMl + 150);
      state.logs.unshift({ time: timeStr, label: '☕ Кофе / чай (+150 мл к норме)', ml: 0, coffee: true });
    } else {
      state.drunkMl = Math.max(0, state.drunkMl + ml);
      state.lastDrinkAt = Date.now();
      state.logs.unshift({ time: timeStr, label: `💧 Чистая вода (+${ml} мл)`, ml, coffee: false });
    }
    if (state.logs.length > 40) state.logs.length = 40;
    saveState();
    window.FlowHealthCore?.setTabAlert('water', false);
    updateTabBadge();
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function undoLastDrink() {
    ensureFreshDay();
    const last = state.logs.shift();
    if (!last) return;
    if (last.coffee) {
      state.coffeeCount = Math.max(0, state.coffeeCount - 1);
      state.goalMl = Math.max(1000, state.goalMl - 150);
    } else {
      state.drunkMl = Math.max(0, state.drunkMl - (Number(last.ml) || 0));
    }
    saveState();
    updateTabBadge();
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function paintTrack(el, pct, color) {
    if (!el) return;
    el.style.setProperty('--track-bg', `linear-gradient(to right,${color} 0%,${color} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
  }

  function renderFooter(footEl) {
    if (!footEl) return;
    const hasUndo = state.logs.length > 0;
    footEl.innerHTML = `
      <button type="button" class="fw-btn-prim hw-foot-btn" data-wml="150">+150</button>
      <button type="button" class="fw-btn-prim hw-foot-btn" data-wml="250">+250 мл</button>
      <button type="button" class="fw-btn-prim hw-foot-btn" data-wml="350">+350</button>
      <button type="button" class="fw-btn-warn hw-foot-btn" id="hw-coffee-btn" title="Кофеин обезвоживает (+150 мл к цели)">☕ Кофе</button>
      <button type="button" class="fw-btn-sec hw-foot-undo" id="hw-undo-btn" ${hasUndo ? '' : 'disabled'} title="Отменить последнюю запись">↶</button>
    `;

    footEl.querySelectorAll('[data-wml]').forEach((btn) => {
      btn.onclick = () => addDrink(Number(btn.dataset.wml), false);
    });
    footEl.querySelector('#hw-coffee-btn').onclick = () => addDrink(0, true);
    footEl.querySelector('#hw-undo-btn').onclick = undoLastDrink;
  }

  function render() {
    if (!paneEl) return;
    ensureFreshDay();
    const pct = Math.min(100, Math.round((state.drunkMl / Math.max(1, state.goalMl)) * 100));
    const remMl = Math.max(0, state.goalMl - state.drunkMl);
    const minSince = Math.max(0, Math.floor((Date.now() - state.lastDrinkAt) / 60000));
    const showLogs = currentMode === 'full';

    const logsHtml = state.logs.length
      ? state.logs.map((l) => `<div class="hw-litem ${l.coffee ? 'coffee' : ''}"><span>${l.label}</span><span>${l.time}</span></div>`).join('')
      : '<div class="hw-litem" style="justify-content:center;opacity:.65">Сегодня записей пока нет</div>';

    paneEl.innerHTML = `
      <div class="hw-hero">
        <div class="hw-glass">
          <div class="hw-fill" style="height:${pct}%"><div class="hw-wave"></div></div>
        </div>
        <div class="hw-stats">
          <div class="hw-big">${state.drunkMl} <span>/ ${state.goalMl} мл (${pct}%)</span></div>
          <div class="hw-pbar"><div class="hw-pfill" style="width:${pct}%"></div></div>
          <div class="hw-muted">${remMl > 0 ? `Осталось: ${remMl} мл` : 'Дневная норма выполнена!'} · пили ${minSince} мин назад</div>
        </div>
      </div>

      <div class="hw-cfg-row">
        <span>Напоминание: каждые <strong>${state.intervalMin} мин</strong></span>
        <button type="button" class="hw-cfg-toggle" id="hw-cfg-btn">${cfgExpanded ? '▲ Скрыть' : '⚙ Норма'}</button>
      </div>

      ${cfgExpanded ? `
        <div class="hw-cfg-panel">
          <div class="hw-srow">
            <span>Цель в день</span>
            <input type="range" id="hw-goal-rng" min="1000" max="4000" step="100" value="${state.goalMl}">
            <strong id="hw-goal-lbl">${state.goalMl} мл</strong>
          </div>
          <div class="hw-srow">
            <span>Интервал</span>
            <input type="range" id="hw-int-rng" class="rest-slider" min="20" max="150" step="5" value="${state.intervalMin}">
            <strong id="hw-int-lbl">${state.intervalMin} мин</strong>
          </div>
        </div>
      ` : ''}

      ${showLogs ? `<div class="hw-logs">${logsHtml}</div>` : ''}
    `;

    paneEl.querySelector('#hw-cfg-btn').onclick = () => {
      cfgExpanded = !cfgExpanded;
      render();
    };

    if (cfgExpanded) {
      const gRng = paneEl.querySelector('#hw-goal-rng');
      const gLbl = paneEl.querySelector('#hw-goal-lbl');
      const iRng = paneEl.querySelector('#hw-int-rng');
      const iLbl = paneEl.querySelector('#hw-int-lbl');

      paintTrack(gRng, ((state.goalMl - 1000) / 3000) * 100, 'rgba(56,189,248,.85)');
      paintTrack(iRng, ((state.intervalMin - 20) / 130) * 100, 'rgba(104,184,142,.85)');

      gRng.oninput = (e) => {
        state.goalMl = Number(e.target.value) || 2000;
        gLbl.textContent = `${state.goalMl} мл`;
        paintTrack(gRng, ((state.goalMl - 1000) / 3000) * 100, 'rgba(56,189,248,.85)');
        saveState();
        updateTabBadge();
      };
      gRng.onchange = render;

      iRng.oninput = (e) => {
        state.intervalMin = Number(e.target.value) || 60;
        iLbl.textContent = `${state.intervalMin} мин`;
        paintTrack(iRng, ((state.intervalMin - 20) / 130) * 100, 'rgba(104,184,142,.85)');
        saveState();
      };
      iRng.onchange = render;
    }
  }

  function checkWaterReminder() {
    if (window.FlowShiftWalk?.isWorkingNow && !window.FlowShiftWalk.isWorkingNow()) return;
    if (!window.FlowHealthCore?.isTabEnabled?.('water')) return;
    ensureFreshDay();
    if (state.drunkMl >= state.goalMl) return;
    const now = Date.now();
    const elapsedMin = (now - state.lastDrinkAt) / 60000;
    const sinceLastRemindMin = (now - state.lastRemindAt) / 60000;
    if (elapsedMin >= state.intervalMin && sinceLastRemindMin >= state.intervalMin) {
      state.lastRemindAt = now;
      saveState();
      window.FlowHealthCore?.notify({
        tabId: 'water',
        title: '💧 Пора выпить стакан воды',
        body: `Выпито ${state.drunkMl} из ${state.goalMl} мл. Сделайте пару глотков чистой воды.`,
        accent: '#38bdf8',
        bg: '#0f2236',
        tagLabel: 'ВОДНЫЙ БАЛАНС'
      });
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'water',
    icon: '💧',
    label: 'Вода',
    defaultSub: '0 мл · 0%',
    mount(pane) {
      paneEl = pane;
      currentMode = window.FlowHealthCore?.getMode?.() || 'normal';
      updateTabBadge();
      render();
      setInterval(() => {
        checkWaterReminder();
        if (paneEl && paneEl.classList.contains('open')) render();
      }, 30000);
    },
    renderFooter,
    onModeChange(mode) {
      currentMode = mode;
      render();
    },
    onActivate() {
      updateTabBadge();
      render();
    }
  });
})();
