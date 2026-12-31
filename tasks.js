/**
 * Универсальный модуль задач Flow Workplace (tasks.js) — Фрагмент 1/3
 * Концентрическое колесо (6 цветовых клиньев x 4 кольца: Без / Старт / Конец / Старт+Конец)
 * -> Умная дата/время (включая интервал Старт+Конец) -> Матрица + Канбан + Фокус 1-3-5.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_tasks_hub_v1';

  const COLORS = [
    { id: 'blue',   label: 'Поток',    hex: '#5b9bd5', rgb: '91, 155, 213',  bg: 'rgba(91, 155, 213, .18)',  brd: 'rgba(91, 155, 213, .55)' },
    { id: 'mint',   label: 'Мята',     hex: '#68b88e', rgb: '104, 184, 142', bg: 'rgba(104, 184, 142, .18)', brd: 'rgba(104, 184, 142, .55)' },
    { id: 'amber',  label: 'Янтарь',   hex: '#e5c05b', rgb: '229, 192, 91',  bg: 'rgba(229, 192, 91, .18)',  brd: 'rgba(229, 192, 91, .55)' },
    { id: 'orange', label: 'Терракот', hex: '#e09f5a', rgb: '224, 159, 90',  bg: 'rgba(224, 159, 90, .18)',  brd: 'rgba(224, 159, 90, .55)' },
    { id: 'coral',  label: 'Коралл',   hex: '#e06c75', rgb: '224, 108, 117', bg: 'rgba(224, 108, 117, .18)', brd: 'rgba(224, 108, 117, .55)' },
    { id: 'violet', label: 'Фиолет',   hex: '#a78bfa', rgb: '167, 139, 250', bg: 'rgba(167, 139, 250, .18)', brd: 'rgba(167, 139, 250, .55)' }
  ];

  // 4 концентрических кольца от центра к краю
  const WHEEL_RINGS = [
    { id: 'none',  short: 'Без',         full: 'Без отметок',           rIn: 36,  rOut: 66,  alpha: 0.14 },
    { id: 'start', short: 'Старт',       full: 'Начало задачи',         rIn: 66,  rOut: 98,  alpha: 0.22 },
    { id: 'end',   short: 'Конец',       full: 'Конец задачи',          rIn: 98,  rOut: 130, alpha: 0.30 },
    { id: 'both',  short: 'Старт+Конец', full: 'Начало и Конец задачи', rIn: 130, rOut: 164, alpha: 0.38 }
  ];

  const QUADRANTS = [
    { id: 'do',       title: 'Срочно и важно',     sub: 'Сделать первым',   accent: '#e06c75' },
    { id: 'schedule', title: 'Важно, не срочно',   sub: 'Запланировать',    accent: '#5b9bd5' },
    { id: 'delegate', title: 'Срочно, не важно',   sub: 'Делегировать',     accent: '#e5c05b' },
    { id: 'drop',     title: 'Не срочно, не важно',sub: 'Позже / Отсеять',  accent: '#9aa1b0' }
  ];

  const KANBAN_COLS = [
    { id: 'plan',   label: 'В планах' },
    { id: 'work',   label: 'В работе' },
    { id: 'review', label: 'На согласовании' },
    { id: 'done',   label: 'Готово' }
  ];

  let state = loadState();
  let bodyEl = null;
  let wizardEl = null;
  let tickTimer = null;
  let draggedTaskId = null;

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return {
        view: ['stickers', 'matrix', 'kanban', 'focus'].includes(raw?.view) ? raw.view : 'stickers',
        items: Array.isArray(raw?.items) ? raw.items : []
      };
    } catch (e) {
      return { view: 'stickers', items: [] };
    }
  }

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    window.FlowShiftWalk?.refresh?.();
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function getColorObj(id) {
    return COLORS.find((c) => c.id === id) || COLORS[0];
  }

  function toIsoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function fmtTimeOnly(ts) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function fmtStamp(ts) {
    const d = new Date(ts || Date.now());
    return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${fmtTimeOnly(d)}`;
  }

  function fmtTaskTiming(t) {
    const mode = t.alertMode || 'none';
    if (mode === 'none') return '';
    if (mode === 'start' && t.startAt) {
      const isToday = new Date(t.startAt).toDateString() === new Date().toDateString();
      return '🟢 Старт: ' + (isToday ? fmtTimeOnly(t.startAt) : fmtStamp(t.startAt));
    }
    if (mode === 'end' && t.dueAt) {
      const isToday = new Date(t.dueAt).toDateString() === new Date().toDateString();
      return '🏁 Конец: ' + (isToday ? fmtTimeOnly(t.dueAt) : fmtStamp(t.dueAt));
    }
    if (mode === 'both' && t.startAt && t.dueAt) {
      const d1 = new Date(t.startAt);
      const isToday = d1.toDateString() === new Date().toDateString();
      const prefix = isToday ? '' : `${String(d1.getDate()).padStart(2, '0')}.${String(d1.getMonth() + 1).padStart(2, '0')} `;
      return `🕒 ${prefix}${fmtTimeOnly(t.startAt)}–${fmtTimeOnly(t.dueAt)}`;
    }
    if (t.dueAt) return '🔔 ' + fmtStamp(t.dueAt);
    return '';
  }

  function fmtCountdown(ts) {
    if (!ts) return '';
    const diff = ts - Date.now();
    if (diff <= 0) return 'Время вышло';
    const sec = Math.floor(diff / 1000);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 24) return `${Math.floor(h / 24)}д ${h % 24}ч`;
    if (h > 0) return `${h}ч ${String(m).padStart(2, '0')}м`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function getWorkScheduleCfg() {
    const sw = window.FlowShiftWalk?.getState?.();
    const startStr = typeof sw?.start === 'string' && sw.start.includes(':') ? sw.start : '09:00';
    const [sh, sm] = startStr.split(':').map((n) => Number(n) || 0);
    const workDays = Array.isArray(sw?.workDays) && sw.workDays.length ? sw.workDays : [1, 2, 3, 4, 5];
    return { startH: sh, startM: sm, workDays };
  }

  function calcSmartDatePreset(presetKey) {
    const { startH, startM, workDays } = getWorkScheduleCfg();
    const base = new Date();
    base.setSeconds(0, 0);

    if (presetKey === 'plus1h') {
      base.setHours(base.getHours() + 1);
      return base;
    }
    if (presetKey === 'tomorrow') {
      base.setDate(base.getDate() + 1);
      base.setHours(startH, startM, 0, 0);
      return base;
    }
    if (presetKey === 'week_end') {
      let found = null;
      for (let offset = 0; offset <= 7; offset++) {
        const probe = new Date(base);
        probe.setDate(base.getDate() + offset);
        const nextProbe = new Date(probe);
        nextProbe.setDate(probe.getDate() + 1);
        if (workDays.includes(probe.getDay()) && !workDays.includes(nextProbe.getDay())) {
          found = probe;
          break;
        }
      }
      const res = found || new Date(base.getTime() + 86400000);
      res.setHours(startH, startM, 0, 0);
      return res;
    }
    if (presetKey === 'next_week') {
      let sawOffDay = false;
      let found = null;
      for (let offset = 1; offset <= 10; offset++) {
        const probe = new Date(base);
        probe.setDate(base.getDate() + offset);
        if (!workDays.includes(probe.getDay())) sawOffDay = true;
        else if (sawOffDay) { found = probe; break; }
      }
      const res = found || new Date(base.getTime() + 3 * 86400000);
      res.setHours(startH, startM, 0, 0);
      return res;
    }
    return base;
  }

  function buildHistoryEntry(statusId, prevStatusId) {
    const label = KANBAN_COLS.find((c) => c.id === statusId)?.label || statusId;
    const isRework = prevStatusId === 'review' && statusId === 'work';
    return {
      status: statusId,
      at: Date.now(),
      note: isRework ? `Возвращено в работу (${label})` : label
    };
  }

  function getHistoryBadgeHtml(item) {
    const hist = Array.isArray(item.history) ? item.history : [];
    if (!hist.length) return '';
    const last = hist[hist.length - 1];
    const fullTooltip = hist.map((h) => `${fmtStamp(h.at)} — ${h.note}`).join('&#10;');
    const isRework = last.note.startsWith('Возвращено');
    return `<span class="ft-hist-badge ${isRework ? 'is-rework' : ''}" title="${fullTooltip}">🕒 ${esc(last.note)} · ${fmtStamp(last.at)}</span>`;
  }

  function renderKanbanQuickBtns(item) {
    if (item.kanban === 'plan') {
      return `
        <button type="button" class="ft-mini-act prim" data-move="${item.id}" data-to="work">⚡ В работу</button>
        <button type="button" class="ft-mini-act warn" data-move="${item.id}" data-to="review" title="Передать на согласование / ждать ответ">💬 Соглас.</button>
      `;
    }
    if (item.kanban === 'work') {
      return `
        <button type="button" class="ft-mini-act warn" data-move="${item.id}" data-to="review" title="Передать на согласование / ждать ответ">💬 Соглас.</button>
        <button type="button" class="ft-mini-act rest" data-move="${item.id}" data-to="done">✓ Готово</button>
      `;
    }
    if (item.kanban === 'review') {
      return `
        <button type="button" class="ft-mini-act prim" data-move="${item.id}" data-to="work" title="Вернуть в работу с фиксацией времени">← В работу</button>
        <button type="button" class="ft-mini-act rest" data-move="${item.id}" data-to="done">✓ Готово</button>
      `;
    }
    return `<button type="button" class="ft-mini-act" data-move="${item.id}" data-to="work">↺ В работу</button>`;
  }

  function polarPoint(cx, cy, r, deg) {
    const rad = (deg - 90) * (Math.PI / 180);
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function sectorArcPath(cx, cy, rIn, rOut, aStart, aEnd) {
    const p1 = polarPoint(cx, cy, rOut, aStart);
    const p2 = polarPoint(cx, cy, rOut, aEnd);
    const p3 = polarPoint(cx, cy, rIn, aEnd);
    const p4 = polarPoint(cx, cy, rIn, aStart);
    const largeArc = (aEnd - aStart) > 180 ? 1 : 0;
    return [
      `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`,
      `A ${rOut} ${rOut} 0 ${largeArc} 1 ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
      `L ${p3.x.toFixed(1)} ${p3.y.toFixed(1)}`,
      `A ${rIn} ${rIn} 0 ${largeArc} 0 ${p4.x.toFixed(1)} ${p4.y.toFixed(1)}`,
      'Z'
    ].join(' ');
  }
  function injectStyles() {
    if (document.getElementById('fw-tasks-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-tasks-styles';
    st.textContent = `
      .fw-widget[data-widget-id="tasks"][data-size="full"] {
        width: min(1480px, 96vw) !important;
        max-width: 96vw !important;
        height: 90vh !important;
        max-height: 90vh !important;
      }

      .ft-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 6px; }
      .ft-park { display: flex; flex-direction: column; gap: 4px; flex-shrink: 0; }
      .ft-search-row {
        display: flex; align-items: center; gap: 6px; padding: 0 9px; height: 30px;
        border-radius: 10px; background: rgba(10, 14, 22, .56); border: 1px solid rgba(91, 155, 213, .38);
      }
      .ft-search-row:focus-within { border-color: var(--work); box-shadow: 0 0 0 2px rgba(91, 155, 213, .16); }
      .ft-search-inp { flex: 1; min-width: 0; background: transparent; border: none; outline: none; color: var(--text); font-size: 12px; }
      .ft-thoughts { display: flex; gap: 5px; overflow-x: auto; padding-bottom: 2px; min-height: 24px; }
      .ft-thought-chip {
        display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px;
        background: rgba(255, 255, 255, .06); border: 1px dashed rgba(255, 255, 255, .24);
        color: var(--text); font-size: 11px; white-space: nowrap; cursor: pointer; flex-shrink: 0;
      }
      .ft-thought-chip:hover { background: rgba(91, 155, 213, .22); border-style: solid; border-color: var(--work); }
      .ft-thought-del { color: var(--muted); font-size: 10px; padding: 0 2px; }
      .ft-thought-del:hover { color: var(--w3); }

      .ft-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; flex-shrink: 0; }
      .ft-tab {
        height: 26px; padding: 0 6px; font-size: 11px; font-weight: 500;
        background: rgba(10, 14, 22, .5); border: 1px solid var(--brd); color: var(--muted);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .ft-tab.active {
        background: linear-gradient(180deg, rgba(91, 155, 213, .34), rgba(91, 155, 213, .18));
        border-color: rgba(91, 155, 213, .62); color: #eef5fc; font-weight: 600;
      }

      .ft-board { flex: 1 1 0; min-height: 0; overflow-y: auto; overflow-x: hidden; padding-right: 2px; }
      .ft-empty { height: 100%; min-height: 70px; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 11.5px; color: var(--muted); padding: 10px; }

      .ft-stickers { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 6px; align-content: start; }
      .ft-stk {
        border-radius: 11px; padding: 6px 8px; border: 1px solid var(--brd);
        display: flex; flex-direction: column; justify-content: space-between; gap: 4px; text-align: left;
      }
      .ft-stk.is-done { opacity: .55; }
      .ft-stk-txt { font-size: 11.5px; font-weight: 600; color: var(--text); line-height: 1.28; word-break: break-word; }
      .ft-stk.is-done .ft-stk-txt { text-decoration: line-through; }
      .ft-stk-meta { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; font-size: 9.5px; color: var(--muted); }
      .ft-pill { padding: 1px 5px; border-radius: 5px; background: rgba(0, 0, 0, .36); border: 1px solid rgba(255, 255, 255, .08); line-height: 1.25; }
      .ft-hist-badge {
        display: inline-block; font-size: 9.5px; color: #b8c2d4; background: rgba(0, 0, 0, .28);
        padding: 1px 5px; border-radius: 5px; border: 1px solid rgba(255, 255, 255, .07); cursor: help;
      }
      .ft-hist-badge.is-rework { color: #fde68a; border-color: rgba(229, 192, 91, .35); }
      .ft-stk-acts { display: flex; align-items: center; justify-content: space-between; gap: 3px; border-top: 1px solid rgba(255, 255, 255, .07); padding-top: 4px; flex-wrap: wrap; }
      .ft-mini-act {
        height: 20px; padding: 0 5px; font-size: 9.5px; font-weight: 600; border-radius: 5px;
        background: rgba(255, 255, 255, .08); border: 1px solid rgba(255, 255, 255, .12); color: var(--text);
        white-space: nowrap;
      }
      .ft-mini-act.prim { background: rgba(91, 155, 213, .22); border-color: rgba(91, 155, 213, .45); color: #d8ecff; }
      .ft-mini-act.warn { background: rgba(229, 192, 91, .2); border-color: rgba(229, 192, 91, .45); color: #fef0c7; }
      .ft-mini-act.rest { background: rgba(104, 184, 142, .22); border-color: rgba(104, 184, 142, .45); color: #d7f5e5; }

      .ft-matrix { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; height: 100%; min-height: 200px; }
      .ft-qbox, .ft-kcol {
        border-radius: 11px; background: rgba(10, 14, 22, .46); border: 1px solid var(--brd);
        padding: 6px 7px; display: flex; flex-direction: column; gap: 4px; min-height: 95px; overflow: hidden;
      }
      .ft-kanban { display: grid; grid-template-columns: repeat(4, minmax(145px, 1fr)); gap: 6px; height: 100%; min-height: 200px; overflow-x: auto; }
      .ft-qbox.is-drop-target, .ft-kcol.is-drop-target { border-color: var(--rest) !important; background: rgba(104, 184, 142, .14) !important; }
      .ft-qhdr, .ft-khdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 600; flex-shrink: 0; }
      .ft-qlist, .ft-klist { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
      .ft-kcard {
        padding: 5px 7px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, .09);
        font-size: 11px; text-align: left; display: flex; flex-direction: column; gap: 4px; cursor: grab;
      }
      .ft-kcard.is-dragging-card { opacity: .42; }

      .ft-focus { display: flex; flex-direction: column; gap: 6px; }
      .ft-fsec { border-radius: 11px; background: rgba(10, 14, 22, .46); border: 1px solid var(--brd); padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; text-align: left; }
      .ft-fhdr { font-size: 11px; font-weight: 700; display: flex; justify-content: space-between; }

      /* Модальный мастер в едином стиле с виджетом таймера */
      .ft-wiz-bg { position: fixed; inset: 0; z-index: 98000; background: rgba(6, 9, 15, .76); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 14px; }
      .ft-wiz-card {
        width: 100%; max-width: 440px; background: var(--card); backdrop-filter: blur(22px) saturate(140%);
        border: 1px solid var(--brd); border-radius: 22px; padding: 16px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, .85), inset 0 1px 0 rgba(255, 255, 255, .1);
        display: flex; flex-direction: column; gap: 10px; color: var(--text); text-align: center;
      }
      .ft-wiz-hdr { display: flex; justify-content: space-between; align-items: center; padding-bottom: 6px; border-bottom: 1px solid rgba(255, 255, 255, .06); }
      .ft-wiz-task-pill { padding: 6px 12px; border-radius: 12px; background: rgba(10, 14, 22, .52); border: 1px solid var(--brd); font-size: 12.5px; font-weight: 600; }

      /* Концентрическое колесо 6 секторов x 4 кольца */
      .ft-wheel-box { width: 356px; height: 356px; margin: 0 auto; user-select: none; }
      .ft-wheel-svg { width: 100%; height: 100%; overflow: visible; }
      .ft-cell-arc { cursor: pointer; transition: filter .14s ease, stroke-width .14s ease; }
      .ft-cell-arc:hover { filter: brightness(1.38); stroke: #ffffff; stroke-width: 1.8; }
      .ft-cell-lbl { pointer-events: none; font-size: 8.2px; font-weight: 600; fill: #eef4fc; text-anchor: middle; dominant-baseline: central; }
      .ft-rim-lbl { pointer-events: none; font-size: 10.5px; font-weight: 700; text-anchor: middle; dominant-baseline: central; }

      .ft-presets-row { display: flex; flex-wrap: wrap; gap: 5px; justify-content: center; }
      .ft-day-agenda {
        padding: 7px 9px; border-radius: 12px; background: rgba(10, 14, 22, .52);
        border: 1px solid rgba(255, 255, 255, .07); text-align: left;
        display: flex; flex-direction: column; gap: 4px; max-height: 92px; overflow-y: auto;
      }
      .ft-ag-item { display: flex; align-items: center; gap: 6px; font-size: 10.5px; color: var(--text); }
      .ft-ag-item.is-clash { color: #fde68a; font-weight: 600; }

      .ft-ez-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .ft-ez-cell { border-radius: 14px; padding: 9px 8px; background: rgba(10, 14, 22, .48); border: 1px solid var(--brd); display: flex; flex-direction: column; gap: 6px; text-align: left; }
      .ft-ez-kbtns { display: flex; flex-direction: column; gap: 4px; }
      .ft-ez-kbtn { height: 26px; padding: 0 8px; border-radius: 8px; font-size: 10.5px; font-weight: 600; background: rgba(255, 255, 255, .06); border: 1px solid var(--brd); color: var(--text); text-align: left; }
      .ft-ez-kbtn:hover { background: linear-gradient(180deg, rgba(91, 155, 213, .34), rgba(91, 155, 213, .18)); border-color: rgba(91, 155, 213, .62); }

      .fw-widget[data-widget-id="tasks"][data-size="mini"] .ft-tabs,
      .fw-widget[data-widget-id="tasks"][data-size="mini"] .ft-board { display: none !important; }
    `;
    document.head.appendChild(st);
  }

  function addThought(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return;
    state.items.unshift({
      id: 'tsk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      text,
      isThought: true,
      color: 'blue',
      alertMode: 'none',
      startAt: null,
      dueAt: null,
      notified: false,
      eisenhower: 'do',
      kanban: 'plan',
      history: [],
      createdAt: Date.now()
    });
    saveState();
    render();
  }

  function deleteItem(id, e) {
    if (e) e.stopPropagation();
    state.items = state.items.filter((x) => x.id !== id);
    saveState();
    render();
  }

  function updateItem(id, patch) {
    const it = state.items.find((x) => x.id === id);
    if (!it) return;
    if (!Array.isArray(it.history)) it.history = [];
    if (patch.kanban && (patch.kanban !== it.kanban || it.isThought)) {
      const prevStatus = it.isThought ? null : it.kanban;
      it.history.push(buildHistoryEntry(patch.kanban, prevStatus));
    }
    Object.assign(it, patch);
    saveState();
    render();
  }

  function getTodayScheduleItems() {
    const todayStr = new Date().toDateString();
    return state.items
      .filter((it) => !it.isThought && it.kanban !== 'done' && (it.startAt || it.dueAt))
      .filter((it) => new Date(it.startAt || it.dueAt).toDateString() === todayStr)
      .map((it) => {
        const primaryTs = it.startAt || it.dueAt;
        const time = fmtTimeOnly(primaryTs);
        const qTitle = QUADRANTS.find((q) => q.id === it.eisenhower)?.title || '';
        const kLabel = KANBAN_COLS.find((k) => k.id === it.kanban)?.label || '';
        const rangeInfo = (it.startAt && it.dueAt) ? ` (${fmtTimeOnly(it.startAt)}–${fmtTimeOnly(it.dueAt)})` : '';
        return { id: it.id, time, title: it.text, desc: `Задача${rangeInfo} · ${qTitle} · ${kLabel}` };
      });
  }

  function checkTaskAlerts() {
    const now = Date.now();
    let changed = false;
    state.items.forEach((it) => {
      if (it.isThought || it.kanban === 'done' || it.notified) return;
      const triggerTs = it.alertMode === 'start' ? it.startAt : (it.dueAt || it.startAt);
      if (triggerTs && it.alertMode !== 'none' && now >= triggerTs) {
        it.notified = true;
        changed = true;
        window.FlowTimerCore?.playSignal?.();
        if ('Notification' in window && Notification.permission === 'granted') {
          try { new Notification('📌 Время задачи', { body: it.text }); } catch (e) {}
        }
      }
    });
    if (changed) saveState();
    if (bodyEl && state.view === 'stickers') {
      bodyEl.querySelectorAll('[data-cd-id]').forEach((el) => {
        const it = state.items.find((x) => x.id === el.dataset.cdId);
        if (it && it.dueAt) el.textContent = '⏳ ' + fmtCountdown(it.dueAt);
      });
    }
  }
  // --- 3. Трёхшаговый мастер (6 клиньев x 4 кольца -> Дата/Время -> Матрица) ---
  function closeWizard() {
    if (wizardEl) {
      wizardEl.remove();
      wizardEl = null;
    }
  }

  function openTaskWizard(itemId) {
    const item = state.items.find((x) => x.id === itemId);
    if (!item) return;
    closeWizard();

    const defaultStart = item.startAt || (Date.now() + 3600000);
    const defaultEnd = item.dueAt || (defaultStart + 3600000);
    const draft = {
      step: 1,
      color: item.color || 'blue',
      alertMode: item.alertMode || 'none',
      startAt: defaultStart,
      dueAt: defaultEnd,
      rangeTarget: 'start',
      clockMode: 'h'
    };

    wizardEl = document.createElement('div');
    wizardEl.className = 'ft-wiz-bg';
    wizardEl.onclick = (e) => { if (e.target === wizardEl) closeWizard(); };
    document.body.appendChild(wizardEl);

    const renderStep = () => {
      if (!wizardEl) return;
      const colObj = getColorObj(draft.color);

      if (draft.step === 1) {
        const cx = 188, cy = 188;
        let sectorsSvg = '';
        let rimLabelsSvg = '';

        COLORS.forEach((c, cIdx) => {
          const a0 = cIdx * 60 + 1.2;
          const a1 = (cIdx + 1) * 60 - 1.2;
          const aMid = (a0 + a1) * 0.5;
          const rimPt = polarPoint(cx, cy, 178, aMid);
          rimLabelsSvg += `<text x="${rimPt.x.toFixed(1)}" y="${rimPt.y.toFixed(1)}" class="ft-rim-lbl" style="fill:${c.hex}">${c.label}</text>`;

          WHEEL_RINGS.forEach((ring) => {
            const d = sectorArcPath(cx, cy, ring.rIn, ring.rOut, a0, a1);
            const rMid = (ring.rIn + ring.rOut) * 0.5;
            const lblPt = polarPoint(cx, cy, rMid, aMid);
            let rot = aMid - 90;
            if (aMid > 180) rot += 180;
            const isSel = c.id === draft.color && ring.id === draft.alertMode;

            sectorsSvg += `
              <g data-pick-col="${c.id}" data-pick-ring="${ring.id}" data-ring-full="${ring.full}">
                <path class="ft-cell-arc" d="${d}"
                  fill="rgba(${c.rgb}, ${ring.alpha})"
                  stroke="${isSel ? '#ffffff' : `rgba(${c.rgb}, 0.55)`}"
                  stroke-width="${isSel ? 2 : 1.1}"></path>
                <text x="${lblPt.x.toFixed(1)}" y="${lblPt.y.toFixed(1)}" class="ft-cell-lbl"
                  transform="rotate(${rot.toFixed(1)} ${lblPt.x.toFixed(1)} ${lblPt.y.toFixed(1)})">${ring.short}</text>
              </g>
            `;
          });
        });

        const curRingObj = WHEEL_RINGS.find((r) => r.id === draft.alertMode) || WHEEL_RINGS[0];

        wizardEl.innerHTML = `
          <div class="ft-wiz-card" style="max-width:450px">
            <div class="ft-wiz-hdr">
              <span class="fw-badge" style="background:rgba(91,155,213,.16);color:#9ac6ee">Шаг 1/3 · Сектор цвета и отметки</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <div class="ft-wiz-task-pill" style="border-color:${colObj.brd};color:${colObj.hex}">${esc(item.text)}</div>
            <div class="ft-wheel-box" style="width:376px;height:376px">
              <svg class="ft-wheel-svg" viewBox="0 0 376 376">
                ${sectorsSvg}
                ${rimLabelsSvg}
                <circle cx="${cx}" cy="${cy}" r="33" fill="rgba(10,14,22,.94)" stroke="${colObj.brd}" stroke-width="1.5"></circle>
                <text id="ft-c-col" x="${cx}" y="${cy - 6}" class="ft-cell-lbl" style="font-size:10px;fill:${colObj.hex}">${colObj.label}</text>
                <text id="ft-c-mod" x="${cx}" y="${cy + 7}" class="ft-cell-lbl" style="font-size:8px;fill:#9aa1b0">${curRingObj.short}</text>
              </svg>
            </div>
            <div id="ft-wheel-hint" style="font-size:11px;color:var(--muted)">
              Выбрано: <strong style="color:${colObj.hex}">${colObj.label}</strong> · ${curRingObj.full}
            </div>
          </div>
        `;

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        const cColEl = wizardEl.querySelector('#ft-c-col');
        const cModEl = wizardEl.querySelector('#ft-c-mod');
        const hintEl = wizardEl.querySelector('#ft-wheel-hint');

        wizardEl.querySelectorAll('[data-pick-col]').forEach((cell) => {
          cell.onmouseenter = () => {
            const cObj = getColorObj(cell.dataset.pickCol);
            const rShort = WHEEL_RINGS.find((r) => r.id === cell.dataset.pickRing)?.short || '';
            if (cColEl) { cColEl.textContent = cObj.label; cColEl.style.fill = cObj.hex; }
            if (cModEl) cModEl.textContent = rShort;
            if (hintEl) hintEl.innerHTML = `Выбор: <strong style="color:${cObj.hex}">${cObj.label}</strong> · ${cell.dataset.ringFull}`;
          };
          cell.onclick = () => {
            draft.color = cell.dataset.pickCol;
            draft.alertMode = cell.dataset.pickRing;
            draft.rangeTarget = 'start';
            draft.clockMode = 'h';
            draft.step = draft.alertMode === 'none' ? 3 : 2;
            renderStep();
          };
        });
      } else if (draft.step === 2) {
        const isBoth = draft.alertMode === 'both';
        const activeTs = isBoth
          ? (draft.rangeTarget === 'start' ? draft.startAt : draft.dueAt)
          : (draft.alertMode === 'start' ? draft.startAt : draft.dueAt);

        const dObj = new Date(activeTs);
        let selH = dObj.getHours();
        let selM = dObj.getMinutes();
        const dateStr = toIsoDate(dObj);

        const stepLabel = isBoth
          ? (draft.rangeTarget === 'start' ? 'Шаг 2/3 · Время начала (1/2)' : 'Шаг 2/3 · Время окончания (2/2)')
          : (draft.alertMode === 'start' ? 'Шаг 2/3 · Начало задачи' : 'Шаг 2/3 · Конец задачи');

        wizardEl.innerHTML = `
          <div class="ft-wiz-card">
            <div class="ft-wiz-hdr">
              <span class="fw-badge" style="background:rgba(91,155,213,.16);color:#9ac6ee">${stepLabel}</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            ${isBoth ? `
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
                <button type="button" class="ft-tab ${draft.rangeTarget === 'start' ? 'active' : ''}" id="ft-rng-start">🟢 Старт: ${fmtTimeOnly(draft.startAt)}</button>
                <button type="button" class="ft-tab ${draft.rangeTarget === 'end' ? 'active' : ''}" id="ft-rng-end">🏁 Конец: ${fmtTimeOnly(draft.dueAt)}</button>
              </div>
            ` : ''}
            <div class="ft-presets-row">
              <button type="button" class="fw-top-btn" data-qdate="tomorrow">Завтра</button>
              <button type="button" class="fw-top-btn" data-qdate="week_end">В конце недели</button>
              <button type="button" class="fw-top-btn" data-qdate="next_week">На след. неделе</button>
              <button type="button" class="fw-top-btn" data-qdate="plus1h">+1 час</button>
              <input type="date" id="ft-w-date" value="${dateStr}" style="height:27px;border-radius:8px;background:rgba(10,14,22,.65);border:1px solid var(--brd);color:var(--text);padding:0 6px;font-size:11px;color-scheme:dark">
            </div>
            <div style="display:flex;align-items:center;justify-content:center;gap:6px;font-size:24px;font-weight:700">
              <button type="button" id="ft-cp-h" class="fw-top-btn" style="font-size:20px;height:34px">${String(selH).padStart(2, '0')}</button>
              <span>:</span>
              <button type="button" id="ft-cp-m" class="fw-top-btn" style="font-size:20px;height:34px">${String(selM).padStart(2, '0')}</button>
            </div>
            <div id="ft-cp-dial" style="position:relative;width:196px;height:196px;margin:0 auto;border-radius:50%;background:rgba(10,14,22,.56);border:1px solid rgba(255,255,255,.14);touch-action:none;cursor:pointer"></div>
            <div class="ft-day-agenda" id="ft-day-agenda"></div>
            <div style="display:flex;gap:8px">
              <button type="button" class="fw-btn-sec" id="ft-w-back" style="flex:1;height:32px">← Назад</button>
              <button type="button" class="fw-btn-rest" id="ft-w-next" style="flex:1;height:32px">В матрицу →</button>
            </div>
          </div>
        `;

        const dial = wizardEl.querySelector('#ft-cp-dial');
        const hBtn = wizardEl.querySelector('#ft-cp-h');
        const mBtn = wizardEl.querySelector('#ft-cp-m');
        const dateInp = wizardEl.querySelector('#ft-w-date');
        const agendaEl = wizardEl.querySelector('#ft-day-agenda');

        const commitCurrentStamp = () => {
          const [yy, mm, dd] = (dateInp.value || dateStr).split('-').map(Number);
          const stamp = new Date(yy, (mm || 1) - 1, dd || 1, selH, selM, 0).getTime();
          if (draft.alertMode === 'start') {
            draft.startAt = stamp;
            draft.dueAt = null;
          } else if (draft.alertMode === 'end') {
            draft.startAt = null;
            draft.dueAt = stamp;
          } else if (draft.alertMode === 'both') {
            if (draft.rangeTarget === 'start') {
              draft.startAt = stamp;
              if (draft.dueAt <= stamp) draft.dueAt = stamp + 3600000;
            } else {
              draft.dueAt = stamp < draft.startAt ? stamp + 86400000 : stamp;
            }
          }
        };

        const renderDayAgenda = () => {
          const targetDate = dateInp.value || dateStr;
          const selMins = selH * 60 + selM;
          const planned = state.items
            .filter((x) => x.id !== item.id && !x.isThought && x.kanban !== 'done' && (x.startAt || x.dueAt))
            .filter((x) => toIsoDate(new Date(x.startAt || x.dueAt)) === targetDate)
            .map((x) => {
              const dt = new Date(x.startAt || x.dueAt);
              const tLabel = (x.startAt && x.dueAt) ? `${fmtTimeOnly(x.startAt)}–${fmtTimeOnly(x.dueAt)}` : fmtTimeOnly(dt);
              return { time: tLabel, mins: dt.getHours() * 60 + dt.getMinutes(), text: x.text };
            });

          if (targetDate === toIsoDate(new Date())) {
            const swEvents = window.FlowShiftWalk?.getState?.()?.events || [];
            swEvents.forEach((ev) => {
              const [eh, em] = String(ev.time || '00:00').split(':').map(Number);
              planned.push({ time: ev.time, mins: (eh || 0) * 60 + (em || 0), text: `📌 ${ev.title}` });
            });
          }

          planned.sort((a, b) => a.mins - b.mins);
          if (!planned.length) {
            agendaEl.innerHTML = `<div style="font-size:10.5px;color:var(--muted)">На выбранную дату (${targetDate}) задач пока нет — время свободно</div>`;
            return;
          }
          agendaEl.innerHTML = `<div style="font-size:10px;color:var(--muted);font-weight:600">Уже запланировано на ${targetDate}:</div>` +
            planned.map((p) => {
              const isClash = Math.abs(p.mins - selMins) <= 30;
              return `<div class="ft-ag-item ${isClash ? 'is-clash' : ''}"><span>${isClash ? '⚠️' : '•'} <strong>${p.time}</strong></span><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(p.text)}</span></div>`;
            }).join('');
        };

        const drawDial = () => {
          hBtn.textContent = String(selH).padStart(2, '0');
          mBtn.textContent = String(selM).padStart(2, '0');
          hBtn.style.borderColor = draft.clockMode === 'h' ? 'var(--work)' : 'var(--brd)';
          mBtn.style.borderColor = draft.clockMode === 'm' ? 'var(--work)' : 'var(--brd)';
          const isInner = draft.clockMode === 'h' && (selH === 0 || selH > 12);
          const deg = draft.clockMode === 'h' ? (selH % 12) * 30 : selM * 6;
          const len = draft.clockMode === 'h' ? (isInner ? 48 : 76) : 76;
          const tip = polarPoint(98, 98, len, deg);

          let html = `
            <div style="position:absolute;left:50%;bottom:50%;width:2px;height:${len}px;background:var(--work);transform-origin:bottom center;transform:translateX(-50%) rotate(${deg}deg)"></div>
            <div style="position:absolute;left:${tip.x}px;top:${tip.y}px;width:24px;height:24px;border-radius:50%;background:rgba(91,155,213,.32);border:1.5px solid var(--work);transform:translate(-50%,-50%);pointer-events:none"></div>
          `;
          if (draft.clockMode === 'h') {
            for (let i = 1; i <= 12; i++) {
              const a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${98 + Math.cos(a) * 76}px;top:${98 + Math.sin(a) * 76}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selH === i ? 700 : 400};color:${selH === i ? '#fff' : 'var(--text)'}">${i}</div>`;
            }
            for (let i = 0; i < 12; i++) {
              const v = i === 0 ? 0 : i + 12, a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${98 + Math.cos(a) * 48}px;top:${98 + Math.sin(a) * 48}px;transform:translate(-50%,-50%);font-size:10px;font-weight:${selH === v ? 700 : 400};color:${selH === v ? '#fff' : 'var(--muted)'}">${String(v).padStart(2, '0')}</div>`;
            }
          } else {
            for (let i = 0; i < 60; i += 5) {
              const a = (i * 6 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${98 + Math.cos(a) * 76}px;top:${98 + Math.sin(a) * 76}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selM === i ? 700 : 400};color:${selM === i ? '#fff' : 'var(--text)'}">${String(i).padStart(2, '0')}</div>`;
            }
          }
          dial.innerHTML = html;
          renderDayAgenda();
        };

        const calcPointerTime = (clientX, clientY) => {
          const r = dial.getBoundingClientRect();
          const dx = clientX - (r.left + r.width / 2);
          const dy = clientY - (r.top + r.height / 2);
          let deg = (Math.atan2(dy, dx) * 180 / Math.PI) + 90;
          if (deg < 0) deg += 360;
          if (draft.clockMode === 'h') {
            const idx = Math.round(deg / 30) % 12;
            selH = Math.hypot(dx, dy) < 62 ? (idx === 0 ? 0 : idx + 12) : (idx === 0 ? 12 : idx);
          } else {
            selM = Math.round(deg / 6) % 60;
          }
        };

        dial.onpointermove = (e) => { calcPointerTime(e.clientX, e.clientY); drawDial(); };
        dial.onclick = (e) => {
          calcPointerTime(e.clientX, e.clientY);
          if (draft.clockMode === 'h') {
            draft.clockMode = 'm';
            drawDial();
            return;
          }
          commitCurrentStamp();
          if (isBoth && draft.rangeTarget === 'start') {
            draft.rangeTarget = 'end';
            draft.clockMode = 'h';
            renderStep();
          } else {
            draft.step = 3;
            renderStep();
          }
        };

        wizardEl.querySelector('#ft-rng-start')?.addEventListener('click', () => {
          commitCurrentStamp(); draft.rangeTarget = 'start'; draft.clockMode = 'h'; renderStep();
        });
        wizardEl.querySelector('#ft-rng-end')?.addEventListener('click', () => {
          commitCurrentStamp(); draft.rangeTarget = 'end'; draft.clockMode = 'h'; renderStep();
        });

        hBtn.onclick = () => { draft.clockMode = 'h'; drawDial(); };
        mBtn.onclick = () => { draft.clockMode = 'm'; drawDial(); };
        dateInp.onchange = () => renderDayAgenda();

        wizardEl.querySelectorAll('[data-qdate]').forEach((b) => {
          b.onclick = () => {
            const target = calcSmartDatePreset(b.dataset.qdate);
            dateInp.value = toIsoDate(target);
            selH = target.getHours();
            selM = target.getMinutes();
            drawDial();
          };
        });

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        wizardEl.querySelector('#ft-w-back').onclick = () => { draft.step = 1; renderStep(); };
        wizardEl.querySelector('#ft-w-next').onclick = () => {
          commitCurrentStamp();
          draft.step = 3;
          renderStep();
        };
        drawDial();
      } else {
        const PLACE_STATUSES = [
          { id: 'plan',   label: '📋 В планах' },
          { id: 'work',   label: '⚡ В работе' },
          { id: 'review', label: '💬 На согласовании' }
        ];

        wizardEl.innerHTML = `
          <div class="ft-wiz-card" style="max-width:440px">
            <div class="ft-wiz-hdr">
              <span class="fw-badge" style="background:rgba(104,184,142,.16);color:#8ce0b3">Шаг 3/3 · Матрица и этап Канбан</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <div class="ft-ez-grid">
              ${QUADRANTS.map((q) => `
                <div class="ft-ez-cell" style="border-color:${q.accent}55">
                  <div>
                    <div style="font-size:11.5px;font-weight:700;color:${q.accent}">${q.title}</div>
                    <div style="font-size:10px;color:var(--muted)">${q.sub}</div>
                  </div>
                  <div class="ft-ez-kbtns">
                    ${PLACE_STATUSES.map((st) => `<button type="button" class="ft-ez-kbtn" data-ez="${q.id}" data-kb="${st.id}">${st.label}</button>`).join('')}
                  </div>
                </div>
              `).join('')}
            </div>
            <button type="button" class="fw-btn-sec" id="ft-w-back" style="height:32px">← Назад</button>
          </div>
        `;

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        wizardEl.querySelector('#ft-w-back').onclick = () => { draft.step = draft.alertMode === 'none' ? 1 : 2; renderStep(); };
        wizardEl.querySelectorAll('[data-ez]').forEach((btn) => {
          btn.onclick = () => {
            updateItem(item.id, {
              isThought: false,
              color: draft.color,
              alertMode: draft.alertMode,
              startAt: draft.alertMode === 'none' ? null : draft.startAt,
              dueAt: draft.alertMode === 'none' ? null : draft.dueAt,
              notified: false,
              eisenhower: btn.dataset.ez,
              kanban: btn.dataset.kb
            });
            closeWizard();
          };
        });
      }
    };

    renderStep();
  }
  // --- 4. Отрисовка представлений и Drag-and-Drop ---
  function renderViewContent(tasks) {
    if (!tasks.length) {
      return '<div class="ft-empty">Нажмите на любую мысль сверху, чтобы превратить её в стикер-задачу</div>';
    }

    if (state.view === 'stickers') {
      return `<div class="ft-stickers">${tasks.map((t) => {
        const c = getColorObj(t.color);
        const q = QUADRANTS.find((x) => x.id === t.eisenhower);
        const k = KANBAN_COLS.find((x) => x.id === t.kanban);
        const isDone = t.kanban === 'done';
        const showCd = t.dueAt && (t.alertMode === 'end' || t.alertMode === 'both') && !isDone;
        const timingLbl = fmtTaskTiming(t);
        return `
          <div class="ft-stk ${isDone ? 'is-done' : ''}" style="background:${c.bg};border-color:${c.brd}">
            <div class="ft-stk-txt">${esc(t.text)}</div>
            <div class="ft-stk-meta">
              <span class="ft-pill" style="color:${q?.accent || '#fff'}">${q?.title || ''}</span>
              <span class="ft-pill">${k?.label || ''}</span>
              ${timingLbl ? `<span class="ft-pill">${timingLbl}</span>` : ''}
              ${showCd ? `<span class="ft-pill" data-cd-id="${t.id}">⏳ ${fmtCountdown(t.dueAt)}</span>` : ''}
            </div>
            ${getHistoryBadgeHtml(t)}
            <div class="ft-stk-acts">
              <div style="display:flex;gap:3px;flex-wrap:wrap">${renderKanbanQuickBtns(t)}</div>
              <div style="display:flex;gap:3px">
                <button type="button" class="ft-mini-act" data-edit="${t.id}" title="Настроить">⚙</button>
                <button type="button" class="ft-mini-act" data-del="${t.id}" title="Удалить">✕</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'matrix') {
      return `<div class="ft-matrix">${QUADRANTS.map((q) => {
        const qTasks = tasks.filter((t) => t.eisenhower === q.id);
        return `
          <div class="ft-qbox" data-drop-ez="${q.id}" style="border-color:${q.accent}44">
            <div class="ft-qhdr" style="color:${q.accent}"><span>${q.title}</span><span>${qTasks.length}</span></div>
            <div class="ft-qlist">
              ${qTasks.map((t) => {
                const c = getColorObj(t.color);
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div style="font-weight:500;${t.kanban === 'done' ? 'text-decoration:line-through;opacity:.6' : ''}">${esc(t.text)}</div>
                  ${getHistoryBadgeHtml(t)}
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:3px">
                    <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'kanban') {
      return `<div class="ft-kanban">${KANBAN_COLS.map((col) => {
        const cTasks = tasks.filter((t) => t.kanban === col.id);
        return `
          <div class="ft-kcol" data-drop-kb="${col.id}">
            <div class="ft-khdr"><span>${col.label}</span><span style="color:var(--muted)">${cTasks.length}</span></div>
            <div class="ft-klist">
              ${cTasks.map((t) => {
                const c = getColorObj(t.color);
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div style="font-weight:500">${esc(t.text)}</div>
                  ${getHistoryBadgeHtml(t)}
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:3px">
                    <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const active = tasks.filter((t) => t.kanban !== 'done');
    const p1 = active.filter((t) => t.eisenhower === 'do');
    const p2 = active.filter((t) => t.eisenhower === 'schedule');
    const p3 = active.filter((t) => t.eisenhower === 'delegate' || t.eisenhower === 'drop');
    const poolHigh = [...p1, ...p2];
    const big1 = poolHigh.slice(0, 1);
    const med3 = poolHigh.slice(1, 4);
    const sml5 = [...poolHigh.slice(4), ...p3].slice(0, 5);

    const renderFocusSec = (title, accent, list) => `
      <div class="ft-fsec" style="border-color:${accent}44">
        <div class="ft-fhdr" style="color:${accent}"><span>${title}</span><span>${list.length}</span></div>
        ${list.length ? list.map((t) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 7px;border-radius:8px;background:rgba(255,255,255,.04)">
            <span style="font-size:11.5px">${esc(t.text)}</span>
            <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
          </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--muted)">Свободный слот</div>'}
      </div>
    `;

    return `<div class="ft-focus">
      ${renderFocusSec('1 · Главная задача дня', '#e06c75', big1)}
      ${renderFocusSec('3 · Важные задачи', '#5b9bd5', med3)}
      ${renderFocusSec('5 · Мелкие дела', '#68b88e', sml5)}
    </div>`;
  }

  function bindDragAndDrop() {
    if (!bodyEl) return;
    bodyEl.querySelectorAll('[data-drag-task]').forEach((card) => {
      card.ondragstart = (e) => {
        e.stopPropagation();
        draggedTaskId = card.dataset.dragTask;
        card.classList.add('is-dragging-card');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', draggedTaskId); }
      };
      card.ondragend = () => {
        draggedTaskId = null;
        card.classList.remove('is-dragging-card');
        bodyEl.querySelectorAll('.is-drop-target').forEach((z) => z.classList.remove('is-drop-target'));
      };
    });

    bodyEl.querySelectorAll('[data-drop-ez]').forEach((zone) => {
      zone.ondragover = (e) => { if (draggedTaskId) { e.preventDefault(); e.stopPropagation(); zone.classList.add('is-drop-target'); } };
      zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target'); };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault(); e.stopPropagation();
        const tid = draggedTaskId; draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { eisenhower: zone.dataset.dropEz });
      };
    });

    bodyEl.querySelectorAll('[data-drop-kb]').forEach((zone) => {
      zone.ondragover = (e) => { if (draggedTaskId) { e.preventDefault(); e.stopPropagation(); zone.classList.add('is-drop-target'); } };
      zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target'); };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault(); e.stopPropagation();
        const tid = draggedTaskId; draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { kanban: zone.dataset.dropKb });
      };
    });
  }

  function render() {
    if (!bodyEl) return;
    const prevInp = bodyEl.querySelector('#ft-thought-inp');
    const hadFocus = document.activeElement === prevInp;
    const thoughts = state.items.filter((x) => x.isThought);
    const tasks = state.items.filter((x) => !x.isThought);

    const views = [
      ['stickers', `🗒 Стикеры (${tasks.length})`],
      ['matrix', '⊞ Матрица'],
      ['kanban', '📊 Канбан'],
      ['focus', '🎯 1–3–5']
    ];

    bodyEl.innerHTML = `
      <div class="ft-shell">
        <div class="ft-park">
          <div class="ft-search-row">
            <span style="font-size:13px">💡</span>
            <input type="text" class="ft-search-inp" id="ft-thought-inp" placeholder="Записать мысль и нажать Enter..." autocomplete="off">
            <span style="font-size:10px;color:var(--muted)">${thoughts.length} в парковке</span>
          </div>
          ${thoughts.length ? `<div class="ft-thoughts">${thoughts.map((th) => `
            <div class="ft-thought-chip" data-th-id="${th.id}" title="Нажмите, чтобы превратить в стикер">
              <span>${esc(th.text)}</span>
              <span class="ft-thought-del" data-del="${th.id}">✕</span>
            </div>
          `).join('')}</div>` : ''}
        </div>

        <div class="ft-tabs">
          ${views.map(([vid, vlbl]) => `<button type="button" class="ft-tab ${state.view === vid ? 'active' : ''}" data-view="${vid}">${vlbl}</button>`).join('')}
        </div>

        <div class="ft-board">${renderViewContent(tasks)}</div>
      </div>
    `;

    const inp = bodyEl.querySelector('#ft-thought-inp');
    if (inp) {
      inp.onkeydown = (e) => {
        if (e.key === 'Enter' && inp.value.trim()) {
          e.preventDefault();
          addThought(inp.value);
          bodyEl.querySelector('#ft-thought-inp')?.focus();
        }
      };
      if (hadFocus) inp.focus();
    }

    bodyEl.querySelectorAll('[data-th-id]').forEach((el) => { el.onclick = () => openTaskWizard(el.dataset.thId); });
    bodyEl.querySelectorAll('[data-del]').forEach((el) => { el.onclick = (e) => deleteItem(el.dataset.del, e); });
    bodyEl.querySelectorAll('[data-view]').forEach((btn) => { btn.onclick = () => { state.view = btn.dataset.view; saveState(); render(); }; });
    bodyEl.querySelectorAll('[data-edit]').forEach((btn) => { btn.onclick = () => openTaskWizard(btn.dataset.edit); });
    bodyEl.querySelectorAll('[data-move]').forEach((btn) => { btn.onclick = () => updateItem(btn.dataset.move, { kanban: btn.dataset.to }); });

    bindDragAndDrop();
  }

  window.FlowTasks = {
    getTodayScheduleItems,
    getState: () => structuredClone(state)
  };

  window.FlowWorkspace?.registerWidget({
    id: 'tasks',
    title: 'Задачи и Парковка мыслей',
    defaultSpan: 3,
    defaultVisible: true,
    minHeight: 160,
    mount(container) {
      injectStyles();
      bodyEl = container;
      render();
      if (!tickTimer) tickTimer = setInterval(checkTaskAlerts, 1000);
    }
  });
})();
  // --- 4. Отрисовка представлений и Drag-and-Drop ---
  function renderViewContent(tasks) {
    if (!tasks.length) {
      return '<div class="ft-empty">Нажмите на любую мысль сверху, чтобы превратить её в стикер-задачу</div>';
    }

    if (state.view === 'stickers') {
      return `<div class="ft-stickers">${tasks.map((t) => {
        const c = getColorObj(t.color);
        const q = QUADRANTS.find((x) => x.id === t.eisenhower);
        const k = KANBAN_COLS.find((x) => x.id === t.kanban);
        const isDone = t.kanban === 'done';
        const showCd = t.dueAt && (t.alertMode === 'end' || t.alertMode === 'both') && !isDone;
        const timingLbl = fmtTaskTiming(t);
        return `
          <div class="ft-stk ${isDone ? 'is-done' : ''}" style="background:${c.bg};border-color:${c.brd}">
            <div class="ft-stk-txt">${esc(t.text)}</div>
            <div class="ft-stk-meta">
              <span class="ft-pill" style="color:${q?.accent || '#fff'}">${q?.title || ''}</span>
              <span class="ft-pill">${k?.label || ''}</span>
              ${timingLbl ? `<span class="ft-pill">${timingLbl}</span>` : ''}
              ${showCd ? `<span class="ft-pill" data-cd-id="${t.id}">⏳ ${fmtCountdown(t.dueAt)}</span>` : ''}
            </div>
            ${getHistoryBadgeHtml(t)}
            <div class="ft-stk-acts">
              <div style="display:flex;gap:3px;flex-wrap:wrap">${renderKanbanQuickBtns(t)}</div>
              <div style="display:flex;gap:3px">
                <button type="button" class="ft-mini-act" data-edit="${t.id}" title="Настроить">⚙</button>
                <button type="button" class="ft-mini-act" data-del="${t.id}" title="Удалить">✕</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'matrix') {
      return `<div class="ft-matrix">${QUADRANTS.map((q) => {
        const qTasks = tasks.filter((t) => t.eisenhower === q.id);
        return `
          <div class="ft-qbox" data-drop-ez="${q.id}" style="border-color:${q.accent}44">
            <div class="ft-qhdr" style="color:${q.accent}"><span>${q.title}</span><span>${qTasks.length}</span></div>
            <div class="ft-qlist">
              ${qTasks.map((t) => {
                const c = getColorObj(t.color);
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div style="font-weight:500;${t.kanban === 'done' ? 'text-decoration:line-through;opacity:.6' : ''}">${esc(t.text)}</div>
                  ${getHistoryBadgeHtml(t)}
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:3px">
                    <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'kanban') {
      return `<div class="ft-kanban">${KANBAN_COLS.map((col) => {
        const cTasks = tasks.filter((t) => t.kanban === col.id);
        return `
          <div class="ft-kcol" data-drop-kb="${col.id}">
            <div class="ft-khdr"><span>${col.label}</span><span style="color:var(--muted)">${cTasks.length}</span></div>
            <div class="ft-klist">
              ${cTasks.map((t) => {
                const c = getColorObj(t.color);
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div style="font-weight:500">${esc(t.text)}</div>
                  ${getHistoryBadgeHtml(t)}
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:3px">
                    <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const active = tasks.filter((t) => t.kanban !== 'done');
    const p1 = active.filter((t) => t.eisenhower === 'do');
    const p2 = active.filter((t) => t.eisenhower === 'schedule');
    const p3 = active.filter((t) => t.eisenhower === 'delegate' || t.eisenhower === 'drop');
    const poolHigh = [...p1, ...p2];
    const big1 = poolHigh.slice(0, 1);
    const med3 = poolHigh.slice(1, 4);
    const sml5 = [...poolHigh.slice(4), ...p3].slice(0, 5);

    const renderFocusSec = (title, accent, list) => `
      <div class="ft-fsec" style="border-color:${accent}44">
        <div class="ft-fhdr" style="color:${accent}"><span>${title}</span><span>${list.length}</span></div>
        ${list.length ? list.map((t) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 7px;border-radius:8px;background:rgba(255,255,255,.04)">
            <span style="font-size:11.5px">${esc(t.text)}</span>
            <div style="display:flex;gap:3px">${renderKanbanQuickBtns(t)}</div>
          </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--muted)">Свободный слот</div>'}
      </div>
    `;

    return `<div class="ft-focus">
      ${renderFocusSec('1 · Главная задача дня', '#e06c75', big1)}
      ${renderFocusSec('3 · Важные задачи', '#5b9bd5', med3)}
      ${renderFocusSec('5 · Мелкие дела', '#68b88e', sml5)}
    </div>`;
  }

  function bindDragAndDrop() {
    if (!bodyEl) return;
    bodyEl.querySelectorAll('[data-drag-task]').forEach((card) => {
      card.ondragstart = (e) => {
        e.stopPropagation();
        draggedTaskId = card.dataset.dragTask;
        card.classList.add('is-dragging-card');
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', draggedTaskId); }
      };
      card.ondragend = () => {
        draggedTaskId = null;
        card.classList.remove('is-dragging-card');
        bodyEl.querySelectorAll('.is-drop-target').forEach((z) => z.classList.remove('is-drop-target'));
      };
    });

    bodyEl.querySelectorAll('[data-drop-ez]').forEach((zone) => {
      zone.ondragover = (e) => { if (draggedTaskId) { e.preventDefault(); e.stopPropagation(); zone.classList.add('is-drop-target'); } };
      zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target'); };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault(); e.stopPropagation();
        const tid = draggedTaskId; draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { eisenhower: zone.dataset.dropEz });
      };
    });

    bodyEl.querySelectorAll('[data-drop-kb]').forEach((zone) => {
      zone.ondragover = (e) => { if (draggedTaskId) { e.preventDefault(); e.stopPropagation(); zone.classList.add('is-drop-target'); } };
      zone.ondragleave = (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target'); };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault(); e.stopPropagation();
        const tid = draggedTaskId; draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { kanban: zone.dataset.dropKb });
      };
    });
  }

  function render() {
    if (!bodyEl) return;
    const prevInp = bodyEl.querySelector('#ft-thought-inp');
    const hadFocus = document.activeElement === prevInp;
    const thoughts = state.items.filter((x) => x.isThought);
    const tasks = state.items.filter((x) => !x.isThought);

    const views = [
      ['stickers', `🗒 Стикеры (${tasks.length})`],
      ['matrix', '⊞ Матрица'],
      ['kanban', '📊 Канбан'],
      ['focus', '🎯 1–3–5']
    ];

    bodyEl.innerHTML = `
      <div class="ft-shell">
        <div class="ft-park">
          <div class="ft-search-row">
            <span style="font-size:13px">💡</span>
            <input type="text" class="ft-search-inp" id="ft-thought-inp" placeholder="Записать мысль и нажать Enter..." autocomplete="off">
            <span style="font-size:10px;color:var(--muted)">${thoughts.length} в парковке</span>
          </div>
          ${thoughts.length ? `<div class="ft-thoughts">${thoughts.map((th) => `
            <div class="ft-thought-chip" data-th-id="${th.id}" title="Нажмите, чтобы превратить в стикер">
              <span>${esc(th.text)}</span>
              <span class="ft-thought-del" data-del="${th.id}">✕</span>
            </div>
          `).join('')}</div>` : ''}
        </div>

        <div class="ft-tabs">
          ${views.map(([vid, vlbl]) => `<button type="button" class="ft-tab ${state.view === vid ? 'active' : ''}" data-view="${vid}">${vlbl}</button>`).join('')}
        </div>

        <div class="ft-board">${renderViewContent(tasks)}</div>
      </div>
    `;

    const inp = bodyEl.querySelector('#ft-thought-inp');
    if (inp) {
      inp.onkeydown = (e) => {
        if (e.key === 'Enter' && inp.value.trim()) {
          e.preventDefault();
          addThought(inp.value);
          bodyEl.querySelector('#ft-thought-inp')?.focus();
        }
      };
      if (hadFocus) inp.focus();
    }

    bodyEl.querySelectorAll('[data-th-id]').forEach((el) => { el.onclick = () => openTaskWizard(el.dataset.thId); });
    bodyEl.querySelectorAll('[data-del]').forEach((el) => { el.onclick = (e) => deleteItem(el.dataset.del, e); });
    bodyEl.querySelectorAll('[data-view]').forEach((btn) => { btn.onclick = () => { state.view = btn.dataset.view; saveState(); render(); }; });
    bodyEl.querySelectorAll('[data-edit]').forEach((btn) => { btn.onclick = () => openTaskWizard(btn.dataset.edit); });
    bodyEl.querySelectorAll('[data-move]').forEach((btn) => { btn.onclick = () => updateItem(btn.dataset.move, { kanban: btn.dataset.to }); });

    bindDragAndDrop();
  }

  window.FlowTasks = {
    getTodayScheduleItems,
    getState: () => structuredClone(state)
  };

  window.FlowWorkspace?.registerWidget({
    id: 'tasks',
    title: 'Задачи и Парковка мыслей',
    defaultSpan: 3,
    defaultVisible: true,
    minHeight: 160,
    mount(container) {
      injectStyles();
      bodyEl = container;
      render();
      if (!tickTimer) tickTimer = setInterval(checkTaskAlerts, 1000);
    }
  });
})();
