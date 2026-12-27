/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Архитектура: 3 режима карточек (Пульт / Рабочий / Полный) + веса высоты у всех карточек.
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'flow_workplace_layout_permanent';
  const BACKUP_KEY = 'flow_workplace_layout_backup';
  const LEGACY_KEYS = [
    'flow_workplace_config_v17',
    'flow_workplace_config_v16',
    'flow_workplace_config_v15'
  ];

  const SECRET_STORAGE_PREFIXES = ['flow_vault_'];

  const COMPACT_BAR_WIDGETS = new Set(['media-header', 'favorites']);

  const MIN_WIDGET_HEIGHTS = {
    'timer': 120,
    'health': 130,
    'pomodoro': 120,
    'media-header': 64,
    'favorites': 88,
    'radio': 130,
    'player': 130
  };

  // Пороги высоты (px) для переключения режимов:
  // < mini: режим "Пульт" (mini)
  // mini..full: режим "Рабочий" (normal)
  // >= full: режим "Полный" (full)
  const SIZE_THRESHOLDS = {
    'timer':        { mini: 225, full: 455 },
    'health':       { mini: 205, full: 350 },
    'pomodoro':     { mini: 225, full: 430 },
    'media-header': { mini: 115, full: 175 },
    'favorites':    { mini: 115, full: 175 },
    'radio':        { mini: 185, full: 340 },
    'player':       { mini: 185, full: 340 }
  };

  const SIZE_LABELS = {
    mini: 'Пульт',
    normal: 'Рабочий',
    full: 'Полный'
  };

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
    if (n <= 4) return Math.round(n);
    return Math.max(1, Math.min(4, Math.round(n / 4)));
  }

  function buildHomeConfig() {
    return {
      locked: false,
      colMode: 'auto',
      columns: [
        ['timer', 'health'],
        ['media-header', 'radio'],
        ['favorites', 'player'],
        []
      ],
      spans: {
        'timer': 1,
        'health': 1,
        'media-header': 1,
        'favorites': 1,
        'radio': 1,
        'player': 1
      },
      weights: {
        'timer': 1,
        'health': 1,
        'media-header': 1,
        'favorites': 1,
        'radio': 1,
        'player': 1
      },
      spanStarts: {},
      pinnedSlots: {},
      visible: {
        'timer': true,
        'health': true,
        'media-header': true,
        'favorites': true,
        'radio': true,
        'player': true
      }
    };
  }

  let config = loadConfig();
  const widgets = new Map();
  const externalModules = new Map();
  const mountedCards = new Map();
  const bus = new Map();
  const historyStack = [];
  const MAX_HISTORY = 30;

  let draggedId = null;
  let expandedId = null;
  let expandedPlaceholder = null;
  let lastMovedId = null;

  function applyCardSizeMode(card, id, heightPx) {
    if (!card || !id) return;
    const pill = card.querySelector('[data-role="size-pill"]');

    if (card.classList.contains('is-expanded-overlay')) {
      card.dataset.size = 'full';
      card.classList.remove('is-condensed');
      if (pill) pill.textContent = SIZE_LABELS.full;
      return;
    }

    const def = widgets.get(id);
    const th = (def && def.thresholds) || SIZE_THRESHOLDS[id] || { mini: 185, full: 360 };
    let mode = 'normal';
    if (heightPx > 0 && heightPx < th.mini) {
      mode = 'mini';
    } else if (heightPx >= th.full) {
      mode = 'full';
    }

    if (card.dataset.size !== mode) {
      card.dataset.size = mode;
    }
    if (pill && pill.textContent !== SIZE_LABELS[mode]) {
      pill.textContent = SIZE_LABELS[mode];
    }
    card.classList.toggle('is-condensed', mode === 'mini');
  }

  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const card = entry.target;
          const id = card.dataset.widgetId;
          if (!id) continue;
          const h = entry.contentRect ? entry.contentRect.height : card.offsetHeight;
          applyCardSizeMode(card, id, h);
        }
      })
    : null;

  // --- 1. Шина событий между модулями ---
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
      try {
        fn(payload);
      } catch (e) {
        console.error('[FlowWorkspace] Ошибка в обработчике события:', event, e);
      }
    });
  }

  // --- 2. История шагов (Undo) ---
  function pushHistory() {
    const snapshot = JSON.stringify(config);
    if (historyStack.length && historyStack[historyStack.length - 1] === snapshot) {
      return;
    }
    historyStack.push(snapshot);
    if (historyStack.length > MAX_HISTORY) {
      historyStack.shift();
    }
    updateToolbarUI();
  }

  function notifyVisibilityDiff(prevVisible, nextVisible) {
    widgets.forEach((def, id) => {
      const wasVis = Boolean(prevVisible[id]);
      const isVis = Boolean(nextVisible[id]);
      if (wasVis !== isVis && typeof def.onToggle === 'function') {
        try {
          def.onToggle(isVis);
        } catch (e) {
          console.error('[FlowWorkspace] Ошибка в onToggle виджета:', id, e);
        }
      }
    });
    externalModules.forEach((mod, id) => {
      if (typeof nextVisible[id] === 'boolean' && mod.visible !== nextVisible[id]) {
        mod.visible = nextVisible[id];
        if (typeof mod.onToggle === 'function') {
          try {
            mod.onToggle(mod.visible);
          } catch (e) {}
        }
      }
    });
  }

  function undoLayout() {
    if (!historyStack.length) return;
    collapseExpandedWidget();
    const prevRaw = historyStack.pop();
    try {
      const prevVisible = { ...config.visible };
      const parsed = JSON.parse(prevRaw);
      config = sanitizeConfig(parsed);
      saveConfig();
      notifyVisibilityDiff(prevVisible, config.visible);
      renderWorkspace();
    } catch (e) {}
    updateToolbarUI();
  }

  // --- 3. Сохранение и восстановление конфигурации ---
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
        for (const legacyKey of LEGACY_KEYS) {
          const legacyRaw = localStorage.getItem(legacyKey);
          if (legacyRaw) {
            raw = legacyRaw;
            break;
          }
        }
      }
      LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
      if (!raw) return buildHomeConfig();
      const cfg = sanitizeConfig(JSON.parse(raw));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
      return cfg;
    } catch (e) {
      return buildHomeConfig();
    }
  }

  function saveConfig() {
    try {
      while (config.columns.length > 4 && config.columns[config.columns.length - 1].length === 0) {
        config.columns.pop();
      }
      const serialized = JSON.stringify(config);
      localStorage.setItem(STORAGE_KEY, serialized);
      localStorage.setItem(BACKUP_KEY, serialized);
    } catch (e) {}
  }

  function registerExternalModule(def) {
    if (!def || !def.id) return;
    const savedVis = typeof config.visible[def.id] === 'boolean'
      ? config.visible[def.id]
      : (def.visible !== false);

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
  }

  function setExternalModuleVisible(id, isVisible) {
    const mod = externalModules.get(id);
    const nextVis = Boolean(isVisible);
    config.visible[id] = nextVis;
    saveConfig();
    if (!mod || mod.visible === nextVis) return;
    mod.visible = nextVis;
    if (typeof mod.onToggle === 'function') {
      try {
        mod.onToggle(nextVis);
      } catch (e) {}
    }
  }

  // --- 4. Управление сеткой, весами высоты и перемещениями ---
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
    if ([2, 3, 4].includes(config.colMode)) {
      return config.colMode;
    }
    if (visibleIds.length <= 1) return 1;

    let maxUsedCol = visibleIds.length <= 2 ? 2 : 3;

    const hasCol4Narrow = (config.columns[3] || []).some(
      (id) => config.visible[id] && widgets.has(id) && (Number(config.spans[id]) || 1) === 1
    );
    if (hasCol4Narrow) {
      maxUsedCol = 4;
    }

    visibleIds.forEach((id) => {
      const span = Math.max(1, Number(config.spans[id]) || 1);
      if (span > 1) {
        const loc = findWidgetLocation(id);
        const start = Number(config.spanStarts[id]) || (loc ? loc.colIdx + 1 : 1);
        const rightEdge = Math.min(4, start + span - 1);
        if (rightEdge > maxUsedCol) {
          maxUsedCol = rightEdge;
        }
      }
      const pin = config.pinnedSlots[id];
      if (pin && typeof pin.col === 'number' && pin.col + 1 > maxUsedCol) {
        maxUsedCol = Math.min(4, pin.col + 1);
      }
    });

    return maxUsedCol;
  }
  function getMinHeightForWidget(id) {
    const def = widgets.get(id);
    if (def && typeof def.minHeight === 'number') return def.minHeight;
    return MIN_WIDGET_HEIGHTS[id] || 120;
  }

  function canFitInColumn(widgetId, targetColIdx) {
    if (targetColIdx < 0) return true;
    const span = Math.max(1, Number(config.spans[widgetId]) || 1);
    if (span > 1) return true;

    const board = document.querySelector('.fw-board');
    const availableH = board ? board.clientHeight : Math.max(540, window.innerHeight - 80);
    const gap = 12;

    const currentItems = (config.columns[targetColIdx] || []).filter(
      (id) => config.visible[id] && widgets.has(id) && (Number(config.spans[id]) || 1) === 1 && !config.pinnedSlots[id] && id !== widgetId
    );
    const nextItems = [...currentItems, widgetId];

    const totalMinH = nextItems.reduce((sum, id) => sum + getMinHeightForWidget(id), 0)
      + Math.max(0, nextItems.length - 1) * gap;

    return totalMinH <= availableH;
  }

  function changeWidgetWeight(widgetId, delta) {
    const def = widgets.get(widgetId);
    if (!def) return;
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

    if (locA.colIdx === locB.colIdx) {
      const col = config.columns[locA.colIdx];
      col[locA.itemIdx] = idB;
      col[locB.itemIdx] = idA;
    } else {
      config.columns[locA.colIdx][locA.itemIdx] = idB;
      config.columns[locB.colIdx][locB.itemIdx] = idA;
    }

    const pinA = config.pinnedSlots[idA] ? { ...config.pinnedSlots[idA] } : null;
    const pinB = config.pinnedSlots[idB] ? { ...config.pinnedSlots[idB] } : null;
    if (pinB) config.pinnedSlots[idA] = pinB; else delete config.pinnedSlots[idA];
    if (pinA) config.pinnedSlots[idB] = pinA; else delete config.pinnedSlots[idB];

    const spanA = Math.max(1, Number(config.spans[idA]) || 1);
    const spanB = Math.max(1, Number(config.spans[idB]) || 1);
    const startA = Number(config.spanStarts[idA]) || (locA.colIdx + 1);
    const startB = Number(config.spanStarts[idB]) || (locB.colIdx + 1);
    const maxCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;

    if (spanA > 1) {
      config.spanStarts[idA] = Math.max(1, Math.min(maxCols - spanA + 1, startB));
    } else {
      delete config.spanStarts[idA];
    }

    if (spanB > 1) {
      config.spanStarts[idB] = Math.max(1, Math.min(maxCols - spanB + 1, startA));
    } else {
      delete config.spanStarts[idB];
    }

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
    if (loc) {
      config.columns[loc.colIdx].splice(loc.itemIdx, 1);
    }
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
      if (loc) {
        config.columns[loc.colIdx].splice(loc.itemIdx, 1);
      }
      while (config.columns.length > 3 && config.columns[config.columns.length - 1].length === 0) {
        config.columns.pop();
      }
      config.columns.unshift([widgetId]);

      Object.keys(config.spanStarts).forEach((k) => {
        if (k !== widgetId) config.spanStarts[k] = Math.min(4, (Number(config.spanStarts[k]) || 1) + 1);
      });
      Object.keys(config.pinnedSlots).forEach((k) => {
        if (config.pinnedSlots[k]) config.pinnedSlots[k].col = Math.min(3, (config.pinnedSlots[k].col || 0) + 1);
      });

      const span = Math.max(1, Number(config.spans[widgetId]) || 1);
      if (span > 1) {
        config.spanStarts[widgetId] = 1;
      } else {
        delete config.spanStarts[widgetId];
      }

      if ([2, 3].includes(config.colMode)) {
        const activeCols = config.columns.filter((c) => c.some((id) => config.visible[id] && widgets.has(id))).length;
        if (activeCols > config.colMode) {
          config.colMode = Math.min(4, activeCols);
        }
      }

      lastMovedId = widgetId;
      saveConfig();
      renderWorkspace();
      return true;
    }

    ensureColumnCapacity(targetColIdx + 1);
    const loc = findWidgetLocation(widgetId);
    const span = Math.max(1, Number(config.spans[widgetId]) || 1);
    const wasPinned = Boolean(config.pinnedSlots[widgetId]);

    if (span === 1 && (!loc || loc.colIdx !== targetColIdx || wasPinned) && !canFitInColumn(widgetId, targetColIdx)) {
      return false;
    }

    pushHistory();
    delete config.pinnedSlots[widgetId];

    if (loc) {
      config.columns[loc.colIdx].splice(loc.itemIdx, 1);
      if (loc.colIdx === targetColIdx && targetItemIdx !== null && loc.itemIdx < targetItemIdx) {
        targetItemIdx = Math.max(0, targetItemIdx - 1);
      }
    }
    const col = config.columns[targetColIdx];
    if (targetItemIdx === null || targetItemIdx >= col.length) {
      col.push(widgetId);
    } else {
      col.splice(Math.max(0, targetItemIdx), 0, widgetId);
    }

    if ([2, 3].includes(config.colMode) && targetColIdx + 1 > config.colMode) {
      config.colMode = Math.min(4, targetColIdx + 1);
    }

    if (span > 1) {
      const maxAllowedCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
      const clampedSpan = Math.min(maxAllowedCols, span);
      const desiredStart = forceWideStart !== null ? forceWideStart : (targetColIdx + 1);
      const newStart = Math.max(1, Math.min(maxAllowedCols - clampedSpan + 1, desiredStart));
      config.spans[widgetId] = clampedSpan;
      config.spanStarts[widgetId] = newStart;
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
    const homeCol1Based = loc ? loc.colIdx + 1 : 1;

    const currentSpan = Math.min(4, Math.max(1, Number(config.spans[widgetId]) || 1));
    const currentStart = currentSpan > 1
      ? (Number(config.spanStarts[widgetId]) || homeCol1Based)
      : homeCol1Based;

    const maxAllowedCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;

    if (delta > 0) {
      const nextSpan = Math.min(maxAllowedCols, currentSpan + 1);
      if (nextSpan === currentSpan) return;
      pushHistory();
      delete config.pinnedSlots[widgetId];

      const desiredEnd = currentStart + nextSpan - 1;
      if (desiredEnd <= maxAllowedCols) {
        config.spans[widgetId] = nextSpan;
        config.spanStarts[widgetId] = currentStart;
      } else {
        config.spans[widgetId] = nextSpan;
        config.spanStarts[widgetId] = Math.max(1, maxAllowedCols - nextSpan + 1);
      }
    } else if (delta < 0) {
      const nextSpan = Math.max(1, currentSpan - 1);
      if (nextSpan === currentSpan) return;
      pushHistory();
      delete config.pinnedSlots[widgetId];

      config.spans[widgetId] = nextSpan;
      if (nextSpan === 1) {
        delete config.spanStarts[widgetId];
      } else {
        const nextCols = getEffectiveColumnCount(visibleIds);
        config.spanStarts[widgetId] = Math.min(currentStart, Math.max(1, nextCols - nextSpan + 1));
      }
    }

    lastMovedId = widgetId;
    saveConfig();
    renderWorkspace();
  }

  function restoreHomeLayout() {
    collapseExpandedWidget();
    pushHistory();
    const currentVisible = { ...config.visible };
    const currentLocked = config.locked;
    config = buildHomeConfig();
    config.locked = currentLocked;

    Object.entries(currentVisible).forEach(([id, vis]) => {
      if (typeof vis === 'boolean') {
        config.visible[id] = vis;
      }
    });

    widgets.forEach((def, id) => {
      if (!findWidgetLocation(id)) {
        const home = HOME_SLOTS[id];
        const targetCol = home ? home.col : 2;
        ensureColumnCapacity(targetCol + 1);
        config.columns[targetCol].push(id);
      }
      if (def.defaultSpan > 1) {
        config.spans[id] = def.defaultSpan;
      }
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
    const prevVis = Boolean(config.visible[id]);
    if (prevVis === nextVis) return;

    if (!nextVis && expandedId === id) {
      collapseExpandedWidget();
    }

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
      try {
        def.onToggle(nextVis);
      } catch (e) {
        console.error('[FlowWorkspace] Ошибка в onToggle виджета:', id, e);
      }
    }
    renderWorkspace();
  }

  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    const normalizedSpan = normalizeDefaultSpan(def.defaultSpan);
    const isFirstSeen = !findWidgetLocation(def.id) && typeof config.visible[def.id] !== 'boolean';

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      defaultSpan: normalizedSpan,
      isCompactBar: Boolean(def.isCompactBar) || COMPACT_BAR_WIDGETS.has(def.id),
      minHeight: typeof def.minHeight === 'number' ? def.minHeight : MIN_WIDGET_HEIGHTS[def.id],
      thresholds: def.thresholds || SIZE_THRESHOLDS[def.id] || { mini: 185, full: 360 },
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount,
      onToggle: typeof def.onToggle === 'function' ? def.onToggle : null
    });

    if (!findWidgetLocation(def.id)) {
      const home = HOME_SLOTS[def.id];
      const targetCol = home ? home.col : 0;
      ensureColumnCapacity(targetCol + 1);
      if (home && typeof home.order === 'number') {
        config.columns[targetCol].splice(home.order, 0, def.id);
      } else {
        config.columns[targetCol].push(def.id);
      }
    }

    if (isFirstSeen || !config.spans[def.id]) {
      config.spans[def.id] = normalizedSpan;
    }

    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderWorkspace();
  }
  // --- 5. Раскрытие блока поверх фона и отрисовка карточек ---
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
    applyCardSizeMode(card, id, 9999);
    document.body.appendChild(card);
    backdrop.classList.add('open');

    const expBtn = card.querySelector('[data-act="expand"]');
    if (expBtn) {
      expBtn.textContent = '✕ Свернуть';
      expBtn.title = 'Закрыть окно просмотра';
    }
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
      if (effSpan > 1 || config.pinnedSlots[expandedId]) {
        card.classList.add('is-wide-card');
      }

      if (expandedPlaceholder && expandedPlaceholder.parentNode) {
        expandedPlaceholder.parentNode.insertBefore(card, expandedPlaceholder);
        expandedPlaceholder.remove();
      }
      const expBtn = card.querySelector('[data-act="expand"]');
      if (expBtn) {
        expBtn.textContent = '⤢';
        expBtn.title = 'Раскрыть / свернуть окно';
      }
      applyCardSizeMode(card, expandedId, card.offsetHeight);
    }
    expandedPlaceholder = null;
    if (backdrop) backdrop.classList.remove('open');
    expandedId = null;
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

    const weightControls = `
      <button type="button" class="fw-w-icon-btn" data-act="dec-h" title="Уменьшить долю высоты в столбце">↕−</button>
      <span class="fw-span-badge" data-role="weight-badge" title="Доля высоты в столбце">1x</span>
      <button type="button" class="fw-w-icon-btn" data-act="inc-h" title="Увеличить долю высоты в столбце">↕+</button>
    `;

    card.innerHTML = `
      <div class="fw-w-hdr">
        <div class="fw-w-title-wrap" title="Двойной клик — раскрыть полный интерфейс">
          <span class="fw-drag-handle" title="Перетащить блок">⋮⋮</span>
          <span class="fw-w-title">${escapeHtml(def.title)}</span>
          <span class="fw-condensed-pill" data-role="size-pill">Рабочий</span>
        </div>
        <div class="fw-w-actions">
          <button type="button" class="fw-w-icon-btn" data-act="expand" title="Раскрыть / свернуть окно">⤢</button>
          ${weightControls}
          <button type="button" class="fw-w-icon-btn" data-act="dec-w" title="Уменьшить ширину">−</button>
          <span class="fw-span-badge" data-role="span-badge">1/3</span>
          <button type="button" class="fw-w-icon-btn" data-act="inc-w" title="Увеличить ширину">+</button>
          <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть блок">✕</button>
        </div>
      </div>
      <div class="fw-w-body"></div>
    `;

    card.querySelector('.fw-w-hdr').addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      expandWidget(id);
    });

    card.addEventListener('click', (e) => {
      if (card.dataset.size !== 'mini' || card.classList.contains('is-expanded-overlay')) return;
      if (e.target.closest('button, input, select, textarea, a, [data-act], .fw-w-hdr')) return;
      expandWidget(id);
    });

    card.querySelector('[data-act="expand"]').addEventListener('click', (e) => {
      e.stopPropagation();
      expandWidget(id);
    });

    const decHBtn = card.querySelector('[data-act="dec-h"]');
    const incHBtn = card.querySelector('[data-act="inc-h"]');
    if (decHBtn) {
      decHBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        changeWidgetWeight(id, -1);
      });
    }
    if (incHBtn) {
      incHBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        changeWidgetWeight(id, 1);
      });
    }

    card.querySelector('[data-act="dec-w"]').addEventListener('click', (e) => {
      e.stopPropagation();
      changeWidgetSpan(id, -1);
    });

    card.querySelector('[data-act="inc-w"]').addEventListener('click', (e) => {
      e.stopPropagation();
      changeWidgetSpan(id, 1);
    });

    card.querySelector('[data-act="hide"]').addEventListener('click', (e) => {
      e.stopPropagation();
      setWidgetVisible(id, false);
    });

    card.addEventListener('dragstart', (e) => {
      if (config.locked || card.classList.contains('is-expanded-overlay')) {
        e.preventDefault();
        return;
      }
      if (e.target.closest('input, button, select, textarea, .pc-list, .pc-flist, .fw-t-llist, .fw-h-pane')) {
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
      const wasDragging = Boolean(draggedId);
      draggedId = null;
      card.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      if (wasDragging) {
        renderWorkspace();
      }
    });

    card.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      const targetLoc = findWidgetLocation(id);
      if (!targetLoc) return;
      const sourceLoc = findWidgetLocation(draggedId);
      const targetSpan = Math.max(1, Number(config.spans[id]) || 1);
      const draggedSpan = Math.max(1, Number(config.spans[draggedId]) || 1);

      if ((targetSpan > 1 && draggedSpan > 1) || config.pinnedSlots[id]) {
        card.classList.add('is-drag-over');
        card.classList.remove('is-full-reject');
        return;
      }

      const wasWide = draggedSpan > 1;
      const sameCol = !wasWide && !config.pinnedSlots[draggedId] && sourceLoc && sourceLoc.colIdx === targetLoc.colIdx;
      if (sameCol || canFitInColumn(draggedId, targetLoc.colIdx)) {
        card.classList.add('is-drag-over');
        card.classList.remove('is-full-reject');
      } else {
        card.classList.add('is-full-reject');
        card.classList.remove('is-drag-over');
      }
    });

    card.addEventListener('dragleave', (e) => {
      if (card.contains(e.relatedTarget)) return;
      card.classList.remove('is-drag-over', 'is-full-reject');
    });

    card.addEventListener('drop', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      e.stopPropagation();
      const currentDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();

      const targetLoc = findWidgetLocation(id);
      if (!targetLoc) return;

      const targetSpan = Math.max(1, Number(config.spans[id]) || 1);
      const draggedSpan = Math.max(1, Number(config.spans[currentDrag]) || 1);
      const rect = card.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

      if (config.pinnedSlots[id] || (targetSpan > 1 && draggedSpan > 1)) {
        swapWidgets(currentDrag, id);
        return;
      }

      if (targetSpan > 1 && draggedSpan === 1 && relX <= 0.35) {
        const targetStart = Number(config.spanStarts[id]) || (targetLoc.colIdx + 1);
        if (targetStart > 1) {
          moveWidgetTo(currentDrag, targetStart - 2, null);
          return;
        } else if (targetSpan < 4) {
          pushHistory();
          config.spanStarts[id] = 2;
          moveWidgetTo(currentDrag, 0, null);
          return;
        }
      }

      moveWidgetTo(currentDrag, targetLoc.colIdx, targetLoc.itemIdx);
    });

    if (resizeObserver) {
      resizeObserver.observe(card);
    }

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
      const sourceLoc = findWidgetLocation(draggedId);
      const wasWide = (Number(config.spans[draggedId]) || 1) > 1;
      const sameCol = colIdx >= 0 && !wasWide && !config.pinnedSlots[draggedId] && sourceLoc && sourceLoc.colIdx === colIdx;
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
      const colEl = zone.closest('.fw-col');
      if (colEl) colEl.classList.remove('is-full-reject');
    });

    zone.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      const currentDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      moveWidgetTo(currentDrag, colIdx, null);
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
      if (config.locked || !draggedId) return;
      e.preventDefault();
      slot.classList.add('is-over');
    });

    slot.addEventListener('dragleave', () => {
      slot.classList.remove('is-over');
    });

    slot.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      const currentDrag = draggedId;
      draggedId = null;
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
      pinWidgetToGap(currentDrag, row1Based, realColIdx);
    });

    return slot;
  }

  function prepareCard(id, visibleColCount, gridMeta) {
    const def = widgets.get(id);
    const rawSpan = Math.max(1, Number(config.spans[id]) || 1);
    const effectiveSpan = gridMeta ? gridMeta.mappedSpan : Math.min(visibleColCount, rawSpan);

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
      if (expandHeight) {
        card.style.flexGrow = String(wVal);
      } else {
        card.style.removeProperty('flex-grow');
      }
    }

    const wBadge = card.querySelector('[data-role="weight-badge"]');
    const decHBtn = card.querySelector('[data-act="dec-h"]');
    const incHBtn = card.querySelector('[data-act="inc-h"]');
    if (wBadge) wBadge.textContent = `${wVal}x`;
    if (decHBtn) decHBtn.disabled = wVal <= 1;
    if (incHBtn) incHBtn.disabled = wVal >= 3;

    const badge = card.querySelector('[data-role="span-badge"]');
    if (badge) badge.textContent = `${effectiveSpan}/${visibleColCount}`;

    const maxAllowedCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
    const decBtn = card.querySelector('[data-act="dec-w"]');
    const incBtn = card.querySelector('[data-act="inc-w"]');
    if (decBtn) decBtn.disabled = effectiveSpan <= 1;
    if (incBtn) incBtn.disabled = effectiveSpan >= maxAllowedCols;

    return { card, isNew, def, effectiveSpan };
  }

  function renderWorkspace() {
    const board = document.getElementById('fw-grid');
    if (!board) return;

    collapseExpandedWidget();

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const baseColCount = getEffectiveColumnCount(visibleIds);
    const isDragging = Boolean(draggedId && !config.locked);
    const maxDragRightCols = isDragging
      ? (config.colMode === 4 ? 4 : Math.min(3, Math.max(2, visibleIds.length)))
      : 0;
    const rawColCount = Math.max(baseColCount, maxDragRightCols);
    ensureColumnCapacity(rawColCount);

    for (const [id, cardEl] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        if (resizeObserver) resizeObserver.unobserve(cardEl);
        cardEl.remove();
        mountedCards.delete(id);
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
            const homeStart = Math.min(rawColCount, c + 1);
            const start = Math.max(1, Math.min(rawColCount - eff + 1, Number(config.spanStarts[id]) || homeStart));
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
      const targetBucket = Math.min(c, rawColCount - 1);
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id) && !seenUpper.has(id)) {
          bucketItems[targetBucket].push(id);
        }
      });
    }

    let highestOccupiedCol = 1;
    for (let c1 = 1; c1 <= rawColCount; c1++) {
      const hasNarrow = bucketItems[c1 - 1].length > 0;
      const hasUpperCover = upperEntries.some((w) => c1 >= w.start && c1 < w.start + w.span);
      if (hasNarrow || hasUpperCover) {
        highestOccupiedCol = c1;
      }
    }

    const nonEmptyCols = [];
    for (let c1 = 1; c1 <= highestOccupiedCol; c1++) {
      nonEmptyCols.push(c1);
    }

    if (isDragging) {
      const maxAllowedDragCols = config.colMode === 4 ? 4 : Math.min(3, Math.max(2, visibleIds.length));
      if (nonEmptyCols.length < maxAllowedDragCols && !nonEmptyCols.includes(0)) {
        nonEmptyCols.unshift(0);
      }
      for (let c1 = 1; c1 <= maxAllowedDragCols; c1++) {
        if (nonEmptyCols.length >= maxAllowedDragCols) break;
        if (!nonEmptyCols.includes(c1)) {
          nonEmptyCols.push(c1);
        }
      }
    }

    if (nonEmptyCols.length === 0 && rawColCount > 0) {
      nonEmptyCols.push(1);
    }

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
      const coveredMapped = [];
      for (let k = entry.start; k < entry.start + entry.span; k++) {
        if (colMap.has(k)) coveredMapped.push(colMap.get(k));
      }
      entry.mappedStart = coveredMapped.length ? Math.min(...coveredMapped) : 1;
      entry.mappedSpan = Math.max(1, coveredMapped.length);

      let r = 0;
      while (r < 50) {
        if (!rowOccupiedCols[r]) rowOccupiedCols[r] = new Set();
        let conflict = false;
        for (let k = entry.mappedStart; k < entry.mappedStart + entry.mappedSpan; k++) {
          if (rowOccupiedCols[r].has(k)) {
            conflict = true;
            break;
          }
        }
        if (!conflict) {
          for (let k = entry.mappedStart; k < entry.mappedStart + entry.mappedSpan; k++) {
            rowOccupiedCols[r].add(k);
            if (r + 1 > maxRowPerCol[k]) maxRowPerCol[k] = r + 1;
          }
          entry.row = r + 1;
          break;
        }
        r++;
      }
    });

    pinnedNext.forEach((entry) => {
      entry.mappedStart = colMap.get(entry.start) || 1;
      entry.mappedSpan = 1;
      let r = Math.max(0, (entry.desiredRow || 1) - 1);
      while (r < 50) {
        if (!rowOccupiedCols[r]) rowOccupiedCols[r] = new Set();
        if (!rowOccupiedCols[r].has(entry.mappedStart)) {
          rowOccupiedCols[r].add(entry.mappedStart);
          if (r + 1 > maxRowPerCol[entry.mappedStart]) maxRowPerCol[entry.mappedStart] = r + 1;
          entry.row = r + 1;
          break;
        }
        r++;
      }
    });

    const wideRowCount = rowOccupiedCols.length;
    const totalRows = wideRowCount + 1;
    const anyNarrowWidgets = nonEmptyCols.some((origC1) => origC1 >= 1 && bucketItems[origC1 - 1].length > 0);

    if (wideRowCount > 0 && !anyNarrowWidgets) {
      board.style.gridTemplateRows = Array(wideRowCount).fill('minmax(0, 1fr)').join(' ');
    } else if (wideRowCount > 0) {
      board.style.gridTemplateRows = Array(wideRowCount).fill('minmax(min-content, auto)').join(' ') + ' minmax(0, 1fr)';
    } else {
      board.style.gridTemplateRows = 'minmax(0, 1fr)';
    }

    [...wideFirst, ...pinnedNext].forEach((entry) => {
      const { card, isNew, def } = prepareCard(entry.id, visibleColCount, entry);
      board.appendChild(card);
      if (isNew) {
        def.mount(card.querySelector('.fw-w-body'), card);
      }
    });

    for (let r = 0; r < wideRowCount; r++) {
      const occ = rowOccupiedCols[r] || new Set();
      nonEmptyCols.forEach((origC1, idx) => {
        if (origC1 < 1) return;
        const mappedC1 = idx + 1;
        const colStartsAtRow = maxRowPerCol[mappedC1] + 1;
        if (!occ.has(mappedC1) && colStartsAtRow > r + 1) {
          board.appendChild(createGapSlot(r + 1, mappedC1, origC1 - 1));
        }
      });
    }

    nonEmptyCols.forEach((origC1, idx) => {
      const mappedC1 = idx + 1;
      const realColIdx = origC1 - 1;
      const startRow = maxRowPerCol[mappedC1] + 1;
      const spanRows = Math.max(1, totalRows - startRow + 1);

      const colEl = document.createElement('div');
      colEl.className = 'fw-col';
      colEl.dataset.colIdx = String(realColIdx);
      colEl.style.gridColumn = `${mappedC1} / span 1`;
      colEl.style.gridRow = `${startRow} / span ${spanRows}`;

      colEl.addEventListener('dragover', (e) => {
        if (config.locked || !draggedId) return;
        e.preventDefault();
      });

      colEl.addEventListener('drop', (e) => {
        if (config.locked || !draggedId) return;
        if (e.target.closest('.fw-widget') || e.target.closest('.fw-drop-zone') || e.target.closest('.fw-gap-slot')) return;
        e.preventDefault();
        const currentDrag = draggedId;
        draggedId = null;
        document.body.classList.remove('is-dragging-widget');
        clearDragFeedback();
        moveWidgetTo(currentDrag, realColIdx, null);
      });

      const items = realColIdx >= 0 ? bucketItems[realColIdx] : [];
      colEl.dataset.items = String(items.length);

      let hasFlex = false;
      items.forEach((id) => {
        const { card, isNew, def } = prepareCard(id, visibleColCount, null);
        if (!def.isCompactBar) hasFlex = true;
        colEl.appendChild(card);
        if (isNew) {
          def.mount(card.querySelector('.fw-w-body'), card);
        }
      });

      colEl.classList.toggle('has-flex-widget', hasFlex);
      colEl.appendChild(createDropZone(realColIdx));
      board.appendChild(colEl);
    });

    lastMovedId = null;
  }

  // --- 6. Верхняя панель, модальное окно и JSON-бэкап ---
  function updateToolbarUI() {
    const undoBtn = document.getElementById('fw-undo-btn');
    if (undoBtn) {
      undoBtn.disabled = historyStack.length === 0;
      undoBtn.title = historyStack.length > 0
        ? `Отменить последнее действие (доступно шагов: ${historyStack.length})`
        : 'Нет действий для отмены';
    }

    const lockBtn = document.getElementById('fw-lock-btn');
    if (lockBtn) {
      lockBtn.textContent = config.locked ? '🔒 Сетка закрыта' : '🔓 Сетка открыта';
      lockBtn.classList.toggle('is-locked', config.locked);
    }

    const colsBtn = document.getElementById('fw-cols-btn');
    if (colsBtn) {
      const label = config.colMode === 'auto' ? 'Авто' : `${config.colMode} кол.`;
      colsBtn.textContent = `📐 Колонки: ${label}`;
    }
  }

  function cycleColumnMode() {
    pushHistory();
    const order = ['auto', 2, 3, 4];
    const next = order[(order.indexOf(config.colMode) + 1) % order.length];
    config.colMode = next;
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
      const isVis = Boolean(config.visible[def.id]);
      const loc = findWidgetLocation(def.id);
      const span = Math.min(colCount, Math.max(1, Number(config.spans[def.id]) || 1));
      const info = span > 1 ? `Ширина: ${span}/${colCount} кол.` : loc ? `Столбец ${loc.colIdx + 1}` : 'Не размещён';
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-col-badge">${info}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        setWidgetVisible(def.id, e.target.checked);
      });
      list.appendChild(row);
    });

    externalModules.forEach((mod) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      const isVis = Boolean(config.visible[mod.id]);
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(mod.title)}</span>
        </span>
        <span class="fw-modal-col-badge">${escapeHtml(mod.badge)}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        setExternalModuleVisible(mod.id, e.target.checked);
      });
      list.appendChild(row);
    });

    modal.classList.add('open');
  }

  function closeSettings() {
    const modal = document.getElementById('fw-settings-modal');
    if (modal) modal.classList.remove('open');
  }

  function exportJson(includePersonalData = false) {
    const payload = {
      app: 'Flow Workplace',
      version: 24,
      exportMode: includePersonalData ? 'full-backup' : 'layout-only',
      exportedAt: new Date().toISOString(),
      workspaceConfig: config
    };

    if (includePersonalData) {
      payload.storage = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith('flow_')) continue;
        if (k === STORAGE_KEY || k === BACKUP_KEY) continue;
        if (SECRET_STORAGE_PREFIXES.some((prefix) => k.startsWith(prefix))) continue;
        payload.storage[k] = localStorage.getItem(k);
      }
    }

    const prefixName = includePersonalData ? 'flow-workplace-backup' : 'flow-workplace-layout';
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${prefixName}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = JSON.parse(e.target.result);
        if (data && data.storage && typeof data.storage === 'object') {
          Object.entries(data.storage).forEach(([k, v]) => {
            if (!k.startsWith('flow_') || typeof v !== 'string') return;
            if (SECRET_STORAGE_PREFIXES.some((prefix) => k.startsWith(prefix))) return;
            localStorage.setItem(k, v);
          });
        }
        if (data && data.workspaceConfig) {
          const sanitized = sanitizeConfig(data.workspaceConfig);
          localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
          localStorage.setItem(BACKUP_KEY, JSON.stringify(sanitized));
        }
        window.location.reload();
      } catch (err) {
        alert('Ошибка чтения JSON-файла конфигурации.');
      }
    };
    reader.readAsText(file);
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function init() {
    const undoBtn = document.getElementById('fw-undo-btn');
    const homeBtn = document.getElementById('fw-home-btn');
    const colsBtn = document.getElementById('fw-cols-btn');
    const lockBtn = document.getElementById('fw-lock-btn');
    const settingsBtn = document.getElementById('fw-settings-btn');
    const closeBtn = document.getElementById('fw-modal-close');
    const modalBg = document.getElementById('fw-settings-modal');
    const cardBackdrop = document.getElementById('fw-card-backdrop');
    const exportLayoutBtn = document.getElementById('fw-export-layout');
    const exportBackupBtn = document.getElementById('fw-export-backup');
    const importBtn = document.getElementById('fw-import-json');
    const importFile = document.getElementById('fw-import-file');
    const resetBtn = document.getElementById('fw-reset-layout');

    if (undoBtn) undoBtn.addEventListener('click', undoLayout);
    if (homeBtn) homeBtn.addEventListener('click', restoreHomeLayout);
    if (colsBtn) colsBtn.addEventListener('click', cycleColumnMode);
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        config.locked = !config.locked;
        saveConfig();
        renderWorkspace();
      });
    }
    if (settingsBtn) settingsBtn.addEventListener('click', openSettings);
    if (closeBtn) closeBtn.addEventListener('click', closeSettings);
    if (modalBg) {
      modalBg.addEventListener('click', (e) => {
        if (e.target === modalBg) closeSettings();
      });
    }
    if (cardBackdrop) {
      cardBackdrop.addEventListener('click', collapseExpandedWidget);
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && expandedId) {
        collapseExpandedWidget();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.closest('input, textarea')) {
        if (historyStack.length > 0) {
          e.preventDefault();
          undoLayout();
        }
      }
    });
    if (exportLayoutBtn) exportLayoutBtn.addEventListener('click', () => exportJson(false));
    if (exportBackupBtn) exportBackupBtn.addEventListener('click', () => exportJson(true));
    if (importBtn && importFile) {
      importBtn.addEventListener('click', () => importFile.click());
      importFile.addEventListener('change', (e) => {
        importJson(e.target.files[0]);
        importFile.value = '';
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        collapseExpandedWidget();
        pushHistory();
        const prevVisible = { ...config.visible };
        config = buildHomeConfig();
        externalModules.forEach((mod, id) => {
          config.visible[id] = true;
        });
        saveConfig();
        for (const card of mountedCards.values()) {
          if (resizeObserver) resizeObserver.unobserve(card);
          card.remove();
        }
        mountedCards.clear();
        notifyVisibilityDiff(prevVisible, config.visible);
        renderWorkspace();
        closeSettings();
      });
    }

    document.addEventListener('visibilitychange', () => {
      const hidden = document.visibilityState !== 'visible';
      document.body.classList.toggle('paused-anim', hidden);
      document.body.classList.toggle('bg-sleep', hidden);
    });

    renderWorkspace();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.FlowWorkspace = {
    registerWidget,
    registerExternalModule,
    setWidgetVisible,
    setExternalModuleVisible,
    restoreHomeLayout,
    undoLayout,
    expandWidget,
    collapseExpandedWidget,
    getCardElement: (id) => mountedCards.get(id) || null,
    on,
    off,
    emit,
    getConfig: () => structuredClone(config),
    renderWorkspace
  };
})();
