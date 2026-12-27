(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_water_v1';

  const DEFAULT_STATE = {
    dateKey: getTodayKey(),
    consumedMl: 0,
    coffeeCups: 0,
    logs: [], // { id, ml, time, type: 'water' | 'coffee' }
    mode: 'auto', // 'auto' | 'manual'
    weightKg: 75,
    activity: 'office', // 'office' | 'moderate' | 'active'
    manualGoalMl: 2250,
    presets: [200, 250, 500],
    remindMin: 60,
    onlyWorkHours: true,
    nextRemindAt: 0
  };

  let state = loadState();
  let paneEl = null;
  let settingsOpen = false;
  let tickTimer = null;

  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      const base = structuredClone(DEFAULT_STATE);
      if (!raw || typeof raw !== 'object') return base;

      const merged = {
        ...base,
        mode: raw.mode === 'manual' ? 'manual' : 'auto',
        weightKg: Math.max(35, Math.min(200, Number(raw.weightKg) || 75)),
        activity: ['office', 'moderate', 'active'].includes(raw.activity) ? raw.activity : 'office',
        manualGoalMl: Math.max(800, Math.min(6000, Number(raw.manualGoalMl) || 2250)),
        presets: Array.isArray(raw.presets) && raw.presets.length === 3
          ? raw.presets.map(v => Math.max(50, Math.min(1500, Number(v) || 250)))
          : [200, 250, 500],
        remindMin: [0, 30, 45, 60, 90].includes(Number(raw.remindMin)) ? Number(raw.remindMin) : 60,
        onlyWorkHours: raw.onlyWorkHours !== false,
        nextRemindAt: Number(raw.nextRemindAt) || 0
      };

      if (raw.dateKey === getTodayKey()) {
        merged.dateKey = raw.dateKey;
        merged.consumedMl = Math.max(0, Number(raw.consumedMl) || 0);
        merged.coffeeCups = Math.max(0, Number(raw.coffeeCups) || 0);
        merged.logs = Array.isArray(raw.logs) ? raw.logs.slice(0, 40) : [];
      }
      return merged;
    } catch (e) {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureToday() {
    const today = getTodayKey();
    if (state.dateKey !== today) {
      state.dateKey = today;
      state.consumedMl = 0;
      state.coffeeCups = 0;
      state.logs = [];
      saveState();
    }
  }

  function getDailyGoalMl() {
    if (state.mode === 'manual') {
      return state.manualGoalMl;
    }
    const actBonus = state.activity === 'active' ? 700 : state.activity === 'moderate' ? 350 : 0;
    const coffeeBonus = state.coffeeCups * 150;
    const raw = state.weightKg * 30 + actBonus + coffeeBonus;
    return Math.round(raw / 50) * 50;
  }

  function scheduleNextReminder(resetFromNow = true) {
    if (state.remindMin <= 0) {
      state.nextRemindAt = 0;
      saveState();
      return;
    }
    if (resetFromNow || !state.nextRemindAt || state.nextRemindAt <= Date.now()) {
      state.nextRemindAt = Date.now() + state.remindMin * 60 * 1000;
      saveState();
    }
  }

  function isInsideShiftHours() {
    if (!state.onlyWorkHours) return true;
    const sw = window.FlowShiftWalk?.getState?.();
    if (!sw || !sw.start || !sw.end) return true;
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = sw.start.split(':').map(Number);
    const [eh, em] = sw.end.split(':').map(Number);
    const startMin = (sh || 0) * 60 + (sm || 0);
    let endMin = (eh || 0) * 60 + (em || 0);
    if (endMin <= startMin) endMin += 1440;
    const adjCur = curMin < startMin - 180 && endMin > 1440 ? curMin + 1440 : curMin;
    return adjCur >= startMin && adjCur <= endMin;
  }

  function injectStyles() {
    if (document.getElementById('fw-health-water-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-water-styles';
    st.textContent = [
      '.hw-hero{display:flex;align-items:center;gap:12px;background:rgba(10,14,22,.46);border:1px solid var(--brd);border-radius:15px;padding:10px 12px}',
      '.hw-glass{width:54px;height:78px;border-radius:8px 8px 14px 14px;border:2px solid rgba(56,189,248,.55);background:rgba(15,23,42,.65);position:relative;overflow:hidden;flex-shrink:0;box-shadow:inset 0 0 12px rgba(0,0,0,.45)}',
      '.hw-glass.done{border-color:rgba(104,184,142,.75);box-shadow:0 0 16px rgba(104,184,142,.22),inset 0 0 10px rgba(0,0,0,.35)}',
      '.hw-fill{position:absolute;left:0;right:0;bottom:0;height:0%;background:linear-gradient(180deg,rgba(56,189,248,.78),rgba(2,132,199,.92));transition:height .55s cubic-bezier(.22,1,.36,1)}',
      '.hw-glass.done .hw-fill{background:linear-gradient(180deg,rgba(104,184,142,.82),rgba(16,185,129,.92))}',
      '.hw-wave{position:absolute;top:-6px;left:0;width:200%;height:10px;background:radial-gradient(circle at 10px 6px,rgba(255,255,255,.35) 5px,transparent 6px);background-size:20px 10px;animation:hwWaveSlide 2.6s linear infinite}',
      '@keyframes hwWaveSlide{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}',
      '.hw-pct-badge{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:#f8fafc;text-shadow:0 1px 4px rgba(0,0,0,.75);font-variant-numeric:tabular-nums}',
      '.hw-stats{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;text-align:left}',
      '.hw-main-num{font-size:17px;font-weight:700;color:var(--text);font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:5px}',
      '.hw-goal-num{font-size:12px;font-weight:500;color:var(--muted)}',
      '.hw-sub-line{font-size:11px;color:var(--muted);line-height:1.35}',
      '.hw-sub-line strong{color:#7dd3fc;font-weight:600}',
      '.hw-sub-line.done strong{color:#8ce0b3}',
      '.hw-presets{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}',
      '.hw-pbtn{height:36px;border-radius:11px;background:rgba(56,189,248,.16);border:1px solid rgba(56,189,248,.45);color:#e0f2fe;font-size:12px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:4px}',
      '.hw-pbtn:hover{background:rgba(56,189,248,.26);border-color:rgba(56,189,248,.75)}',
      '.hw-sec-row{display:flex;gap:6px;align-items:center}',
      '.hw-coffee-btn{flex:1;height:30px;border-radius:9px;background:rgba(224,159,90,.16);border:1px solid rgba(224,159,90,.42);color:#fde68a;font-size:11px;font-weight:500;display:flex;align-items:center;justify-content:center;gap:5px}',
      '.hw-undo-btn{height:30px;padding:0 10px;border-radius:9px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted);font-size:11.5px}',
      '.hw-undo-btn:disabled{opacity:.35;cursor:default}',
      '.hw-cfg-toggle{height:30px;padding:0 10px;border-radius:9px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--text);font-size:11.5px}',
      '.hw-cfg-box{background:rgba(10,14,22,.55);border:1px solid rgba(56,189,248,.32);border-radius:13px;padding:9px 10px;display:flex;flex-direction:column;gap:8px;font-size:11px;color:var(--muted)}',
      '.hw-seg{display:flex;gap:4px}',
      '.hw-seg button{flex:1;height:26px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10.5px}',
      '.hw-seg button.active{background:rgba(56,189,248,.24);border-color:rgba(56,189,248,.6);color:var(--text);font-weight:600}',
      '.hw-inp-sm{width:64px;height:26px;background:rgba(0,0,0,.4);border:1px solid var(--brd);border-radius:7px;padding:0 6px;color:var(--text);font-size:11.5px;text-align:center;outline:none}',
      '.hw-logs{display:flex;flex-direction:column;gap:3px;max-height:92px;overflow-y:auto;padding-top:4px;border-top:1px solid rgba(255,255,255,.06)}',
      '.hw-litem{display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--muted);padding:2px 4px;border-radius:6px}',
      '.hw-litem:hover{background:rgba(255,255,255,.04)}'
    ].join('');
    document.head.appendChild(st);
  }
  function addDrink(ml, type = 'water') {
    ensureToday();
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    if (type === 'coffee') {
      state.coffeeCups += 1;
    } else {
      state.consumedMl += ml;
      scheduleNextReminder(true);
    }

    state.logs.unshift({
      id: 'w_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      ml,
      time: timeStr,
      type
    });
    if (state.logs.length > 40) state.logs.length = 40;

    saveState();
    window.FlowHealthCore?.setTabAlert('water', false);
    render();
  }

  function undoLastDrink() {
    ensureToday();
    if (!state.logs.length) return;
    const last = state.logs.shift();
    if (last.type === 'coffee') {
      state.coffeeCups = Math.max(0, state.coffeeCups - 1);
    } else {
      state.consumedMl = Math.max(0, state.consumedMl - (last.ml || 0));
    }
    saveState();
    render();
  }

  function syncNavSub() {
    ensureToday();
    const goal = getDailyGoalMl();
    const pct = Math.min(999, Math.round((state.consumedMl / Math.max(1, goal)) * 100));
    window.FlowHealthCore?.setTabSub('water', `${state.consumedMl}/${goal} (${pct}%)`);
  }

  function checkWaterReminder() {
    ensureToday();
    syncNavSub();
    if (state.remindMin <= 0 || !state.nextRemindAt) return;
    if (Date.now() < state.nextRemindAt) return;

    scheduleNextReminder(true);
    if (!isInsideShiftHours()) return;

    const goal = getDailyGoalMl();
    if (state.consumedMl >= goal) return;

    const left = Math.max(0, goal - state.consumedMl);
    window.FlowHealthCore?.notify({
      tabId: 'water',
      title: '💧 Пора выпить стакан воды',
      body: `Выпито ${state.consumedMl} из ${goal} мл. Осталось ${left} мл до дневной нормы.`,
      accent: '#38bdf8',
      bg: '#0c2233',
      tagLabel: 'ВОДНЫЙ БАЛАНС'
    });
  }

  function render() {
    syncNavSub();
    if (!paneEl) return;

    const goal = getDailyGoalMl();
    const rawPct = Math.round((state.consumedMl / Math.max(1, goal)) * 100);
    const fillPct = Math.min(100, rawPct);
    const isDone = state.consumedMl >= goal;
    const leftMl = Math.max(0, goal - state.consumedMl);

    const remMinLeft = state.remindMin > 0 && state.nextRemindAt > Date.now()
      ? Math.max(1, Math.ceil((state.nextRemindAt - Date.now()) / 60000))
      : 0;

    const subText = isDone
      ? `<strong>Дневная норма выполнена!</strong> Отличный водный баланс`
      : `Осталось: <strong>${leftMl} мл</strong>${remMinLeft ? ` · сигнал через ${remMinLeft} мин` : ''}`;

    const presetIcons = ['☕', '🥛', '🍶'];
    const presetsHtml = state.presets.map((ml, idx) =>
      `<button type="button" class="hw-pbtn" data-add-ml="${ml}">${presetIcons[idx] || '💧'} +${ml} мл</button>`
    ).join('');

    const cfgHtml = settingsOpen ? `
      <div class="hw-cfg-box">
        <div class="fw-h-row">
          <span>Расчёт нормы:</span>
          <div class="hw-seg" style="width:170px">
            <button type="button" data-wmode="auto" class="${state.mode === 'auto' ? 'active' : ''}">Авто (по весу)</button>
            <button type="button" data-wmode="manual" class="${state.mode === 'manual' ? 'active' : ''}">Вручную</button>
          </div>
        </div>
        ${state.mode === 'auto' ? `
          <div class="fw-h-row">
            <span>Ваш вес (кг):</span>
            <input type="number" class="hw-inp-sm" id="hw-weight" min="35" max="200" value="${state.weightKg}">
          </div>
          <div class="fw-h-row">
            <span>Активность:</span>
            <div class="hw-seg" style="width:185px">
              <button type="button" data-wact="office" class="${state.activity === 'office' ? 'active' : ''}">Офис</button>
              <button type="button" data-wact="moderate" class="${state.activity === 'moderate' ? 'active' : ''}">Средняя</button>
              <button type="button" data-wact="active" class="${state.activity === 'active' ? 'active' : ''}">Спорт</button>
            </div>
          </div>
        ` : `
          <div class="fw-h-row">
            <span>Цель на день (мл):</span>
            <input type="number" class="hw-inp-sm" id="hw-manual-goal" min="800" max="6000" step="50" value="${state.manualGoalMl}">
          </div>
        `}
        <div class="fw-h-row">
          <span>Объём кнопок (мл):</span>
          <div style="display:flex;gap:4px">
            <input type="number" class="hw-inp-sm" style="width:52px" data-pidx="0" min="50" max="1500" step="25" value="${state.presets[0]}">
            <input type="number" class="hw-inp-sm" style="width:52px" data-pidx="1" min="50" max="1500" step="25" value="${state.presets[1]}">
            <input type="number" class="hw-inp-sm" style="width:52px" data-pidx="2" min="50" max="1500" step="25" value="${state.presets[2]}">
          </div>
        </div>
        <div class="fw-h-row">
          <span>Напоминать:</span>
          <div class="hw-seg" style="width:195px">
            ${[0, 30, 45, 60, 90].map(m =>
              `<button type="button" data-wrem="${m}" class="${state.remindMin === m ? 'active' : ''}">${m === 0 ? 'Выкл' : m + 'м'}</button>`
            ).join('')}
          </div>
        </div>
        <div class="fw-h-row">
          <span>Только в часы смены:</span>
          <button type="button" class="fw-h-pill-btn ${state.onlyWorkHours ? 'on' : ''}" id="hw-work-only">
            ${state.onlyWorkHours ? '✓ По графику смены' : 'Круглосуточно'}
          </button>
        </div>
      </div>
    ` : '';

    const logsHtml = state.logs.length
      ? `<div class="hw-logs">${state.logs.slice(0, 12).map(it =>
          `<div class="hw-litem">
            <span>${it.type === 'coffee' ? '☕ Кофе / чай (+150 мл к норме)' : `💧 Вода: +${it.ml} мл`}</span>
            <span>${it.time}</span>
          </div>`
        ).join('')}</div>`
      : '';

    paneEl.innerHTML = `
      <div class="hw-hero">
        <div class="hw-glass ${isDone ? 'done' : ''}">
          <div class="hw-fill" style="height:${fillPct}%"><div class="hw-wave"></div></div>
          <div class="hw-pct-badge">${rawPct}%</div>
        </div>
        <div class="hw-stats">
          <div class="hw-main-num">${state.consumedMl} <span class="hw-goal-num">/ ${goal} мл</span></div>
          <div class="hw-sub-line ${isDone ? 'done' : ''}">${subText}</div>
          ${state.coffeeCups > 0 ? `<div class="fw-h-muted">Кофе сегодня: ${state.coffeeCups} чаш. (+${state.coffeeCups * 150} мл к цели)</div>` : ''}
        </div>
      </div>

      <div class="hw-presets">${presetsHtml}</div>

      <div class="hw-sec-row">
        <button type="button" class="hw-coffee-btn" id="hw-add-coffee">☕ Выпил кофе (+150 мл к цели)</button>
        <button type="button" class="hw-undo-btn" id="hw-undo" title="Отменить последнюю запись" ${state.logs.length ? '' : 'disabled'}>↶</button>
        <button type="button" class="hw-cfg-toggle" id="hw-toggle-cfg" title="Настройки воды">⚙</button>
      </div>

      ${cfgHtml}
      ${logsHtml}
    `;

    paneEl.querySelectorAll('[data-add-ml]').forEach(btn => {
      btn.onclick = () => addDrink(Number(btn.dataset.addMl), 'water');
    });
    paneEl.querySelector('#hw-add-coffee').onclick = () => addDrink(150, 'coffee');
    paneEl.querySelector('#hw-undo').onclick = undoLastDrink;
    paneEl.querySelector('#hw-toggle-cfg').onclick = () => {
      settingsOpen = !settingsOpen;
      render();
    };

    if (settingsOpen) {
      paneEl.querySelectorAll('[data-wmode]').forEach(b => {
        b.onclick = () => { state.mode = b.dataset.wmode; saveState(); render(); };
      });
      paneEl.querySelectorAll('[data-wact]').forEach(b => {
        b.onclick = () => { state.activity = b.dataset.wact; saveState(); render(); };
      });
      const wInp = paneEl.querySelector('#hw-weight');
      if (wInp) wInp.onchange = e => {
        state.weightKg = Math.max(35, Math.min(200, Number(e.target.value) || 75));
        saveState(); render();
      };
      const mInp = paneEl.querySelector('#hw-manual-goal');
      if (mInp) mInp.onchange = e => {
        state.manualGoalMl = Math.max(800, Math.min(6000, Number(e.target.value) || 2250));
        saveState(); render();
      };
      paneEl.querySelectorAll('[data-pidx]').forEach(inp => {
        inp.onchange = e => {
          const idx = Number(inp.dataset.pidx);
          state.presets[idx] = Math.max(50, Math.min(1500, Number(e.target.value) || 250));
          saveState(); render();
        };
      });
      paneEl.querySelectorAll('[data-wrem]').forEach(b => {
        b.onclick = () => {
          state.remindMin = Number(b.dataset.wrem);
          scheduleNextReminder(true);
          saveState(); render();
        };
      });
      const woBtn = paneEl.querySelector('#hw-work-only');
      if (woBtn) woBtn.onclick = () => {
        state.onlyWorkHours = !state.onlyWorkHours;
        saveState(); render();
      };
    }
  }

  function mount(container) {
    injectStyles();
    paneEl = container;
    scheduleNextReminder(false);
    render();
    if (!tickTimer) {
      tickTimer = setInterval(checkWaterReminder, 30000);
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'water',
    icon: '💧',
    label: 'Вода',
    defaultSub: '0%',
    mount,
    onActivate: render
  });

  window.FlowHealthWater = {
    addDrink,
    getState: () => structuredClone(state)
  };
})();
