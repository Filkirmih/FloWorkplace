/**
 * Универсальный модуль задач Flow Workplace (tasks.js) — Часть 1/3
 * Парковка мыслей -> 3 сектора важности (Главная / Важная / Простая) с раскрывающимися при наведении кольцами времени
 * -> Умная дата и время (рабочие часы / 24ч) -> Матрица + Канбан (DnD + история) -> Пирамида 1–3–5 с пошаговым добором.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_tasks_hub_v1';
  const ASSETS_BASE = (document.currentScript?.src || '').replace(/[^/]*$/, '') || './';

  // 3 типа задач: Красный (Главная), Голубой (Важная), Жёлтый (Простая)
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
      hex: '#38bdf8',
      rgb: '56, 189, 248',
      bg: 'rgba(56, 189, 248, .18)',
      brd: 'rgba(56, 189, 248, .56)'
    },
    {
      id: 'simple',
      label: 'Простая',
      sub: 'Текущие и быстрые дела',
      hex: '#facc15',
      rgb: '250, 204, 21',
      bg: 'rgba(250, 204, 21, .17)',
      brd: 'rgba(250, 204, 21, .54)'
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

  // Предзагрузка и декодирование PNG-стикеров в память браузера (1 раз при старте)
  const preloadedStickers = [];
  const stickerDataUrls = {};
  let stickersLoaded = false;

  function cropPngTransparentMargins(img) {
    const w = img.naturalWidth || 184;
    const h = img.naturalHeight || 184;
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);

    const d = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] > 25) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX <= minX || maxY <= minY) return cv.toDataURL('image/png');

    const cw = maxX - minX + 1;
    const ch = maxY - minY + 1;
    const out = document.createElement('canvas');
    out.width = 368;
    out.height = 368;
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(cv, minX, minY, cw, ch, 0, 0, 368, 368);
    return out.toDataURL('image/png');
  }

  function preloadStickerAssets() {
    if (stickersLoaded) return;
    stickersLoaded = true;
    COLORS.forEach((c) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const cleanUrl = cropPngTransparentMargins(img);
          stickerDataUrls[c.id] = cleanUrl;
          bodyEl?.querySelectorAll(`.ft-stk-bg[data-stk-col="${c.id}"]`).forEach((el) => {
            el.src = cleanUrl;
          });
        } catch (e) {}
      };
      img.src = `${ASSETS_BASE}sticker-${c.id}.png`;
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

      /* Эталонная вёрстка стикеров 1-в-1 из пробника */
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
        width: 184px !important;
        height: 184px !important;
        min-height: 184px !important;
        max-height: 184px !important;
        padding: 36px 18px 16px 26px !important;
        display: flex !important;
        flex-direction: column !important;
        justify-content: space-between !important;
        gap: 4px !important;
        text-align: left !important;
        overflow: visible !important;
        background: transparent !important;
        border: none !important;
        box-shadow: none !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk-bg {
        position: absolute !important;
        inset: 0 !important;
        width: 100% !important;
        height: 100% !important;
        object-fit: fill !important;
        margin: 0 !important;
        padding: 0 !important;
        pointer-events: none !important;
        z-index: 0 !important;
        transform-origin: 54% 12% !important;
        will-change: transform !important;
        filter: drop-shadow(0 14px 18px rgba(0, 0, 0, .62)) drop-shadow(0 4px 6px rgba(0, 0, 0, .42)) !important;
        transition: transform .35s cubic-bezier(.22, .68, 0, 1.2), filter .28s ease !important;
      }
      .fw-widget[data-widget-id="tasks"] .ft-stk:hover .ft-stk-bg {
        transform: rotate(1.15deg) !important;
        filter: drop-shadow(0 18px 22px rgba(0, 0, 0, .72)) drop-shadow(0 6px 9px rgba(0, 0, 0, .45)) !important;
      }
      .ft-stk.is-done .ft-stk-bg {
        opacity: .68;
        filter: grayscale(.75) brightness(.85) drop-shadow(0 6px 8px rgba(0, 0, 0, .4));
      }

      .ft-stk-body {
        position: relative;
        z-index: 2;
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overflow-x: hidden;
        padding-right: 2px;
        contain: layout style;
      }
      .ft-stk-acts {
        position: relative;
        z-index: 2;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 4px;
        padding-top: 4px;
        margin-left: 34px;
        border-top: 1px dashed rgba(255, 255, 255, .44);
        flex-wrap: nowrap;
        contain: layout style;
      }
      .ft-stk-txt {
        font-size: 11.5px;
        font-weight: 700;
        line-height: 1.26;
        word-break: break-word;
        color: #ffffff;
        text-shadow: 0 1px 2px rgba(0, 0, 0, .52);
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
        margin-top: 5px;
      }
      .ft-stk .ft-pill {
        font-size: 8.8px;
        font-weight: 700;
        padding: 1px 4px;
        border-radius: 3px;
        background: rgba(255, 255, 255, .92);
        border: 1px solid rgba(0, 0, 0, .2);
        color: #121720;
        line-height: 1.2;
        box-shadow: 0 1px 2px rgba(0, 0, 0, .14);
        transition: background .2s ease, box-shadow .22s ease;
      }
      .ft-stk:hover .ft-pill {
        background: #ffffff;
        box-shadow: 0 3px 6px rgba(0, 0, 0, .28), 0 1px 2px rgba(0, 0, 0, .18);
      }
      .ft-stk .ft-hist-badge {
        display: inline-block;
        font-size: 8.5px;
        font-weight: 600;
        color: #ffffff;
        background: rgba(0, 0, 0, .26);
        padding: 1px 4px;
        border-radius: 3px;
        border: 1px dashed rgba(255, 255, 255, .36);
        margin-top: 3px;
        cursor: help;
      }
      .ft-stk .ft-hist-badge.is-rework {
        background: rgba(180, 83, 9, .65);
        border-color: rgba(253, 230, 138, .6);
      }

      .ft-stk-acts {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 4px;
        padding-top: 4px;
        margin-left: 34px;
        border-top: 1px dashed rgba(255, 255, 255, .44);
        flex-wrap: wrap;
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
        transition: background .18s ease, box-shadow .22s ease;
      }
      .ft-stk:hover .ft-mini-act {
        background: #ffffff;
        box-shadow: 0 3px 6px rgba(0, 0, 0, .30), 0 1px 2px rgba(0, 0, 0, .18);
      }
      .ft-stk .ft-mini-act:hover {
        background: #eef5fc;
        box-shadow: 0 4px 8px rgba(0, 0, 0, .36), 0 1px 3px rgba(0, 0, 0, .22);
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
      text: item.text,
      color: normalizeColorId(item.color),
      alertMode: item.alertMode || 'none',
      startAt: defaultStart,
      dueAt: defaultEnd,
      rangeTarget: 'start',
      clockMode: 'h',
      fullDayDial: false
    };

    wizardEl = document.createElement('div');
    wizardEl.className = 'ft-wiz-bg';
    wizardEl.onclick = (e) => { if (e.target === wizardEl) closeWizard(); };
    document.body.appendChild(wizardEl);

    const renderStep = () => {
      if (!wizardEl) return;
      const colObj = getColorObj(draft.color);

      if (draft.step === 1) {
        const cx = 184, cy = 184;
        let sectorsSvg = '';

        COLORS.forEach((c, cIdx) => {
          const a0 = cIdx * 120 + 2.0;
          const a1 = (cIdx + 1) * 120 - 2.0;
          const aMid = (a0 + a1) * 0.5;
          const isSelectedColor = c.id === draft.color;

          const fullSectorPath = sectorArcPath(cx, cy, 48, 168, a0, a1);
          const sumPt = polarPoint(cx, cy, 112, aMid);

          let ringsHtml = '';
          WHEEL_RINGS.forEach((ring) => {
            const d = sectorArcPath(cx, cy, ring.rIn, ring.rOut, a0, a1);
            const rMid = (ring.rIn + ring.rOut) * 0.5;
            const lblPt = polarPoint(cx, cy, rMid, aMid);
            const isSelCell = isSelectedColor && ring.id === draft.alertMode;

            ringsHtml += `
              <g data-pick-col="${c.id}" data-pick-ring="${ring.id}" data-ring-full="${ring.full}">
                <path class="ft-cell-arc" d="${d}"
                  fill="rgba(${c.rgb}, ${ring.alpha})"
                  stroke="${isSelCell ? '#ffffff' : `rgba(${c.rgb}, 0.65)`}"
                  stroke-width="${isSelCell ? 2 : 1.1}"></path>
                <text x="${lblPt.x.toFixed(1)}" y="${lblPt.y.toFixed(1)}" class="ft-cell-lbl">${ring.short}</text>
              </g>
            `;
          });

          sectorsSvg += `
            <g class="ft-sector-group" data-sector-color="${c.id}">
              <path class="ft-sector-base" d="${fullSectorPath}"
                fill="rgba(${c.rgb}, ${isSelectedColor ? 0.28 : 0.18})"
                stroke="${isSelectedColor ? c.hex : `rgba(${c.rgb}, 0.62)`}"
                stroke-width="${isSelectedColor ? 2.2 : 1.4}"></path>
              <g class="ft-sector-summary">
                <text x="${sumPt.x.toFixed(1)}" y="${(sumPt.y - 7).toFixed(1)}" class="ft-rim-lbl" style="fill:${c.hex}">${c.label}</text>
                <text x="${sumPt.x.toFixed(1)}" y="${(sumPt.y + 8).toFixed(1)}" class="ft-cell-lbl" style="fill:#cbd5e1;font-size:8.5px">${c.sub}</text>
              </g>
              <g class="ft-sector-rings">${ringsHtml}</g>
            </g>
          `;
        });

        const curRingObj = WHEEL_RINGS.find((r) => r.id === draft.alertMode) || WHEEL_RINGS[0];

        wizardEl.innerHTML = `
          <div class="ft-wiz-card">
            <div class="ft-wiz-hdr">
              <span class="fw-badge" style="background:rgba(91,155,213,.16);color:#9ac6ee">Шаг 1/3 · Тип задачи и отметка времени</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <input type="text" id="ft-w-text" class="ft-wiz-task-pill" value="${esc(draft.text)}" placeholder="Текст задачи..." style="width:100%;text-align:center;outline:none;border-color:${colObj.brd};color:${colObj.hex}" />
            <div class="ft-wheel-box">
              <svg class="ft-wheel-svg" viewBox="0 0 368 368">
                ${sectorsSvg}
                <circle cx="${cx}" cy="${cy}" r="43" fill="rgba(10,14,22,.95)" stroke="${colObj.brd}" stroke-width="1.6"></circle>
                <text id="ft-c-col" x="${cx}" y="${cy - 6}" class="ft-cell-lbl" style="font-size:11px;fill:${colObj.hex}">${colObj.label}</text>
                <text id="ft-c-mod" x="${cx}" y="${cy + 9}" class="ft-cell-lbl" style="font-size:8.5px;fill:#9aa1b0">${curRingObj.short}</text>
              </svg>
            </div>
            <div id="ft-wheel-hint" style="font-size:11px;color:var(--muted)">
              Наведите на цвет задачи, чтобы выбрать отметку времени
            </div>
          </div>
        `;

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        const cColEl = wizardEl.querySelector('#ft-c-col');
        const cModEl = wizardEl.querySelector('#ft-c-mod');
        const hintEl = wizardEl.querySelector('#ft-wheel-hint');
        const textInp = wizardEl.querySelector('#ft-w-text');

        if (textInp) {
          textInp.oninput = (e) => {
            draft.text = e.target.value;
          };
        }

        wizardEl.querySelectorAll('.ft-sector-group').forEach((grp) => {
          const activateHover = () => {
            wizardEl.querySelectorAll('.ft-sector-group').forEach((g) => g.classList.remove('is-hovered'));
            grp.classList.add('is-hovered');
            const cObj = getColorObj(grp.dataset.sectorColor);
            if (cColEl) { cColEl.textContent = cObj.label; cColEl.style.fill = cObj.hex; }
            if (textInp) { textInp.style.borderColor = cObj.brd; textInp.style.color = cObj.hex; }
          };
          grp.onmouseenter = activateHover;
          grp.onclick = (e) => {
            if (!grp.classList.contains('is-hovered')) {
              e.stopPropagation();
              activateHover();
            }
          };
        });

        wizardEl.querySelectorAll('[data-pick-col]').forEach((cell) => {
          cell.onmouseenter = () => {
            const cObj = getColorObj(cell.dataset.pickCol);
            const rShort = WHEEL_RINGS.find((r) => r.id === cell.dataset.pickRing)?.short || '';
            if (cColEl) { cColEl.textContent = cObj.label; cColEl.style.fill = cObj.hex; }
            if (cModEl) cModEl.textContent = rShort;
            if (textInp) { textInp.style.borderColor = cObj.brd; textInp.style.color = cObj.hex; }
            if (hintEl) hintEl.innerHTML = `Выбор: <strong style="color:${cObj.hex}">${cObj.label}</strong> · ${cell.dataset.ringFull}`;
          };
          cell.onclick = (e) => {
            e.stopPropagation();
            draft.color = cell.dataset.pickCol;
            draft.alertMode = cell.dataset.pickRing;
            draft.rangeTarget = 'start';
            draft.clockMode = 'h';
            draft.step = draft.alertMode === 'none' ? 3 : 2;
            renderStep();
          };
        });
      }else if (draft.step === 2) {
        const isBoth = draft.alertMode === 'both';
        const activeTs = isBoth
          ? (draft.rangeTarget === 'start' ? draft.startAt : draft.dueAt)
          : (draft.alertMode === 'start' ? draft.startAt : draft.dueAt);

        const dObj = new Date(activeTs);
        let selH = dObj.getHours();
        let selM = dObj.getMinutes();
        const dateStr = toIsoDate(dObj);
        const workHours = getWorkHoursList();

        if (!workHours.includes(selH) && !draft.fullDayDial) {
          selH = workHours[0];
        }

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
            <div id="ft-cp-dial" style="position:relative;width:210px;height:210px;margin:0 auto;border-radius:50%;background:rgba(10,14,22,.56);border:1px solid rgba(255,255,255,.14);touch-action:none;cursor:pointer"></div>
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

          const cx = 105, cy = 105;
          let deg = 0;
          let len = 80;

          if (draft.clockMode === 'h' && !draft.fullDayDial) {
            const idx = Math.max(0, workHours.indexOf(selH));
            deg = (idx / workHours.length) * 360;
            len = 80;
          } else if (draft.clockMode === 'h' && draft.fullDayDial) {
            const isInner = selH === 0 || selH > 12;
            deg = (selH % 12) * 30;
            len = isInner ? 56 : 82;
          } else {
            deg = selM * 6;
            len = 80;
          }

          const tip = polarPoint(cx, cy, len, deg);
          let html = `
            <div style="position:absolute;left:50%;bottom:50%;width:2px;height:${len}px;background:var(--work);transform-origin:bottom center;transform:translateX(-50%) rotate(${deg}deg);pointer-events:none"></div>
            <div style="position:absolute;left:${tip.x}px;top:${tip.y}px;width:26px;height:26px;border-radius:50%;background:rgba(91,155,213,.32);border:1.5px solid var(--work);transform:translate(-50%,-50%);pointer-events:none"></div>
          `;

          if (draft.clockMode === 'h' && !draft.fullDayDial) {
            workHours.forEach((hr, idx) => {
              const a = ((idx / workHours.length) * 360 - 90) * Math.PI / 180;
              const x = cx + Math.cos(a) * 80;
              const y = cy + Math.sin(a) * 80;
              const act = selH === hr;
              html += `<div style="position:absolute;left:${x}px;top:${y}px;transform:translate(-50%,-50%);font-size:12px;font-weight:${act ? 700 : 500};color:${act ? '#fff' : 'var(--text)'};pointer-events:none">${String(hr).padStart(2, '0')}</div>`;
            });
          } else if (draft.clockMode === 'h' && draft.fullDayDial) {
            for (let i = 1; i <= 12; i++) {
              const a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${cx + Math.cos(a) * 82}px;top:${cy + Math.sin(a) * 82}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selH === i ? 700 : 400};color:${selH === i ? '#fff' : 'var(--text)'};pointer-events:none">${i}</div>`;
            }
            for (let i = 0; i < 12; i++) {
              const v = i === 0 ? 0 : i + 12, a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${cx + Math.cos(a) * 56}px;top:${cy + Math.sin(a) * 56}px;transform:translate(-50%,-50%);font-size:9.5px;font-weight:${selH === v ? 700 : 400};color:${selH === v ? '#fff' : 'var(--muted)'};pointer-events:none">${String(v).padStart(2, '0')}</div>`;
            }
          } else {
            for (let i = 0; i < 60; i += 5) {
              const a = (i * 6 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${cx + Math.cos(a) * 80}px;top:${cy + Math.sin(a) * 80}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selM === i ? 700 : 400};color:${selM === i ? '#fff' : 'var(--text)'};pointer-events:none">${String(i).padStart(2, '0')}</div>`;
            }
          }

          html += `
            <button type="button" id="ft-dial-mode-btn" style="position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:64px;height:64px;border-radius:50%;background:rgba(13,18,28,.95);border:1px solid rgba(91,155,213,.55);color:#9ac6ee;font-size:9.5px;font-weight:700;line-height:1.15;padding:4px;z-index:5;box-shadow:0 4px 14px rgba(0,0,0,.6)">
              ${draft.fullDayDial ? 'Рабочие<br>часы' : 'Полный<br>день'}
            </button>
          `;

          dial.innerHTML = html;
          const modeBtn = dial.querySelector('#ft-dial-mode-btn');
          if (modeBtn) {
            modeBtn.onclick = (ev) => {
              ev.stopPropagation();
              draft.fullDayDial = !draft.fullDayDial;
              draft.clockMode = 'h';
              if (!draft.fullDayDial && !workHours.includes(selH)) selH = workHours[0];
              drawDial();
            };
          }
          renderDayAgenda();
        };

        const calcPointerTime = (clientX, clientY) => {
          const r = dial.getBoundingClientRect();
          const dx = clientX - (r.left + r.width / 2);
          const dy = clientY - (r.top + r.height / 2);
          const dist = Math.hypot(dx, dy);
          if (dist < 34) return false;
          let deg = (Math.atan2(dy, dx) * 180 / Math.PI) + 90;
          if (deg < 0) deg += 360;
          if (draft.clockMode === 'h' && !draft.fullDayDial) {
            const idx = Math.round((deg / 360) * workHours.length) % workHours.length;
            selH = workHours[idx];
          } else if (draft.clockMode === 'h' && draft.fullDayDial) {
            const idx = Math.round(deg / 30) % 12;
            selH = dist < 68 ? (idx === 0 ? 0 : idx + 12) : (idx === 0 ? 12 : idx);
          } else {
            selM = Math.round(deg / 6) % 60;
          }
          return true;
        };

        dial.onpointermove = (e) => { if (calcPointerTime(e.clientX, e.clientY)) drawDial(); };
        dial.onclick = (e) => {
          if (e.target.closest('#ft-dial-mode-btn')) return;
          if (!calcPointerTime(e.clientX, e.clientY)) return;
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
            if (!workHours.includes(selH)) draft.fullDayDial = true;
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
              text: draft.text.trim() || item.text,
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
  function renderKanbanStyleCard(t, draggable = true, pyramidTier = null) {
    const c = getColorObj(t.color);
    const kObj = KANBAN_COLS.find((x) => x.id === t.kanban);
    const timingLbl = fmtTaskTiming(t);
    const isDone = t.kanban === 'done';
    const showCd = t.dueAt && (t.alertMode === 'end' || t.alertMode === 'both') && !isDone;

    return `
      <div class="ft-kcard ${isDone ? 'is-done' : ''}" ${draggable ? `draggable="true" data-drag-task="${t.id}"` : ''} style="background:${c.bg};border-color:${c.brd}">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px">
          <div class="ft-kcard-title" style="font-weight:600;color:var(--text);line-height:1.3;word-break:break-word">${esc(t.text)}</div>
          <span class="ft-pill" style="color:${c.hex};border-color:${c.brd};flex-shrink:0">${c.label}</span>
        </div>
        ${(timingLbl || showCd || kObj) ? `
          <div class="ft-stk-meta">
            ${kObj ? `<span class="ft-pill">${kObj.label}</span>` : ''}
            ${timingLbl ? `<span class="ft-pill">${timingLbl}</span>` : ''}
            ${showCd ? `<span class="ft-pill" data-cd-id="${t.id}">⏳ ${fmtCountdown(t.dueAt)}</span>` : ''}
          </div>
        ` : ''}
        ${getHistoryBadgeHtml(t)}
        <div style="display:flex;justify-content:space-between;align-items:center;gap:3px;border-top:1px solid rgba(255,255,255,.07);padding-top:4px">
          <div style="display:flex;gap:3px;flex-wrap:wrap">${renderKanbanQuickBtns(t, pyramidTier)}</div>
          <button type="button" class="ft-mini-act" data-edit="${t.id}" title="Настроить">⚙</button>
        </div>
      </div>
    `;
  }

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

        let quickBtnHtml = '';
        if (t.kanban === 'plan') {
          quickBtnHtml = `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="work" title="В работу">⚡</button>`;
        } else if (t.kanban === 'work') {
          quickBtnHtml = `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="review" title="На согласование">💬</button>
                          <button type="button" class="ft-mini-act" data-move="${t.id}" data-to="done" title="Готово">✓</button>`;
        } else if (t.kanban === 'review') {
          quickBtnHtml = `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="work" title="Вернуть в работу">←</button>
                          <button type="button" class="ft-mini-act" data-move="${t.id}" data-to="done" title="Готово">✓</button>`;
        } else {
          quickBtnHtml = `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="work" title="Вернуть в работу">↺</button>`;
        }

    return `
      <div class="ft-pyramid">
        ${renderPyramidTier('1 · Главная задача дня', getColorObj('main'), 'main', plan.tier1, 1, 'ft-pyr-row-1')}
        ${renderPyramidTier('3 · Важные задачи', getColorObj('important'), 'important', plan.tier3, 3, 'ft-pyr-row-3', hasBlockedImportant ? 'Свободно (спуск сверху — по кнопке «+ Добавить ещё»)' : '')}
        ${renderPyramidTier('5 · Простые дела', getColorObj('simple'), 'simple', plan.tier5, 5, 'ft-pyr-row-5', hasBlockedImportant ? 'Для простых дел (или «+ Добавить ещё»)' : '')}
        ${extraTierHtml}
        <div class="ft-pyr-toolbar" style="flex-wrap:wrap">
          <span>
            🛡 Выполнено: <strong>${plan.doneTodayCount}</strong>${plan.extraAddedCount > 0 ? ` · Доп. слотов: <strong>+${plan.extraAddedCount}</strong>` : ''}${plan.overflow.length ? ` · ⏳ В очереди: <strong>${plan.overflow.length}</strong>` : ''}
          </span>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            <button type="button" class="fw-btn-prim" id="ft-extra-tasks-btn" style="height:25px;padding:0 10px;font-size:10.5px">
              + Добавить ещё задач${plan.extraAddedCount > 0 ? ` (+${plan.extraAddedCount})` : ''}
            </button>
            ${plan.extraAddedCount > 0 ? `<button type="button" class="fw-btn-sec" id="ft-extra-reset-btn" style="height:25px;padding:0 8px;font-size:10.5px" title="Убрать 1 добавленный слот">↶ −1</button>` : ''}
            ${plan.overflow.length ? `<button type="button" class="fw-btn-warn" id="ft-defer-overflow" style="height:25px;padding:0 9px;font-size:10.5px" title="Перенести оставшиеся в очереди задачи на следующий рабочий день">➡ Перенести на завтра</button>` : ''}
          </div>
        </div>
        ${overflowQueueHtml}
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
              ${qTasks.map((t) => renderKanbanStyleCard(t, true)).join('')}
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
              ${cTasks.map((t) => renderKanbanStyleCard(t, true)).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const plan = computePyramidPlan(tasks);
    const hasBlockedImportant = plan.overflow.some((t) => ['main', 'important'].includes(normalizeColorId(t.color)));

    const renderPyramidTier = (title, cObj, tierId, list, capacity, rowClass, emptyHint = '') => {
      const slots = [];
      for (let i = 0; i < capacity; i++) {
        if (list[i]) {
          slots.push(renderKanbanStyleCard(list[i], false, tierId));
        } else {
          const hintTxt = emptyHint || `Свободный слот #${i + 1}`;
          slots.push(`<div class="ft-pyr-slot-empty" style="padding:4px 6px;text-align:center">${hintTxt}</div>`);
        }
      }
      return `
        <div class="ft-pyr-tier" style="border-color:${cObj.brd}">
          <div class="ft-pyr-hdr" style="color:${cObj.hex}">
            <span>${title}</span>
            <span>${list.length} / ${capacity}</span>
          </div>
          <div class="${rowClass}">${slots.join('')}</div>
        </div>
      `;
    };

    const extraTierHtml = plan.extraTier.length ? `
      <div class="ft-pyr-tier" style="border-color:rgba(104, 184, 142, .45)">
        <div class="ft-pyr-hdr" style="color:#8ce0b3">
          <span>+ Дополнительные задачи на сегодня</span>
          <span>+${plan.extraTier.length} шт.</span>
        </div>
        <div class="ft-pyr-row-3">${plan.extraTier.map((t) => renderKanbanStyleCard(t, false, 'extra')).join('')}</div>
      </div>
    ` : '';

    const renderOverflowPreviewCard = (t) => {
      const c = getColorObj(t.color);
      const q = QUADRANTS.find((x) => x.id === t.eisenhower);
      const kObj = KANBAN_COLS.find((x) => x.id === t.kanban);
      const timingLbl = fmtTaskTiming(t);
      const showCd = t.dueAt && (t.alertMode === 'end' || t.alertMode === 'both') && t.kanban !== 'done';

      return `
        <div class="ft-kcard" style="background:${c.bg};border-color:${c.brd};cursor:default">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:6px">
            <div class="ft-kcard-title" style="font-weight:600;color:var(--text);line-height:1.3;word-break:break-word">${esc(t.text)}</div>
            <span class="ft-pill" style="color:${c.hex};border-color:${c.brd};flex-shrink:0">${c.label}</span>
          </div>
          <div class="ft-stk-meta">
            ${q ? `<span class="ft-pill">${q.title}</span>` : ''}
            ${kObj ? `<span class="ft-pill">${kObj.label}</span>` : ''}
            ${timingLbl ? `<span class="ft-pill">${timingLbl}</span>` : ''}
            ${showCd ? `<span class="ft-pill" data-cd-id="${t.id}">⏳ ${fmtCountdown(t.dueAt)}</span>` : ''}
          </div>
          ${getHistoryBadgeHtml(t)}
        </div>
      `;
    };
    const overflowQueueHtml = plan.overflow.length ? `
      <div class="ft-pyr-tier" style="border-color:rgba(229, 192, 91, .45);background:rgba(229, 192, 91, .05)">
        <div class="ft-pyr-hdr" style="color:#fde68a">
          <span>⏳ Задачи в очереди (можно добавить в план или перенести на завтра)</span>
          <span>${plan.overflow.length} шт.</span>
        </div>
        <div class="ft-pyr-row-3">${plan.overflow.map(renderOverflowPreviewCard).join('')}</div>
      </div>
    ` : '';

    return `
      <div class="ft-pyramid">
        <div class="ft-pyr-toolbar" style="flex-wrap:wrap">
          <span>
            🛡 Выполнено: <strong>${plan.doneTodayCount}</strong>${plan.extraAddedCount > 0 ? ` · Доп. слотов: <strong>+${plan.extraAddedCount}</strong>` : ''}${plan.overflow.length ? ` · ⏳ В очереди: <strong>${plan.overflow.length}</strong>` : ''}
          </span>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            <button type="button" class="fw-btn-prim" id="ft-extra-tasks-btn" style="height:25px;padding:0 10px;font-size:10.5px">
              + Добавить ещё задач${plan.extraAddedCount > 0 ? ` (+${plan.extraAddedCount})` : ''}
            </button>
            ${plan.extraAddedCount > 0 ? `<button type="button" class="fw-btn-sec" id="ft-extra-reset-btn" style="height:25px;padding:0 8px;font-size:10.5px" title="Убрать 1 добавленный слот">↶ −1</button>` : ''}
            ${plan.overflow.length ? `<button type="button" class="fw-btn-warn" id="ft-defer-overflow" style="height:25px;padding:0 9px;font-size:10.5px" title="Перенести оставшиеся в очереди задачи на следующий рабочий день">➡ Перенести на завтра</button>` : ''}
          </div>
        </div>
        ${overflowQueueHtml}
        ${renderPyramidTier('1 · Главная задача дня', getColorObj('main'), 'main', plan.tier1, 1, 'ft-pyr-row-1')}
        ${renderPyramidTier('3 · Важные задачи', getColorObj('important'), 'important', plan.tier3, 3, 'ft-pyr-row-3', hasBlockedImportant ? 'Свободно (спуск сверху — по кнопке «+ Добавить ещё»)' : '')}
        ${renderPyramidTier('5 · Простые дела', getColorObj('simple'), 'simple', plan.tier5, 5, 'ft-pyr-row-5', hasBlockedImportant ? 'Для простых дел (или «+ Добавить ещё»)' : '')}
        ${extraTierHtml}
      </div>
    `;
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
    const prevBoard = bodyEl.querySelector('.ft-board');
    const savedBoardScroll = prevBoard ? prevBoard.scrollTop : 0;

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

    const newBoard = bodyEl.querySelector('.ft-board');
    if (newBoard && savedBoardScroll > 0) {
      newBoard.scrollTop = savedBoardScroll;
    }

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
    bodyEl.querySelectorAll('[data-move]').forEach((btn) => {
      btn.onclick = () => updateItem(btn.dataset.move, { kanban: btn.dataset.to }, { pyramidTier: btn.dataset.pyrTier || null });
    });

    bodyEl.querySelector('#ft-extra-tasks-btn')?.addEventListener('click', addOneExtraSlotToday);
    bodyEl.querySelector('#ft-extra-reset-btn')?.addEventListener('click', removeOneExtraSlotToday);

    bodyEl.querySelector('#ft-defer-overflow')?.addEventListener('click', () => {
      const plan = computePyramidPlan(tasks);
      deferOverflowToNextWorkday(plan.overflow.map((x) => x.id));
    });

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
      preloadStickerAssets();
      injectStyles();
      bodyEl = container;
      render();
      if (!tickTimer) tickTimer = setInterval(checkTaskAlerts, 1000);
    }
  });
})();
