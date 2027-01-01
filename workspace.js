/**
 * Ядро рабочего пространства Flow Workplace (workspace.js) — Часть 1/2
 * Архитектура: JS Layout Solver + 3-зонный каркас карточек (Header / Viewport / Footer)
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'flow_workplace_layout_permanent';
  const BACKUP_KEY = 'flow_workplace_layout_backup';
  const LEGACY_KEYS = ['flow_workplace_config_v17', 'flow_workplace_config_v16', 'flow_workplace_config_v15'];
  const SECRET_STORAGE_PREFIXES = ['flow_vault_'];
  const COMPACT_BAR_WIDGETS = new Set(['media-header', 'favorites']);

  const MIN_WIDGET_HEIGHTS = {
    'timer': 112,
    'health': 124,
    'pomodoro': 112,
    'media-header': 104,
    'favorites': 156,
    'radio': 124,
    'player': 124
  };

  const SIZE_THRESHOLDS = {
    'timer':        { mini: 215, full: 440 },
    'health':       { mini: 195, full: 340 },
    'pomodoro':     { mini: 215, full: 420 },
    'media-header': { mini: 96,  full: 168 },
    'favorites':    { mini: 132, full: 210 },
    'radio':        { mini: 180, full: 330 },
    'player':       { mini: 180, full: 330 }
  };

  const SIZE_LABELS = { mini: 'Пульт', normal: 'Рабочий', full: 'Полный' };

  const HOME_SLOTS = {
    'timer':        { col: 0, order: 0 },
    'health':       { col: 0, order: 1 },
    'pomodoro':     { col: 0, order: 2 },
    'media-header': { col: 1, order: 0 },
    'radio':        { col: 1, order: 1 },
    'favorites':    { col: 2, order: 0 },
    'player':       { col: 2, order: 1 }
  };

  function normalizeDefaultSpan(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 1) return 1;
    return n <= 4 ? Math.round(n) : Math.max(1, Math.min(4, Math.round(n / 4)));
  }

  function buildHomeConfig() {
    return {
      locked: false,
      colMode: 'auto',
      columns: [['timer', 'health'], ['media-header', 'radio'], ['favorites', 'player'], []],
      spans: { 'timer': 1, 'health': 1, 'media-header': 1, 'favorites': 1, 'radio': 1, 'player': 1 },
      weights: { 'timer': 1, 'health': 1, 'media-header': 1, 'favorites': 1, 'radio': 1, 'player': 1 },
      spanStarts: {},
      pinnedSlots: {},
      visible: { 'timer': true, 'health': true, 'media-header': true, 'favorites': true, 'radio': true, 'player': true }
    };
  }

  let config = loadConfig();
  const widgets = new Map();
  const externalModules = new Map();
  const mountedCards = new Map();
  const cardMetrics = new Map();
  const bus = new Map();
  const historyStack = [];
  const MAX_HISTORY = 30;

  let draggedId = null;
  let expandedId = null;
  let expandedPlaceholder = null;
  let lastMovedId = null;
  let solveRaf = 0;

  // --- 1. Шина событий ---
  function on(event, handler) {
    if (!bus.has(event)) bus.set(event, new Set());
    bus.get(event).add(handler);
    return () => off(event, handler);
  }

  function off(event, handler) {
    if (bus.has(event)) bus.get(event).delete(handler);
  }

  function emit(event, payload) {
    if (!bus.has(event)) return;
    bus.get(event).forEach((fn) => {
      try { fn(payload); } catch (e) { console.error('[FlowWorkspace]', event, e); }
    });
  }

  // --- 2. История (Undo) ---
  function pushHistory() {
    const snap = JSON.stringify(config);
    if (historyStack.length && historyStack[historyStack.length - 1] === snap) return;
    historyStack.push(snap);
    if (historyStack.length > MAX_HISTORY) historyStack.shift();
    updateToolbarUI();
  }

  function notifyVisibilityDiff(prevVisible, nextVisible) {
    widgets.forEach((def, id) => {
      const wasVis = Boolean(prevVisible[id]);
      const isVis = Boolean(nextVisible[id]);
      if (wasVis !== isVis && typeof def.onToggle === 'function') {
        try { def.onToggle(isVis); } catch (e) {}
      }
    });
    externalModules.forEach((mod, id) => {
      if (typeof nextVisible[id] === 'boolean' && mod.visible !== nextVisible[id]) {
        mod.visible = nextVisible[id];
        if (typeof mod.onToggle === 'function') {
          try { mod.onToggle(mod.visible); } catch (e) {}
        }
      }
    });
  }

  function undoLayout() {
    if (!historyStack.length) return;
    collapseExpandedWidget();
    try {
      const prevVisible = { ...config.visible };
      config = sanitizeConfig(JSON.parse(historyStack.pop()));
      saveConfig();
      notifyVisibilityDiff(prevVisible, config.visible);
      renderWorkspace();
    } catch (e) {}
    updateToolbarUI();
  }

  // --- 3. Конфигурация ---
  function sanitizeConfig(parsed) {
    const base = buildHomeConfig();
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      locked: Boolean(parsed.locked),
      colMode: [2, 3, 4].includes(parsed.colMode) ? parsed.colMode : 'auto',
      columns: Array.isArray(parsed.columns) && parsed.columns.length >= 3
        ? parsed.columns.map((c) => (Array.isArray(c) ? [...c] : []))
        : base.columns,
      spans: { ...base.spans, ...(parsed.spans || {}) },
      weights: { ...base.weights, ...(parsed.weights || {}) },
      spanStarts: parsed.spanStarts && typeof parsed.spanStarts === 'object' ? { ...parsed.spanStarts } : {},
      pinnedSlots: parsed.pinnedSlots && typeof parsed.pinnedSlots === 'object' ? { ...parsed.pinnedSlots } : {},
      visible: { ...base.visible, ...(parsed.visible || {}) }
    };
  }

  function loadConfig() {
    try {
      let raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(BACKUP_KEY);
      if (!raw) {
        for (const k of LEGACY_KEYS) {
          const lr = localStorage.getItem(k);
          if (lr) { raw = lr; break; }
        }
      }
      LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
      if (!raw) return buildHomeConfig();
      const cfg = sanitizeConfig(JSON.parse(raw));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
      return cfg;
    } catch (e) { return buildHomeConfig(); }
  }

  function saveConfig() {
    try {
      while (config.columns.length > 4 && config.columns[config.columns.length - 1].length === 0) {
        config.columns.pop();
      }
      const s = JSON.stringify(config);
      localStorage.setItem(STORAGE_KEY, s);
      localStorage.setItem(BACKUP_KEY, s);
    } catch (e) {}
  }

  function registerExternalModule(def) {
    if (!def || !def.id) return;
    const savedVis = typeof config.visible[def.id] === 'boolean' ? config.visible[def.id] : (def.visible !== false);
    externalModules.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      badge: def.badge || 'Модуль',
      visible: savedVis,
      onToggle: typeof def.onToggle === 'function' ? def.onToggle : null
    });
    config.visible[def.id] = savedVis;
    saveConfig();
    if (typeof def.onToggle === 'function' && savedVis !== (def.visible !== false)) {
      def.onToggle(savedVis);
    }
    scheduleSolve();
  }

  function setExternalModuleVisible(id, isVisible) {
    const mod = externalModules.get(id);
    const nextVis = Boolean(isVisible);
    config.visible[id] = nextVis;
    saveConfig();
    if (mod && mod.visible !== nextVis) {
      mod.visible = nextVis;
      if (typeof mod.onToggle === 'function') {
        try { mod.onToggle(nextVis); } catch (e) {}
      }
    }
    scheduleSolve();
  }

  // --- 4. JS Layout Solver: расчёт режимов и реальных высот ---
  function resolveModeForHeight(id, heightPx) {
    const def = widgets.get(id);
    const th = (def && def.thresholds) || SIZE_THRESHOLDS[id] || { mini: 185, full: 350 };
    if (heightPx > 0 && heightPx < th.mini) return 'mini';
    if (heightPx >= th.full) return 'full';
    return 'normal';
  }

  function applyCardMode(card, id, mode, widthPx, heightPx) {
    if (!card || !id) return;
    const pill = card.querySelector('[data-role="size-pill"]');
    const prev = cardMetrics.get(id);
    if (card.dataset.size !== mode) card.dataset.size = mode;
    if (pill && pill.textContent !== SIZE_LABELS[mode]) pill.textContent = SIZE_LABELS[mode];
    card.classList.toggle('is-condensed', mode === 'mini');

    const changed = !prev || prev.mode !== mode || Math.abs(prev.w - widthPx) > 4 || Math.abs(prev.h - heightPx) > 4;
    if (changed) {
      cardMetrics.set(id, { mode, w: widthPx, h: heightPx });
      const def = widgets.get(id);
      if (def && typeof def.onResize === 'function') {
        try { def.onResize(mode, widthPx, heightPx); } catch (e) {}
      }
      emit('widget:resize', { id, mode, width: widthPx, height: heightPx });
    }
  }

  function solveLayout() {
    const board = document.getElementById('fw-grid');
    if (!board) return;

    const isMobile = window.innerWidth <= 820;
    const topbar = document.querySelector('.fw-topbar');
    const shiftDock = document.getElementById('fw-shift-walk');
    const topH = topbar ? topbar.offsetHeight : 42;
    const dockH = (shiftDock && !shiftDock.classList.contains('is-hidden')) ? shiftDock.offsetHeight + 10 : 0;
    const availBoardH = Math.max(320, window.innerHeight - topH - dockH - 28);
    const gap = window.innerHeight <= 860 ? 8 : 12;

    if (expandedId && mountedCards.has(expandedId)) {
      const expCard = mountedCards.get(expandedId);
      applyCardMode(expCard, expandedId, 'full', expCard.offsetWidth || 960, expCard.offsetHeight || 680);
    }

    board.querySelectorAll(':scope > .fw-widget.is-wide-card').forEach((card) => {
      const id = card.dataset.widgetId;
      if (!id || id === expandedId) return;
      const wVal = Math.min(3, Math.max(1, Number(config.weights[id]) || 1));
      const def = widgets.get(id);
      const isCompact = def && def.isCompactBar && wVal === 1;
      const compactH = id === 'media-header' ? 104 : id === 'favorites' ? 168 : 96;
      const targetH = isCompact ? compactH : Math.round(Math.min(260, Math.max(168, availBoardH * 0.28)) * wVal);
      card.style.height = `${targetH}px`;
      applyCardMode(card, id, resolveModeForHeight(id, targetH), card.offsetWidth || 600, targetH);
    });

    board.querySelectorAll('.fw-col').forEach((colEl) => {
      const cards = [...colEl.querySelectorAll(':scope > .fw-widget')].filter((c) => c.dataset.widgetId !== expandedId);
      if (!cards.length) {
        colEl.classList.remove('is-col-overflow');
        return;
      }

      if (isMobile) {
        colEl.classList.remove('is-col-overflow');
        cards.forEach((card) => {
          const id = card.dataset.widgetId;
          card.style.removeProperty('flex-basis');
          card.style.removeProperty('min-height');
          applyCardMode(card, id, 'normal', card.offsetWidth || 340, card.offsetHeight || 320);
        });
        return;
      }

      const colH = colEl.clientHeight || availBoardH;
      const usableH = Math.max(160, colH - gap * Math.max(0, cards.length - 1));
      let fixedH = 0;
      let totalWeight = 0;
      const flexList = [];

      cards.forEach((card) => {
        const id = card.dataset.widgetId;
        const def = widgets.get(id);
        const wVal = Math.min(3, Math.max(1, Number(config.weights[id]) || 1));
        const isCompact = def && def.isCompactBar && wVal === 1;
      if (isCompact) {
          const fullCompact = id === 'media-header' ? 104 : 156;
          const miniCompact = id === 'media-header' ? 78 : 68;
          const tightCol = cards.length >= 4 || colH < 560;
          const minCompact = tightCol ? miniCompact : fullCompact;
          card.style.minHeight = `${minCompact}px`;
          if (tightCol) card.style.height = `${minCompact}px`;
          else card.style.removeProperty('height');
          const h = tightCol ? minCompact : Math.max(minCompact, card.offsetHeight || minCompact);
          fixedH += h;
          applyCardMode(card, id, resolveModeForHeight(id, h), card.offsetWidth || 320, h);
        }        
          else {
          card.style.removeProperty('min-height');
          totalWeight += wVal;
          flexList.push({ card, id, wVal, minH: getMinHeightForWidget(id) });
        }
      });

      const remH = Math.max(0, usableH - fixedH);
      const minFlexSum = flexList.reduce((acc, it) => acc + it.minH, 0);
      const overflow = minFlexSum > remH + 4;
      colEl.classList.toggle('is-col-overflow', overflow);

      flexList.forEach(({ card, id, wVal, minH }) => {
        const shareH = totalWeight > 0 ? Math.round((remH * wVal) / totalWeight) : minH;
        const estH = Math.max(minH, shareH);
        card.style.flexGrow = String(wVal);
        card.style.flexShrink = overflow ? '0' : '1';
        card.style.flexBasis = overflow ? `${minH}px` : '0px';
        const actualH = card.offsetHeight || estH;
        const actualW = card.offsetWidth || 320;
        applyCardMode(card, id, resolveModeForHeight(id, actualH), actualW, actualH);
      });
    });
  }

  function scheduleSolve() {
    cancelAnimationFrame(solveRaf);
    solveRaf = requestAnimationFrame(solveLayout);
  }
  // --- 5. Геометрия сетки и перемещения ---
  function findWidgetLocation(id) {
    for (let c = 0; c < config.columns.length; c++) {
      const idx = config.columns[c].indexOf(id);
      if (idx !== -1) return { colIdx: c, itemIdx: idx };
    }
    return null;
  }

  function ensureColumnCapacity(minCols) {
    while (config.columns.length < minCols) config.columns.push([]);
  }

  function getEffectiveColumnCount(visibleIds) {
    if ([2, 3, 4].includes(config.colMode)) return config.colMode;
    if (visibleIds.length <= 1) return 1;
    let maxUsedCol = visibleIds.length <= 2 ? 2 : 3;
    if ((config.columns[3] || []).some((id) => config.visible[id] && widgets.has(id) && (Number(config.spans[id]) || 1) === 1)) {
      maxUsedCol = 4;
    }
    visibleIds.forEach((id) => {
      const span = Math.max(1, Number(config.spans[id]) || 1);
      if (span > 1) {
        const loc = findWidgetLocation(id);
        const start = Number(config.spanStarts[id]) || (loc ? loc.colIdx + 1 : 1);
        maxUsedCol = Math.max(maxUsedCol, Math.min(4, start + span - 1));
      }
      const pin = config.pinnedSlots[id];
      if (pin && typeof pin.col === 'number') maxUsedCol = Math.max(maxUsedCol, Math.min(4, pin.col + 1));
    });
    return maxUsedCol;
  }

  function getMinHeightForWidget(id) {
    const def = widgets.get(id);
    return (def && typeof def.minHeight === 'number') ? def.minHeight : (MIN_WIDGET_HEIGHTS[id] || 115);
  }

  function canFitInColumn(widgetId, targetColIdx) {
    if (targetColIdx < 0 || (Number(config.spans[widgetId]) || 1) > 1) return true;
    const board = document.querySelector('.fw-board');
    const availableH = board ? board.clientHeight : Math.max(500, window.innerHeight - 90);
    const items = (config.columns[targetColIdx] || []).filter(
      (id) => config.visible[id] && widgets.has(id) && (Number(config.spans[id]) || 1) === 1 && !config.pinnedSlots[id] && id !== widgetId
    );
    const next = [...items, widgetId];
    return next.reduce((s, id) => s + getMinHeightForWidget(id), 0) + Math.max(0, next.length - 1) * 10 <= availableH + 60;
  }

  function changeWidgetWeight(widgetId, delta) {
    if (!widgets.has(widgetId)) return;
    collapseExpandedWidget();
    const cur = Math.min(3, Math.max(1, Number(config.weights[widgetId]) || 1));
    const next = Math.min(3, Math.max(1, cur + delta));
    if (next === cur) return;
    pushHistory();
    config.weights[widgetId] = next;
    lastMovedId = widgetId;
    saveConfig();
    renderWorkspace();
  }

  function swapWidgets(idA, idB) {
    if (!idA || !idB || idA === idB) return false;
    const locA = findWidgetLocation(idA);
    const locB = findWidgetLocation(idB);
    if (!locA || !locB) return false;
    collapseExpandedWidget();
    pushHistory();
    config.columns[locA.colIdx][locA.itemIdx] = idB;
    config.columns[locB.colIdx][locB.itemIdx] = idA;
    const pinA = config.pinnedSlots[idA] ? { ...config.pinnedSlots[idA] } : null;
    const pinB = config.pinnedSlots[idB] ? { ...config.pinnedSlots[idB] } : null;
    if (pinB) config.pinnedSlots[idA] = pinB; else delete config.pinnedSlots[idA];
    if (pinA) config.pinnedSlots[idB] = pinA; else delete config.pinnedSlots[idB];
    const spanA = Math.max(1, Number(config.spans[idA]) || 1);
    const spanB = Math.max(1, Number(config.spans[idB]) || 1);
    const startA = Number(config.spanStarts[idA]) || (locA.colIdx + 1);
    const startB = Number(config.spanStarts[idB]) || (locB.colIdx + 1);
    const maxCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
    if (spanA > 1) config.spanStarts[idA] = Math.max(1, Math.min(maxCols - spanA + 1, startB)); else delete config.spanStarts[idA];
    if (spanB > 1) config.spanStarts[idB] = Math.max(1, Math.min(maxCols - spanB + 1, startA)); else delete config.spanStarts[idB];
    lastMovedId = idA;
    saveConfig();
    renderWorkspace();
    return true;
  }

  function pinWidgetToGap(widgetId, row1Based, colIdx) {
    collapseExpandedWidget();
    ensureColumnCapacity(colIdx + 1);
    pushHistory();
    const loc = findWidgetLocation(widgetId);
    if (loc) config.columns[loc.colIdx].splice(loc.itemIdx, 1);
    config.columns[colIdx].unshift(widgetId);
    config.spans[widgetId] = 1;
    delete config.spanStarts[widgetId];
    config.pinnedSlots[widgetId] = { row: row1Based, col: colIdx };
    lastMovedId = widgetId;
    saveConfig();
    renderWorkspace();
    return true;
  }

  function moveWidgetTo(widgetId, targetColIdx, targetItemIdx = null, forceWideStart = null) {
    collapseExpandedWidget();
    if (targetColIdx < 0) {
      pushHistory();
      delete config.pinnedSlots[widgetId];
      const loc = findWidgetLocation(widgetId);
      if (loc) config.columns[loc.colIdx].splice(loc.itemIdx, 1);
      while (config.columns.length > 3 && config.columns[config.columns.length - 1].length === 0) config.columns.pop();
      config.columns.unshift([widgetId]);
      Object.keys(config.spanStarts).forEach((k) => { if (k !== widgetId) config.spanStarts[k] = Math.min(4, (Number(config.spanStarts[k]) || 1) + 1); });
      Object.keys(config.pinnedSlots).forEach((k) => { if (config.pinnedSlots[k]) config.pinnedSlots[k].col = Math.min(3, (config.pinnedSlots[k].col || 0) + 1); });
      const span = Math.max(1, Number(config.spans[widgetId]) || 1);
      if (span > 1) config.spanStarts[widgetId] = 1; else delete config.spanStarts[widgetId];
      if ([2, 3].includes(config.colMode)) {
        const activeCols = config.columns.filter((c) => c.some((id) => config.visible[id] && widgets.has(id))).length;
        if (activeCols > config.colMode) config.colMode = Math.min(4, activeCols);
      }
      lastMovedId = widgetId;
      saveConfig();
      renderWorkspace();
      return true;
    }

    ensureColumnCapacity(targetColIdx + 1);
    const loc = findWidgetLocation(widgetId);
    const span = Math.max(1, Number(config.spans[widgetId]) || 1);
    if (span === 1 && (!loc || loc.colIdx !== targetColIdx || config.pinnedSlots[widgetId]) && !canFitInColumn(widgetId, targetColIdx)) return false;

    pushHistory();
    delete config.pinnedSlots[widgetId];
    if (loc) {
      config.columns[loc.colIdx].splice(loc.itemIdx, 1);
      if (loc.colIdx === targetColIdx && targetItemIdx !== null && loc.itemIdx < targetItemIdx) {
        targetItemIdx = Math.max(0, targetItemIdx - 1);
      }
    }
    const col = config.columns[targetColIdx];
    if (targetItemIdx === null || targetItemIdx >= col.length) col.push(widgetId);
    else col.splice(Math.max(0, targetItemIdx), 0, widgetId);
    if ([2, 3].includes(config.colMode) && targetColIdx + 1 > config.colMode) config.colMode = Math.min(4, targetColIdx + 1);

    if (span > 1) {
      const maxCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
      const clampedSpan = Math.min(maxCols, span);
      const desiredStart = forceWideStart !== null ? forceWideStart : (targetColIdx + 1);
      config.spans[widgetId] = clampedSpan;
      config.spanStarts[widgetId] = Math.max(1, Math.min(maxCols - clampedSpan + 1, desiredStart));
    } else {
      delete config.spanStarts[widgetId];
    }

    lastMovedId = widgetId;
    saveConfig();
    renderWorkspace();
    return true;
  }

  function changeWidgetSpan(widgetId, delta) {
    collapseExpandedWidget();
    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const loc = findWidgetLocation(widgetId);
    const homeCol = loc ? loc.colIdx + 1 : 1;
    const curSpan = Math.min(4, Math.max(1, Number(config.spans[widgetId]) || 1));
    const curStart = curSpan > 1 ? (Number(config.spanStarts[widgetId]) || homeCol) : homeCol;
    const maxCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;

    if (delta > 0) {
      const nextSpan = Math.min(maxCols, curSpan + 1);
      if (nextSpan === curSpan) return;
      pushHistory();
      delete config.pinnedSlots[widgetId];
      config.spans[widgetId] = nextSpan;
      config.spanStarts[widgetId] = (curStart + nextSpan - 1 <= maxCols) ? curStart : Math.max(1, maxCols - nextSpan + 1);
    } else if (delta < 0) {
      const nextSpan = Math.max(1, curSpan - 1);
      if (nextSpan === curSpan) return;
      pushHistory();
      delete config.pinnedSlots[widgetId];
      config.spans[widgetId] = nextSpan;
      if (nextSpan === 1) delete config.spanStarts[widgetId];
      else config.spanStarts[widgetId] = Math.min(curStart, Math.max(1, getEffectiveColumnCount(visibleIds) - nextSpan + 1));
    }
    lastMovedId = widgetId;
    saveConfig();
    renderWorkspace();
  }

  function restoreHomeLayout() {
    collapseExpandedWidget();
    pushHistory();
    const curVis = { ...config.visible };
    const curLocked = config.locked;
    config = buildHomeConfig();
    config.locked = curLocked;
    Object.entries(curVis).forEach(([id, v]) => { if (typeof v === 'boolean') config.visible[id] = v; });
    widgets.forEach((def, id) => {
      if (!findWidgetLocation(id)) {
        const home = HOME_SLOTS[id];
        const col = home ? home.col : 2;
        ensureColumnCapacity(col + 1);
        config.columns[col].push(id);
      }
      if (def.defaultSpan > 1) config.spans[id] = def.defaultSpan;
    });
    saveConfig();
    renderWorkspace();
  }

  function setWidgetVisible(id, isVisible) {
    if (externalModules.has(id)) {
      setExternalModuleVisible(id, isVisible);
      return;
    }
    const def = widgets.get(id);
    if (!def) return;
    const nextVis = Boolean(isVisible);
    if (Boolean(config.visible[id]) === nextVis) return;
    if (!nextVis && expandedId === id) collapseExpandedWidget();
    pushHistory();
    config.visible[id] = nextVis;
    if (!nextVis) {
      config.spans[id] = 1;
      delete config.spanStarts[id];
      delete config.pinnedSlots[id];
    } else if (def.defaultSpan > 1 && (!config.spans[id] || config.spans[id] <= 1)) {
      config.spans[id] = def.defaultSpan;
    }
    saveConfig();
    if (typeof def.onToggle === 'function') {
      try { def.onToggle(nextVis); } catch (e) {}
    }
    renderWorkspace();
  }

  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    const span = normalizeDefaultSpan(def.defaultSpan);
    const isFirst = !findWidgetLocation(def.id) && typeof config.visible[def.id] !== 'boolean';
    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      defaultSpan: span,
      isCompactBar: Boolean(def.isCompactBar) || COMPACT_BAR_WIDGETS.has(def.id),
      minHeight: typeof def.minHeight === 'number' ? def.minHeight : MIN_WIDGET_HEIGHTS[def.id],
      thresholds: def.thresholds || SIZE_THRESHOLDS[def.id] || { mini: 185, full: 350 },
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount,
      onResize: typeof def.onResize === 'function' ? def.onResize : null,
      onToggle: typeof def.onToggle === 'function' ? def.onToggle : null
    });
    if (!findWidgetLocation(def.id)) {
      const home = HOME_SLOTS[def.id];
      const col = home ? home.col : 0;
      ensureColumnCapacity(col + 1);
      if (home && typeof home.order === 'number') config.columns[col].splice(home.order, 0, def.id);
      else config.columns[col].push(def.id);
    }
    if (isFirst || !config.spans[def.id]) config.spans[def.id] = span;
    if (typeof config.visible[def.id] !== 'boolean') config.visible[def.id] = def.defaultVisible !== false;
    saveConfig();
    renderWorkspace();
  }

  // --- 6. Раскрытие карточки и 3-зонная сборка DOM ---
  function expandWidget(id) {
    if (expandedId === id) {
      collapseExpandedWidget();
      return;
    }
    collapseExpandedWidget();
    const card = mountedCards.get(id);
    const backdrop = document.getElementById('fw-card-backdrop');
    if (!card || !backdrop || !card.parentNode) return;
    expandedId = id;
    expandedPlaceholder = document.createComment('fw-expanded-slot');
    card.parentNode.insertBefore(expandedPlaceholder, card);
    card.draggable = false;
    card.classList.remove('is-condensed', 'is-wide-card');
    card.classList.add('is-expanded-overlay');
    document.body.appendChild(card);
    backdrop.classList.add('open');
    const expBtn = card.querySelector('[data-act="expand"]');
    if (expBtn) {
      expBtn.textContent = '✕ Свернуть';
      expBtn.title = 'Закрыть окно просмотра';
    }
    scheduleSolve();
  }

  function collapseExpandedWidget() {
    if (!expandedId) return;
    const card = mountedCards.get(expandedId);
    const backdrop = document.getElementById('fw-card-backdrop');
    if (card) {
      card.classList.remove('is-expanded-overlay');
      card.draggable = !config.locked;
      const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
      const colCount = getEffectiveColumnCount(visibleIds);
      const effSpan = Math.min(colCount, Math.max(1, Number(config.spans[expandedId]) || 1));
      if (effSpan > 1 || config.pinnedSlots[expandedId]) card.classList.add('is-wide-card');
      if (expandedPlaceholder && expandedPlaceholder.parentNode) {
        expandedPlaceholder.parentNode.insertBefore(card, expandedPlaceholder);
        expandedPlaceholder.remove();
      }
      const expBtn = card.querySelector('[data-act="expand"]');
      if (expBtn) {
        expBtn.textContent = '⤢';
        expBtn.title = 'Раскрыть / свернуть окно';
      }
    }
    expandedPlaceholder = null;
    if (backdrop) backdrop.classList.remove('open');
    expandedId = null;
    scheduleSolve();
  }

  function clearDragFeedback() {
    document.querySelectorAll('.is-drag-over, .is-over, .is-full-reject').forEach((el) => {
      el.classList.remove('is-drag-over', 'is-over', 'is-full-reject');
    });
  }

  function createCardElement(id, def) {
    const card = document.createElement('section');
    card.className = 'fw-widget ' + (def.isCompactBar ? 'is-compact-bar' : 'is-flex-panel');
    card.dataset.widgetId = id;
    card.dataset.size = 'normal';

    card.innerHTML = `
      <div class="fw-w-hdr">
        <div class="fw-w-title-wrap" title="Двойной клик — раскрыть полный интерфейс">
          <span class="fw-drag-handle" title="Перетащить блок">⋮⋮</span>
          <span class="fw-w-title">${escapeHtml(def.title)}</span>
          <span class="fw-condensed-pill" data-role="size-pill">Рабочий</span>
        </div>
        <div class="fw-w-actions">
          <button type="button" class="fw-w-icon-btn" data-act="expand" title="Раскрыть / свернуть окно">⤢</button>
          <button type="button" class="fw-w-icon-btn" data-act="dec-h" title="Уменьшить долю высоты">↕−</button>
          <span class="fw-span-badge" data-role="weight-badge" title="Доля высоты">1x</span>
          <button type="button" class="fw-w-icon-btn" data-act="inc-h" title="Увеличить долю высоты">↕+</button>
          <button type="button" class="fw-w-icon-btn" data-act="dec-w" title="Уменьшить ширину">−</button>
          <span class="fw-span-badge" data-role="span-badge">1/3</span>
          <button type="button" class="fw-w-icon-btn" data-act="inc-w" title="Увеличить ширину">+</button>
          <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть блок">✕</button>
        </div>
      </div>
      <div class="fw-w-body"></div>
      <div class="fw-w-foot"></div>
    `;

    card.querySelector('.fw-w-hdr').addEventListener('dblclick', (e) => { if (!e.target.closest('button')) expandWidget(id); });
    card.addEventListener('click', (e) => {
      if (card.dataset.size !== 'mini' || card.classList.contains('is-expanded-overlay')) return;
      if (e.target.closest('button, input, select, textarea, a, [data-act], .fw-w-hdr')) return;
      expandWidget(id);
    });
    card.querySelector('[data-act="expand"]').onclick = (e) => { e.stopPropagation(); expandWidget(id); };
    card.querySelector('[data-act="dec-h"]').onclick = (e) => { e.stopPropagation(); changeWidgetWeight(id, -1); };
    card.querySelector('[data-act="inc-h"]').onclick = (e) => { e.stopPropagation(); changeWidgetWeight(id, 1); };
    card.querySelector('[data-act="dec-w"]').onclick = (e) => { e.stopPropagation(); changeWidgetSpan(id, -1); };
    card.querySelector('[data-act="inc-w"]').onclick = (e) => { e.stopPropagation(); changeWidgetSpan(id, 1); };
    card.querySelector('[data-act="hide"]').onclick = (e) => { e.stopPropagation(); setWidgetVisible(id, false); };

    card.addEventListener('dragstart', (e) => {
    if (config.locked || card.classList.contains('is-expanded-overlay') || e.target.closest('input, button, select, textarea, .pc-list, .pc-flist, .fw-t-llist, .fw-h-scroll, .ft-stk, .ft-kcard')) {
        e.preventDefault();
        return;
      }
      draggedId = id;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      }
      requestAnimationFrame(() => {
        if (!draggedId) return;
        card.classList.add('is-dragging');
        document.body.classList.add('is-dragging-widget');
        renderWorkspace();
      });
    });

    card.addEventListener('dragend', () => {
      const was = Boolean(draggedId);
      draggedId = null;
      card.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      if (was) renderWorkspace();
    });

    card.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      const tLoc = findWidgetLocation(id);
      const sLoc = findWidgetLocation(draggedId);
      if (!tLoc) return;
      const tSpan = Math.max(1, Number(config.spans[id]) || 1);
      const dSpan = Math.max(1, Number(config.spans[draggedId]) || 1);
      if ((tSpan > 1 && dSpan > 1) || config.pinnedSlots[id] || (dSpan === 1 && !config.pinnedSlots[draggedId] && sLoc && sLoc.colIdx === tLoc.colIdx) || canFitInColumn(draggedId, tLoc.colIdx)) {
        card.classList.add('is-drag-over');
        card.classList.remove('is-full-reject');
      } else {
        card.classList.add('is-full-reject');
        card.classList.remove('is-drag-over');
      }
    });

    card.addEventListener('dragleave', (e) => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('is-drag-over', 'is-full-reject');
    });

    card.addEventListener('drop', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      e.stopPropagation();
      const curDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      const tLoc = findWidgetLocation(id);
      if (!tLoc) return;
      const tSpan = Math.max(1, Number(config.spans[id]) || 1);
      const dSpan = Math.max(1, Number(config.spans[curDrag]) || 1);
      const rect = card.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (config.pinnedSlots[id] || (tSpan > 1 && dSpan > 1)) {
        swapWidgets(curDrag, id);
        return;
      }
      if (tSpan > 1 && dSpan === 1 && relX <= 0.35) {
        const tStart = Number(config.spanStarts[id]) || (tLoc.colIdx + 1);
        if (tStart > 1) {
          moveWidgetTo(curDrag, tStart - 2, null);
          return;
        } else if (tSpan < 4) {
          pushHistory();
          config.spanStarts[id] = 2;
          moveWidgetTo(curDrag, 0, null);
          return;
        }
      }
      moveWidgetTo(curDrag, tLoc.colIdx, tLoc.itemIdx);
    });

    return card;
  }

  function createDropZone(colIdx) {
    const zone = document.createElement('div');
    zone.className = 'fw-drop-zone';
    zone.textContent = colIdx < 0 ? '← Поставить слева' : 'Перетащите блок сюда';
    zone.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      const colEl = zone.closest('.fw-col');
      const sLoc = findWidgetLocation(draggedId);
      const sameCol = colIdx >= 0 && (Number(config.spans[draggedId]) || 1) === 1 && !config.pinnedSlots[draggedId] && sLoc && sLoc.colIdx === colIdx;
      if (sameCol || canFitInColumn(draggedId, colIdx)) {
        zone.textContent = colIdx < 0 ? '← Поставить слева' : 'Перетащите блок сюда';
        zone.classList.add('is-over');
        if (colEl) colEl.classList.remove('is-full-reject');
      } else {
        zone.textContent = 'Нет места в столбце';
        zone.classList.remove('is-over');
        if (colEl) colEl.classList.add('is-full-reject');
      }
    });
    zone.addEventListener('dragleave', () => {
      zone.classList.remove('is-over');
      zone.textContent = colIdx < 0 ? '← Поставить слева' : 'Перетащите блок сюда';
      zone.closest('.fw-col')?.classList.remove('is-full-reject');
    });
    zone.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      const curDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      moveWidgetTo(curDrag, colIdx, null);
    });
    return zone;
  }

  function createGapSlot(row1Based, mappedCol1Based, realColIdx) {
    const slot = document.createElement('div');
    slot.className = 'fw-gap-slot';
    slot.textContent = 'Поставить сюда';
    slot.style.gridRow = `${row1Based} / span 1`;
    slot.style.gridColumn = `${mappedCol1Based} / span 1`;
    slot.addEventListener('dragover', (e) => {
      if (!config.locked && draggedId) {
        e.preventDefault();
        slot.classList.add('is-over');
      }
    });
    slot.addEventListener('dragleave', () => slot.classList.remove('is-over'));
    slot.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      const curDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      pinWidgetToGap(curDrag, row1Based, realColIdx);
    });
    return slot;
  }

  function prepareCard(id, visibleColCount, gridMeta) {
    const def = widgets.get(id);
    const rawSpan = Math.max(1, Number(config.spans[id]) || 1);
    const effSpan = gridMeta ? gridMeta.mappedSpan : Math.min(visibleColCount, rawSpan);
    let card = mountedCards.get(id);
    const isNew = !card;
    if (isNew) {
      card = createCardElement(id, def);
      mountedCards.set(id, card);
    }

    card.draggable = !config.locked;
    card.classList.toggle('is-wide-card', Boolean(gridMeta));
    if (lastMovedId === id) {
      card.classList.remove('is-just-moved');
      void card.offsetWidth;
      card.classList.add('is-just-moved');
    }

    const wVal = Math.min(3, Math.max(1, Number(config.weights[id]) || 1));
    const expandHeight = !def.isCompactBar || wVal > 1;
    card.classList.toggle('is-compact-bar', !expandHeight);
    card.classList.toggle('is-flex-panel', expandHeight);

    if (gridMeta) {
      card.style.setProperty('--wide-start', String(gridMeta.mappedStart));
      card.style.setProperty('--wide-span', String(gridMeta.mappedSpan));
      card.style.setProperty('--wide-row', String(gridMeta.row));
      card.style.setProperty('--wide-weight', String(wVal));
      card.style.removeProperty('flex-grow');
    } else {
      card.style.removeProperty('--wide-start');
      card.style.removeProperty('--wide-span');
      card.style.removeProperty('--wide-row');
      card.style.removeProperty('--wide-weight');
      if (expandHeight) card.style.flexGrow = String(wVal);
      else card.style.removeProperty('flex-grow');
    }

    const wBadge = card.querySelector('[data-role="weight-badge"]');
    if (wBadge) wBadge.textContent = `${wVal}x`;
    card.querySelector('[data-act="dec-h"]').disabled = wVal <= 1;
    card.querySelector('[data-act="inc-h"]').disabled = wVal >= 3;
    const badge = card.querySelector('[data-role="span-badge"]');
    if (badge) badge.textContent = `${effSpan}/${visibleColCount}`;
    const maxCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
    card.querySelector('[data-act="dec-w"]').disabled = effSpan <= 1;
    card.querySelector('[data-act="inc-w"]').disabled = effSpan >= maxCols;
    return { card, isNew, def };
  }

  function mountWidgetContent(card, def) {
    def.mount(card.querySelector('.fw-w-body'), card, card.querySelector('.fw-w-foot'));
  }

  function renderWorkspace() {
    const board = document.getElementById('fw-grid');
    if (!board) return;
    collapseExpandedWidget();

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const baseColCount = getEffectiveColumnCount(visibleIds);
    const isDragging = Boolean(draggedId && !config.locked);
    const maxDragRightCols = isDragging ? (config.colMode === 4 ? 4 : Math.min(3, Math.max(2, visibleIds.length))) : 0;
    const rawColCount = Math.max(baseColCount, maxDragRightCols);
    ensureColumnCapacity(rawColCount);

    for (const [id, el] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        el.remove();
        mountedCards.delete(id);
        cardMetrics.delete(id);
      }
    }

    const upperEntries = [];
    const seenUpper = new Set();
    for (let c = 0; c < config.columns.length; c++) {
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id) && !seenUpper.has(id)) {
          const eff = Math.min(rawColCount, Math.max(1, Number(config.spans[id]) || 1));
          const pin = config.pinnedSlots[id];
          if (eff > 1) {
            seenUpper.add(id);
            const start = Math.max(1, Math.min(rawColCount - eff + 1, Number(config.spanStarts[id]) || Math.min(rawColCount, c + 1)));
            upperEntries.push({ id, start, span: eff, desiredRow: null, row: 1, mappedStart: start, mappedSpan: eff });
          } else if (pin && typeof pin.col === 'number') {
            seenUpper.add(id);
            const start = Math.max(1, Math.min(rawColCount, pin.col + 1));
            upperEntries.push({ id, start, span: 1, desiredRow: pin.row || 1, row: pin.row || 1, mappedStart: start, mappedSpan: 1 });
          }
        }
      });
    }

    const bucketItems = Array.from({ length: rawColCount }, () => []);
    for (let c = 0; c < config.columns.length; c++) {
      const tb = Math.min(c, rawColCount - 1);
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id) && !seenUpper.has(id)) bucketItems[tb].push(id);
      });
    }

    let highestOccupied = 1;
    for (let c1 = 1; c1 <= rawColCount; c1++) {
      if (bucketItems[c1 - 1].length > 0 || upperEntries.some((w) => c1 >= w.start && c1 < w.start + w.span)) {
        highestOccupied = c1;
      }
    }

    const nonEmptyCols = [];
    for (let c1 = 1; c1 <= highestOccupied; c1++) nonEmptyCols.push(c1);
    if (isDragging) {
      const maxDrag = config.colMode === 4 ? 4 : Math.min(3, Math.max(2, visibleIds.length));
      if (nonEmptyCols.length < maxDrag && !nonEmptyCols.includes(0)) nonEmptyCols.unshift(0);
      for (let c1 = 1; c1 <= maxDrag; c1++) {
        if (nonEmptyCols.length >= maxDrag) break;
        if (!nonEmptyCols.includes(c1)) nonEmptyCols.push(c1);
      }
    }
    if (!nonEmptyCols.length && rawColCount > 0) nonEmptyCols.push(1);

    const colMap = new Map();
    nonEmptyCols.forEach((origC1, idx) => colMap.set(origC1, idx + 1));
    const visibleColCount = nonEmptyCols.length;

    board.classList.toggle('is-locked', config.locked);
    board.dataset.cols = String(visibleColCount);
    board.style.setProperty('--cols', String(visibleColCount));
    updateToolbarUI();
    board.innerHTML = '';

    const rowOccupiedCols = [];
    const maxRowPerCol = new Array(visibleColCount + 1).fill(0);
    const wideFirst = upperEntries.filter((e) => e.span > 1);
    const pinnedNext = upperEntries.filter((e) => e.span === 1);

    wideFirst.forEach((entry) => {
      const cov = [];
      for (let k = entry.start; k < entry.start + entry.span; k++) {
        if (colMap.has(k)) cov.push(colMap.get(k));
      }
      entry.mappedStart = cov.length ? Math.min(...cov) : 1;
      entry.mappedSpan = Math.max(1, cov.length);
      for (let r = 0; r < 50; r++) {
        if (!rowOccupiedCols[r]) rowOccupiedCols[r] = new Set();
        let conflict = false;
        for (let k = entry.mappedStart; k < entry.mappedStart + entry.mappedSpan; k++) {
          if (rowOccupiedCols[r].has(k)) { conflict = true; break; }
        }
        if (!conflict) {
          for (let k = entry.mappedStart; k < entry.mappedStart + entry.mappedSpan; k++) {
            rowOccupiedCols[r].add(k);
            maxRowPerCol[k] = Math.max(maxRowPerCol[k], r + 1);
          }
          entry.row = r + 1;
          break;
        }
      }
    });

    pinnedNext.forEach((entry) => {
      entry.mappedStart = colMap.get(entry.start) || 1;
      entry.mappedSpan = 1;
      for (let r = Math.max(0, (entry.desiredRow || 1) - 1); r < 50; r++) {
        if (!rowOccupiedCols[r]) rowOccupiedCols[r] = new Set();
        if (!rowOccupiedCols[r].has(entry.mappedStart)) {
          rowOccupiedCols[r].add(entry.mappedStart);
          maxRowPerCol[entry.mappedStart] = Math.max(maxRowPerCol[entry.mappedStart], r + 1);
          entry.row = r + 1;
          break;
        }
      }
    });

    const wideRowCount = rowOccupiedCols.length;
    const totalRows = wideRowCount + 1;
    const anyNarrow = nonEmptyCols.some((c1) => c1 >= 1 && bucketItems[c1 - 1].length > 0);
    board.style.gridTemplateRows = (wideRowCount > 0 && !anyNarrow)
      ? Array(wideRowCount).fill('minmax(0, 1fr)').join(' ')
      : (wideRowCount > 0 ? Array(wideRowCount).fill('minmax(min-content, auto)').join(' ') + ' minmax(0, 1fr)' : 'minmax(0, 1fr)');

    [...wideFirst, ...pinnedNext].forEach((entry) => {
      const { card, isNew, def } = prepareCard(entry.id, visibleColCount, entry);
      board.appendChild(card);
      if (isNew) mountWidgetContent(card, def);
    });

    for (let r = 0; r < wideRowCount; r++) {
      const occ = rowOccupiedCols[r] || new Set();
      nonEmptyCols.forEach((origC1, idx) => {
        if (origC1 < 1) return;
        const mC1 = idx + 1;
        if (!occ.has(mC1) && maxRowPerCol[mC1] + 1 > r + 1) {
          board.appendChild(createGapSlot(r + 1, mC1, origC1 - 1));
        }
      });
    }

    nonEmptyCols.forEach((origC1, idx) => {
      const mC1 = idx + 1;
      const realColIdx = origC1 - 1;
      const startRow = maxRowPerCol[mC1] + 1;
      const colEl = document.createElement('div');
      colEl.className = 'fw-col';
      colEl.dataset.colIdx = String(realColIdx);
      colEl.style.gridColumn = `${mC1} / span 1`;
      colEl.style.gridRow = `${startRow} / span ${Math.max(1, totalRows - startRow + 1)}`;
      colEl.addEventListener('dragover', (e) => { if (!config.locked && draggedId) e.preventDefault(); });
      colEl.addEventListener('drop', (e) => {
        if (config.locked || !draggedId || e.target.closest('.fw-widget, .fw-drop-zone, .fw-gap-slot')) return;
        e.preventDefault();
        const curDrag = draggedId;
        draggedId = null;
        document.body.classList.remove('is-dragging-widget');
        clearDragFeedback();
        moveWidgetTo(curDrag, realColIdx, null);
      });

      const items = realColIdx >= 0 ? bucketItems[realColIdx] : [];
      colEl.dataset.items = String(items.length);
      let hasFlex = false;
      items.forEach((id) => {
        const { card, isNew, def } = prepareCard(id, visibleColCount, null);
        if (!def.isCompactBar) hasFlex = true;
        colEl.appendChild(card);
        if (isNew) mountWidgetContent(card, def);
      });
      colEl.classList.toggle('has-flex-widget', hasFlex);
      colEl.appendChild(createDropZone(realColIdx));
      board.appendChild(colEl);
    });

    lastMovedId = null;
    scheduleSolve();
  }

  // --- 7. Верхняя панель и настройки ---
  function updateToolbarUI() {
    const undoBtn = document.getElementById('fw-undo-btn');
    if (undoBtn) undoBtn.disabled = historyStack.length === 0;
    const lockBtn = document.getElementById('fw-lock-btn');
    if (lockBtn) {
      lockBtn.textContent = config.locked ? '🔒 Сетка закрыта' : '🔓 Сетка открыта';
      lockBtn.classList.toggle('is-locked', config.locked);
    }
    const colsBtn = document.getElementById('fw-cols-btn');
    if (colsBtn) colsBtn.textContent = `📐 Колонки: ${config.colMode === 'auto' ? 'Авто' : config.colMode + ' кол.'}`;
  }

  function cycleColumnMode() {
    pushHistory();
    const order = ['auto', 2, 3, 4];
    config.colMode = order[(order.indexOf(config.colMode) + 1) % order.length];
    saveConfig();
    renderWorkspace();
  }

  function openSettings() {
    collapseExpandedWidget();
    const modal = document.getElementById('fw-settings-modal');
    const list = document.getElementById('fw-modal-list');
    if (!modal || !list) return;
    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const colCount = getEffectiveColumnCount(visibleIds);
    list.innerHTML = '';

    widgets.forEach((def) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      const loc = findWidgetLocation(def.id);
      const span = Math.min(colCount, Math.max(1, Number(config.spans[def.id]) || 1));
      const info = span > 1 ? `Ширина: ${span}/${colCount} кол.` : loc ? `Столбец ${loc.colIdx + 1}` : 'Не размещён';
      row.innerHTML = `<span class="fw-modal-left"><input type="checkbox" ${config.visible[def.id] ? 'checked' : ''} /><span>${escapeHtml(def.title)}</span></span><span class="fw-modal-col-badge">${info}</span>`;
      row.querySelector('input').onchange = (e) => setWidgetVisible(def.id, e.target.checked);
      list.appendChild(row);
    });

    externalModules.forEach((mod) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      row.innerHTML = `<span class="fw-modal-left"><input type="checkbox" ${config.visible[mod.id] ? 'checked' : ''} /><span>${escapeHtml(mod.title)}</span></span><span class="fw-modal-col-badge">${escapeHtml(mod.badge)}</span>`;
      row.querySelector('input').onchange = (e) => setExternalModuleVisible(mod.id, e.target.checked);
      list.appendChild(row);
    });
    modal.classList.add('open');
  }

  function closeSettings() { document.getElementById('fw-settings-modal')?.classList.remove('open'); }

  function exportJson(includePersonalData = false) {
    const payload = {
      app: 'Flow Workplace', version: 25,
      exportMode: includePersonalData ? 'full-backup' : 'layout-only',
      exportedAt: new Date().toISOString(), workspaceConfig: config
    };
    if (includePersonalData) {
      payload.storage = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('flow_') && k !== STORAGE_KEY && k !== BACKUP_KEY && !SECRET_STORAGE_PREFIXES.some((p) => k.startsWith(p))) {
          payload.storage[k] = localStorage.getItem(k);
        }
      }
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${includePersonalData ? 'flow-workplace-backup' : 'flow-workplace-layout'}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (data?.storage && typeof data.storage === 'object') {
          Object.entries(data.storage).forEach(([k, v]) => {
            if (k.startsWith('flow_') && typeof v === 'string' && !SECRET_STORAGE_PREFIXES.some((p) => k.startsWith(p))) localStorage.setItem(k, v);
          });
        }
        if (data?.workspaceConfig) {
          const s = JSON.stringify(sanitizeConfig(data.workspaceConfig));
          localStorage.setItem(STORAGE_KEY, s);
          localStorage.setItem(BACKUP_KEY, s);
        }
        window.location.reload();
      } catch (err) { alert('Ошибка чтения JSON-файла конфигурации.'); }
    };
    reader.readAsText(file);
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function init() {
    document.getElementById('fw-undo-btn')?.addEventListener('click', undoLayout);
    document.getElementById('fw-home-btn')?.addEventListener('click', restoreHomeLayout);
    document.getElementById('fw-cols-btn')?.addEventListener('click', cycleColumnMode);
    document.getElementById('fw-lock-btn')?.addEventListener('click', () => { config.locked = !config.locked; saveConfig(); renderWorkspace(); });
    document.getElementById('fw-settings-btn')?.addEventListener('click', openSettings);
    document.getElementById('fw-modal-close')?.addEventListener('click', closeSettings);
    document.getElementById('fw-settings-modal')?.addEventListener('click', (e) => { if (e.target.id === 'fw-settings-modal') closeSettings(); });
    document.getElementById('fw-card-backdrop')?.addEventListener('click', collapseExpandedWidget);
    document.getElementById('fw-export-layout')?.addEventListener('click', () => exportJson(false));
    document.getElementById('fw-export-backup')?.addEventListener('click', () => exportJson(true));

    const importBtn = document.getElementById('fw-import-json');
    const importFile = document.getElementById('fw-import-file');
    if (importBtn && importFile) {
      importBtn.addEventListener('click', () => importFile.click());
      importFile.addEventListener('change', (e) => { importJson(e.target.files[0]); importFile.value = ''; });
    }

    document.getElementById('fw-reset-layout')?.addEventListener('click', () => {
      collapseExpandedWidget();
      pushHistory();
      const prevVisible = { ...config.visible };
      config = buildHomeConfig();
      externalModules.forEach((m, id) => { config.visible[id] = true; });
      saveConfig();
      mountedCards.forEach((c) => c.remove());
      mountedCards.clear();
      cardMetrics.clear();
      notifyVisibilityDiff(prevVisible, config.visible);
      renderWorkspace();
      closeSettings();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && expandedId) collapseExpandedWidget();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea') && historyStack.length > 0) {
        e.preventDefault();
        undoLayout();
      }
    });

    window.addEventListener('resize', scheduleSolve);
    document.addEventListener('visibilitychange', () => {
      const hidden = document.visibilityState !== 'visible';
      document.body.classList.toggle('paused-anim', hidden);
      document.body.classList.toggle('bg-sleep', hidden);
      if (!hidden) scheduleSolve();
    });

    renderWorkspace();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.FlowWorkspace = {
    registerWidget,
    registerExternalModule,
    setWidgetVisible,
    setExternalModuleVisible,
    restoreHomeLayout,
    undoLayout,
    expandWidget,
    collapseExpandedWidget,
    solveLayout: scheduleSolve,
    getCardElement: (id) => mountedCards.get(id) || null,
    getFooterElement: (id) => mountedCards.get(id)?.querySelector('.fw-w-foot') || null,
    getWidgetMode: (id) => cardMetrics.get(id)?.mode || 'normal',
    on,
    off,
    emit,
    getConfig: () => structuredClone(config),
    renderWorkspace
  };
})();
