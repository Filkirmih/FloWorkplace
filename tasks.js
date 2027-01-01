/**
 * Универсальный модуль задач Flow Workplace (tasks.js) — Часть 1/2
 * Парковка мыслей -> 3 сектора важности (Главная / Важная / Простая) с раскрывающимися при наведении кольцами времени
 * -> Умная дата и время (рабочие часы / 24ч) -> Матрица + Канбан (DnD + история) -> Пирамида 1–3–5 с пошаговым добором.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_tasks_hub_v1';
  const ASSETS_BASE = (document.currentScript?.src || '').replace(/[^/]*$/, '') || './';

  // 3 типа задач: Красный (Главная), Оранжевый (Важная), Синий (Простая)
  const COLORS = [
    {
      id: 'main',
      label: 'Главная',
      sub: 'Критический фокус',
      hex: '#ef4444',
      rgb: '239, 68, 68',
      bg: 'rgba(239, 68, 68, .18)',
      brd: 'rgba(239, 68, 68, .56)'
    },
    {
      id: 'important',
      label: 'Важная',
      sub: 'Значимый результат',
      hex: '#fb923c',
      rgb: '251, 146, 60',
      bg: 'rgba(251, 146, 60, .18)',
      brd: 'rgba(251, 146, 60, .56)'
    },
    {
      id: 'simple',
      label: 'Простая',
      sub: 'Текущие и быстрые дела',
      hex: '#38bdf8',
      rgb: '56, 189, 248',
      bg: 'rgba(56, 189, 248, .17)',
      brd: 'rgba(56, 189, 248, .54)'
    }
  ];

  // Миграция прежних 6 цветов к новой тройке
  const LEGACY_COLOR_MAP = {
    coral: 'main',
    orange: 'main',
    amber: 'important',
    violet: 'important',
    blue: 'simple',
    mint: 'simple'
  };

  // Предзагрузка и декодирование PNG-стикеров один раз в память браузера
  const preloadedStickerImgs = [];
  function preloadStickerAssets() {
    if (preloadedStickerImgs.length) return;
    COLORS.forEach((c) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = `${ASSETS_BASE}sticker-${c.id}.png`;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
      preloadedStickerImgs.push(img);
    });
  }

  // 4 кольца отметок времени (появляются при наведении курсора на сектор цвета)
  const WHEEL_RINGS = [
    { id: 'none',  short: 'Без отметок',    full: 'Без временных отметок', rIn: 48,  rOut: 78,  alpha: 0.16 },
    { id: 'start', short: 'Старт',          full: 'Только время начала',   rIn: 78,  rOut: 108, alpha: 0.24 },
    { id: 'end',   short: 'Конец',          full: 'Только срок окончания', rIn: 108, rOut: 138, alpha: 0.32 },
    { id: 'both',  short: 'Старт + Конец',  full: 'Начало и окончание',    rIn: 138, rOut: 168, alpha: 0.40 }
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

  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function normalizeColorId(rawId) {
    if (COLORS.some((c) => c.id === rawId)) return rawId;
    return LEGACY_COLOR_MAP[rawId] || 'simple';
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      const todayKey = getTodayKey();
      const items = Array.isArray(raw?.items)
        ? raw.items.map((it) => ({
            ...it,
            color: normalizeColorId(it.color),
            doneAt: it.kanban === 'done' ? (Number(it.doneAt) || Number(it.createdAt) || Date.now()) : null,
            doneTier: ['main', 'important', 'simple'].includes(it.doneTier) ? it.doneTier : null
          }))
        : [];
      return {
        view: ['stickers', 'matrix', 'kanban', 'focus'].includes(raw?.view) ? raw.view : 'stickers',
        extraDate: raw?.extraDate === todayKey ? todayKey : '',
        extraCount: raw?.extraDate === todayKey ? Math.max(0, Number(raw.extraCount) || 0) : 0,
        items
      };
    } catch (e) {
      return { view: 'stickers', extraDate: '', extraCount: 0, items: [] };
    }
  }

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    window.FlowShiftWalk?.refresh?.();
  }

  function getExtraSlotsToday() {
    return state.extraDate === getTodayKey() ? Math.max(0, Number(state.extraCount) || 0) : 0;
  }

  function addOneExtraSlotToday() {
    const today = getTodayKey();
    if (state.extraDate !== today) {
      state.extraDate = today;
      state.extraCount = 1;
    } else {
      state.extraCount = (Number(state.extraCount) || 0) + 1;
    }
    saveState();
    render();
  }

  function removeOneExtraSlotToday() {
    const cur = getExtraSlotsToday();
    if (cur <= 1) {
      state.extraDate = '';
      state.extraCount = 0;
    } else {
      state.extraCount = cur - 1;
    }
    saveState();
    render();
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function getColorObj(id) {
    const norm = normalizeColorId(id);
    return COLORS.find((c) => c.id === norm) || COLORS[2];
  }

  function toIsoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function isSameDayTs(ts, refDate = new Date()) {
    if (!ts) return false;
    return new Date(ts).toDateString() === refDate.toDateString();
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
      const isToday = isSameDayTs(t.startAt);
      return '🟢 Старт: ' + (isToday ? fmtTimeOnly(t.startAt) : fmtStamp(t.startAt));
    }
    if (mode === 'end' && t.dueAt) {
      const isToday = isSameDayTs(t.dueAt);
      return '🏁 Конец: ' + (isToday ? fmtTimeOnly(t.dueAt) : fmtStamp(t.dueAt));
    }
    if (mode === 'both' && t.startAt && t.dueAt) {
      const d1 = new Date(t.startAt);
      const isToday = isSameDayTs(t.startAt);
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

  function compareTasksByTimePriority(a, b) {
    const aStart = Number(a.startAt) || 0;
    const bStart = Number(b.startAt) || 0;
    if (aStart > 0 && bStart > 0 && aStart !== bStart) return aStart - bStart;
    if (aStart > 0 && bStart === 0) return -1;
    if (aStart === 0 && bStart > 0) return 1;

    const aEnd = Number(a.dueAt) || 0;
    const bEnd = Number(b.dueAt) || 0;
    if (aEnd > 0 && bEnd > 0 && aEnd !== bEnd) return aEnd - bEnd;
    if (aEnd > 0 && bEnd === 0) return -1;
    if (aEnd === 0 && bEnd > 0) return 1;

    const aCre = Number(a.createdAt) || 0;
    const bCre = Number(b.createdAt) || 0;
    return aCre - bCre;
  }

  function getWorkScheduleCfg() {
    const sw = window.FlowShiftWalk?.getState?.();
    const startStr = typeof sw?.start === 'string' && sw.start.includes(':') ? sw.start : '09:00';
    const endStr = typeof sw?.end === 'string' && sw.end.includes(':') ? sw.end : '18:00';
    const [sh, sm] = startStr.split(':').map((n) => Number(n) || 0);
    const [eh, em] = endStr.split(':').map((n) => Number(n) || 0);
    const workDays = Array.isArray(sw?.workDays) && sw.workDays.length ? sw.workDays : [1, 2, 3, 4, 5];
    return { startH: sh, startM: sm, endH: eh, endM: em, workDays };
  }

  function getWorkHoursList() {
    const { startH, endH } = getWorkScheduleCfg();
    const hours = [];
    let cur = startH;
    const stop = endH === startH ? (startH + 9) % 24 : endH;
    for (let i = 0; i < 24; i++) {
      hours.push(cur);
      if (cur === stop) break;
      cur = (cur + 1) % 24;
    }
    return hours.length >= 2 ? hours : [9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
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

  function getNextWorkdayStartTs() {
    const { startH, startM, workDays } = getWorkScheduleCfg();
    const d = new Date();
    for (let step = 1; step <= 7; step++) {
      const probe = new Date(d);
      probe.setDate(d.getDate() + step);
      if (workDays.includes(probe.getDay())) {
        probe.setHours(startH, startM, 0, 0);
        return probe.getTime();
      }
    }
    const fallback = new Date(d);
    fallback.setDate(d.getDate() + 1);
    fallback.setHours(startH, startM, 0, 0);
    return fallback.getTime();
  }

  function computePyramidPlan(tasks) {
    let extraBudget = getExtraSlotsToday();
    const doneToday = tasks.filter((t) => t.kanban === 'done' && isSameDayTs(t.doneAt));
    const activePool = tasks.filter((t) => t.kanban !== 'done');

    const usedIds = new Set();
    const takeFromPool = (colorId, limit) => {
      if (limit <= 0) return [];
      const candidates = activePool
        .filter((t) => !usedIds.has(t.id) && normalizeColorId(t.color) === colorId)
        .sort(compareTasksByTimePriority);
      const picked = candidates.slice(0, limit);
      picked.forEach((t) => usedIds.add(t.id));
      return picked;
    };

    const rawDoneMain = doneToday.filter((t) => (t.doneTier || normalizeColorId(t.color)) === 'main').slice(0, 1);
    const rawDoneImp  = doneToday.filter((t) => (t.doneTier || normalizeColorId(t.color)) === 'important').slice(0, 3);
    const rawDoneSim  = doneToday.filter((t) => (t.doneTier || normalizeColorId(t.color)) === 'simple').slice(0, 5);

    const activeMainAll = activePool.filter((t) => normalizeColorId(t.color) === 'main').sort(compareTasksByTimePriority);

    let tier1 = [...rawDoneMain];
    let tier3 = [...rawDoneImp];
    let tier5 = [...rawDoneSim];
    let displacedByMain = false;

    if (rawDoneMain.length === 1 && normalizeColorId(rawDoneMain[0].color) !== 'main' && activeMainAll.length > 0) {
      const newMain = activeMainAll[0];
      usedIds.add(newMain.id);
      tier1 = [newMain];
      displacedByMain = true;
    }

    const replaceDoneIfBudget = (tierArr, allowedColors) => {
      for (let i = tierArr.length - 1; i >= 0 && extraBudget > 0; i--) {
        if (tierArr[i].kanban !== 'done') continue;
        let replacement = null;
        for (const col of allowedColors) {
          const found = takeFromPool(col, 1);
          if (found.length) { replacement = found[0]; break; }
        }
        if (replacement) {
          tierArr[i] = replacement;
          extraBudget -= 1;
        }
      }
    };

    replaceDoneIfBudget(tier1, ['main', 'important', 'simple']);
    if (tier1.length < 1) {
      tier1.push(...takeFromPool('main', 1));
      if (tier1.length < 1) tier1.push(...takeFromPool('important', 1));
      if (tier1.length < 1) tier1.push(...takeFromPool('simple', 1));
    }

    const maxTier3 = displacedByMain ? 2 : 3;
    replaceDoneIfBudget(tier3, extraBudget > 0 ? ['important', 'main', 'simple'] : ['important', 'simple']);
    if (tier3.length < maxTier3) {
      tier3.push(...takeFromPool('important', maxTier3 - tier3.length));
      if (tier3.length < maxTier3) {
        tier3.push(...takeFromPool('simple', maxTier3 - tier3.length));
      }
      while (tier3.length < maxTier3 && extraBudget > 0) {
        const downMain = takeFromPool('main', 1);
        if (!downMain.length) break;
        tier3.push(downMain[0]);
        extraBudget -= 1;
      }
    }

    replaceDoneIfBudget(tier5, extraBudget > 0 ? ['simple', 'important', 'main'] : ['simple']);
    if (tier5.length < 5) {
      tier5.push(...takeFromPool('simple', 5 - tier5.length));
      while (tier5.length < 5 && extraBudget > 0) {
        const downImp = takeFromPool('important', 1);
        const downAny = downImp.length ? downImp : takeFromPool('main', 1);
        if (!downAny.length) break;
        tier5.push(downAny[0]);
        extraBudget -= 1;
      }
    }

    const extraTier = [];
    while (extraBudget > 0) {
      const nextExtra = takeFromPool('main', 1)[0] || takeFromPool('important', 1)[0] || takeFromPool('simple', 1)[0];
      if (!nextExtra) break;
      extraTier.push(nextExtra);
      extraBudget -= 1;
    }

    const overflow = activePool
      .filter((t) => !usedIds.has(t.id))
      .sort(compareTasksByTimePriority);

    return {
      tier1,
      tier3,
      tier5,
      extraTier,
      overflow,
      extraAddedCount: getExtraSlotsToday(),
      doneTodayCount: doneToday.length
    };
  }
  // --- Часть 2/3: История, стили (жёсткая геометрия PNG) и оповещения ---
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

  function renderKanbanQuickBtns(item, pyramidTier = null) {
    const tierAttr = pyramidTier ? ` data-pyr-tier="${pyramidTier}"` : '';
    if (item.kanban === 'plan') {
      return `
        <button type="button" class="ft-mini-act prim" data-move="${item.id}" data-to="work"${tierAttr}>⚡ В работу</button>
        <button type="button" class="ft-mini-act warn" data-move="${item.id}" data-to="review"${tierAttr} title="Передать на согласование / ждать ответ">💬 Соглас.</button>
      `;
    }
    if (item.kanban === 'work') {
      return `
        <button type="button" class="ft-mini-act warn" data-move="${item.id}" data-to="review"${tierAttr} title="Передать на согласование / ждать ответ">💬 Соглас.</button>
        <button type="button" class="ft-mini-act rest" data-move="${item.id}" data-to="done"${tierAttr}>✓ Готово</button>
      `;
    }
    if (item.kanban === 'review') {
      return `
        <button type="button" class="ft-mini-act prim" data-move="${item.id}" data-to="work"${tierAttr} title="Вернуть в работу с фиксацией времени">← В работу</button>
        <button type="button" class="ft-mini-act rest" data-move="${item.id}" data-to="done"${tierAttr}>✓ Готово</button>
      `;
    }
    return `<button type="button" class="ft-mini-act" data-move="${item.id}" data-to="work"${tierAttr}>↺ В работу</button>`;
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

      /* Жёсткая геометрия PNG-стикеров 184x184 без сжатия и вылезания плашек */
      .fw-widget[data-widget-id="tasks"] .ft-stickers {
        display: grid !important;
        grid-template-columns: repeat(auto-fill, 184px) !important;
        justify-content: start !important;
        gap: 16px 14px !important;
        padding: 8px 6px 14px !important;
        align-content: start !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk {
        position: relative !important;
        box-sizing: border-box !important;
        width: 184px !important;
        min-width: 184px !important;
        max-width: 184px !important;
        height: 184px !important;
        min-height: 184px !important;
        max-height: 184px !important;
        aspect-ratio: 1 / 1 !important;
        padding: 36px 16px 15px 22px !important;
        display: flex !important;
        flex-direction: column !important;
        justify-content: space-between !important;
        gap: 4px !important;
        text-align: left !important;
        overflow: hidden !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk-bg {
        position: absolute !important;
        inset: 0 !important;
        width: 184px !important;
        height: 184px !important;
        min-width: 184px !important;
        max-width: 184px !important;
        min-height: 184px !important;
        max-height: 184px !important;
        background-position: center center !important;
        background-size: 184px 184px !important;
        background-repeat: no-repeat !important;
        margin: 0 !important;
        padding: 0 !important;
        pointer-events: none !important;
        z-index: 0 !important;
        transform-origin: 54% 12% !important;
        filter: drop-shadow(0 8px 10px rgba(0, 0, 0, .48)) !important;
        transition: transform .28s ease !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk-bg.is-color-main {
        background-image: url('${ASSETS_BASE}sticker-main.png') !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk-bg.is-color-important {
        background-image: url('${ASSETS_BASE}sticker-important.png') !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk-bg.is-color-simple {
        background-image: url('${ASSETS_BASE}sticker-simple.png') !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk:hover .ft-stk-bg {
        transform: rotate(1.15deg) !important;
      }
      .ft-stk.is-done .ft-stk-bg {
        opacity: .68;
        filter: grayscale(.75) brightness(.85) drop-shadow(0 6px 8px rgba(0, 0, 0, .4));
      }

      .ft-stk-body {
        position: relative;
        z-index: 2;
        flex: 1 1 auto;
        min-width: 0;
        max-width: 100%;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        padding-right: 2px;
      }
      .ft-stk-txt {
        font-size: 11px;
        font-weight: 700;
        line-height: 1.24;
        word-break: break-word;
        overflow-wrap: anywhere;
        color: #ffffff;
        text-shadow: 0 1px 2px rgba(0, 0, 0, .58);
      }
      .ft-stk.is-done .ft-stk-txt {
        text-decoration: line-through;
        opacity: .78;
      }
      .ft-stk-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 3px;
        align-items: center;
        margin-top: 4px;
        max-width: 100%;
      }
      .ft-stk .ft-pill {
        font-size: 8.5px;
        font-weight: 700;
        padding: 1px 4px;
        border-radius: 3px;
        background: rgba(255, 255, 255, .92);
        border: 1px solid rgba(0, 0, 0, .2);
        color: #121720;
        line-height: 1.2;
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 1px 2px rgba(0, 0, 0, .14);
      }
      .ft-stk:hover .ft-pill {
        background: #ffffff;
        box-shadow: 0 3px 6px rgba(0, 0, 0, .28);
      }
      .ft-stk .ft-hist-badge {
        display: inline-block;
        max-width: 100%;
        font-size: 8.2px;
        font-weight: 600;
        color: #ffffff;
        background: rgba(0, 0, 0, .32);
        padding: 1px 4px;
        border-radius: 3px;
        border: 1px dashed rgba(255, 255, 255, .36);
        margin-top: 3px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: help;
      }
      .ft-stk .ft-hist-badge.is-rework {
        background: rgba(180, 83, 9, .68);
        border-color: rgba(253, 230, 138, .6);
      }

      .ft-stk-acts {
        position: relative;
        z-index: 2;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 3px;
        padding-top: 3px;
        margin-left: 28px;
        border-top: 1px dashed rgba(255, 255, 255, .44);
        flex-wrap: nowrap;
      }
      .ft-stk .ft-mini-act {
        height: 18px;
        padding: 0 5px;
        font-size: 9px;
        font-weight: 700;
        border-radius: 4px;
        background: rgba(255, 255, 255, .92);
        border: 1px solid rgba(0, 0, 0, .24);
        color: #12161f;
        line-height: 1;
        white-space: nowrap;
        box-shadow: 0 1px 2px rgba(0, 0, 0, .16);
      }
      .ft-stk:hover .ft-mini-act {
        background: #ffffff;
        box-shadow: 0 3px 6px rgba(0, 0, 0, .30);
      }
      .ft-stk .ft-mini-act:hover {
        background: #eef5fc;
      }
      /* Общие стили для Канбана, Матрицы и Пирамиды */
      .ft-kcard.is-done {
        opacity: .56;
        background: rgba(255, 255, 255, .035) !important;
        border-color: rgba(255, 255, 255, .14) !important;
        filter: grayscale(.85);
      }
      .ft-kcard.is-done .ft-kcard-title { text-decoration: line-through; color: var(--muted); }
      .ft-pill { padding: 1px 5px; border-radius: 5px; background: rgba(0, 0, 0, .36); border: 1px solid rgba(255, 255, 255, .08); line-height: 1.25; }
      .ft-hist-badge {
        display: inline-block; font-size: 9.5px; color: #b8c2d4; background: rgba(0, 0, 0, .28);
        padding: 1px 5px; border-radius: 5px; border: 1px solid rgba(255, 255, 255, .07); cursor: help;
      }
      .ft-hist-badge.is-rework { color: #fde68a; border-color: rgba(229, 192, 91, .35); }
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

      /* Пирамида 1 - 3 - 5 */
      .ft-pyramid { display: flex; flex-direction: column; gap: 9px; padding: 2px 0 6px; }
      .ft-pyr-toolbar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 5px 9px; border-radius: 10px; background: rgba(10, 14, 22, .52);
        border: 1px solid var(--brd); font-size: 11px; color: var(--muted);
      }
      .ft-pyr-tier {
        display: flex; flex-direction: column; gap: 5px;
        padding: 7px 9px; border-radius: 12px;
        background: rgba(10, 14, 22, .44); border: 1px solid var(--brd);
      }
      .ft-pyr-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 700; }
      .ft-pyr-row-1 { display: grid; grid-template-columns: minmax(220px, 420px); justify-content: center; }
      .ft-pyr-row-3 { display: grid; grid-template-columns: repeat(3, minmax(150px, 1fr)); gap: 6px; }
      .ft-pyr-row-5 { display: grid; grid-template-columns: repeat(5, minmax(125px, 1fr)); gap: 6px; }
      @media (max-width: 960px) { .ft-pyr-row-5 { grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); } }
      @media (max-width: 640px) { .ft-pyr-row-3 { grid-template-columns: 1fr; } }
      .ft-pyr-slot-empty {
        min-height: 54px; border-radius: 8px; border: 1px dashed rgba(255, 255, 255, .1);
        background: rgba(255, 255, 255, .015); display: flex; align-items: center;
        justify-content: center; font-size: 10px; color: var(--muted); opacity: .72;
      }

      /* Модальный мастер */
      .ft-wiz-bg { position: fixed; inset: 0; z-index: 98000; background: rgba(6, 9, 15, .76); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 14px; }
      .ft-wiz-card {
        width: 100%; max-width: 450px; background: var(--card); backdrop-filter: blur(22px) saturate(140%);
        border: 1px solid var(--brd); border-radius: 22px; padding: 16px;
        box-shadow: 0 24px 60px rgba(0, 0, 0, .85), inset 0 1px 0 rgba(255, 255, 255, .1);
        display: flex; flex-direction: column; gap: 10px; color: var(--text); text-align: center;
      }
      .ft-wiz-hdr { display: flex; justify-content: space-between; align-items: center; padding-bottom: 6px; border-bottom: 1px solid rgba(255, 255, 255, .06); }
      .ft-wiz-task-pill { padding: 6px 12px; border-radius: 12px; background: rgba(10, 14, 22, .52); border: 1px solid var(--brd); font-size: 12.5px; font-weight: 600; }

      .ft-wheel-box { width: 368px; height: 368px; margin: 0 auto; user-select: none; }
      .ft-wheel-svg { width: 100%; height: 100%; overflow: visible; }
      .ft-sector-base { cursor: pointer; transition: filter .16s ease; }
      .ft-sector-group:hover .ft-sector-base { filter: brightness(1.18); }
      .ft-sector-rings { opacity: 0; pointer-events: none; transition: opacity .18s ease; }
      .ft-sector-group.is-hovered .ft-sector-rings { opacity: 1; pointer-events: auto; }
      .ft-sector-group.is-hovered .ft-sector-summary { opacity: 0; }
      .ft-sector-summary { pointer-events: none; transition: opacity .15s ease; }
      .ft-cell-arc { cursor: pointer; transition: filter .12s ease, stroke-width .12s ease; }
      .ft-cell-arc:hover { filter: brightness(1.38); stroke: #ffffff; stroke-width: 1.8; }
      .ft-cell-lbl { pointer-events: none; font-size: 9.2px; font-weight: 600; fill: #f1f6fc; text-anchor: middle; dominant-baseline: central; }
      .ft-rim-lbl { pointer-events: none; font-size: 12px; font-weight: 700; text-anchor: middle; dominant-baseline: central; }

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
      color: 'simple',
      alertMode: 'none',
      startAt: null,
      dueAt: null,
      notified: false,
      eisenhower: 'do',
      kanban: 'plan',
      doneAt: null,
      doneTier: null,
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

  function updateItem(id, patch, meta = {}) {
    const it = state.items.find((x) => x.id === id);
    if (!it) return;
    if (!Array.isArray(it.history)) it.history = [];
    if (patch.kanban && (patch.kanban !== it.kanban || it.isThought)) {
      const prevStatus = it.isThought ? null : it.kanban;
      it.history.push(buildHistoryEntry(patch.kanban, prevStatus));
      if (patch.kanban === 'done') {
        patch.doneAt = Date.now();
        patch.doneTier = meta.pyramidTier || normalizeColorId(patch.color || it.color);
      } else {
        patch.doneAt = null;
        patch.doneTier = null;
      }
    }
    if (patch.color) patch.color = normalizeColorId(patch.color);
    Object.assign(it, patch);
    saveState();
    render();
  }

  function deferOverflowToNextWorkday(overflowIds) {
    if (!Array.isArray(overflowIds) || !overflowIds.length) return;
    const nextStart = getNextWorkdayStartTs();
    overflowIds.forEach((id) => {
      const it = state.items.find((x) => x.id === id);
      if (!it) return;
      const dur = (it.startAt && it.dueAt && it.dueAt > it.startAt) ? (it.dueAt - it.startAt) : 3600000;
      if (it.alertMode === 'start') {
        it.startAt = nextStart;
      } else if (it.alertMode === 'end') {
        it.dueAt = nextStart;
      } else if (it.alertMode === 'both') {
        it.startAt = nextStart;
        it.dueAt = nextStart + dur;
      } else {
        it.alertMode = 'start';
        it.startAt = nextStart;
      }
      it.notified = false;
      if (!Array.isArray(it.history)) it.history = [];
      it.history.push({ status: it.kanban, at: Date.now(), note: 'Перенос на след. день' });
    });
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
        const cLabel = getColorObj(it.color).label;
        const kLabel = KANBAN_COLS.find((k) => k.id === it.kanban)?.label || '';
        const rangeInfo = (it.startAt && it.dueAt) ? ` (${fmtTimeOnly(it.startAt)}–${fmtTimeOnly(it.dueAt)})` : '';
        return { id: it.id, time, title: it.text, desc: `${cLabel}${rangeInfo} · ${kLabel}` };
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
    if (bodyEl && (state.view === 'stickers' || state.view === 'focus')) {
      bodyEl.querySelectorAll('[data-cd-id]').forEach((el) => {
        const it = state.items.find((x) => x.id === el.dataset.cdId);
        if (it && it.dueAt) el.textContent = '⏳ ' + fmtCountdown(it.dueAt);
      });
    }
  }
