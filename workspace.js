/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Часть 1: Состояние, шина событий, история шагов (Undo), JSON и математика сетки.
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
    'timer': 135,
    'pomodoro': 135,
    'media-header': 64,
    'favorites': 88,
    'radio': 130,
    'player': 130
  };

  const CONDENSE_HEIGHTS = {
    'timer': 335,
    'pomodoro': 300,
    'media-header': 68,
    'favorites': 92,
    'radio': 175,
    'player': 175
  };

  const HOME_SLOTS = {
    'timer': { col: 0, order: 0 },
    'pomodoro': { col: 0, order: 1 },
    'media-header': { col: 1, order: 0 },
    'radio': { col: 1, order: 1 },
    'favorites': { col: 2, order: 0 },
    'player': { col: 2, order: 1 }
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
        ['timer'],
        ['media-header', 'radio'],
        ['favorites', 'player'],
        []
      ],
      spans: {
        'timer': 1,
        'media-header': 1,
        'favorites': 1,
        'radio': 1,
        'player': 1
      },
      spanStarts: {},
      pinnedSlots: {},
      visible: {
        'timer': true,
        'media-header': true,
        'favorites': true,
        'radio': true,
        'player': true
      }
    };
  }

  let config = loadConfig();
  const widgets = new Map();
  const mountedCards = new Map();
  const bus = new Map();
  const historyStack = [];
  const MAX_HISTORY = 30;

  let draggedId = null;
  let expandedId = null;
  let expandedPlaceholder = null;
  let lastMovedId = null;

  const resizeObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const card = entry.target;
          const id = card.dataset.widgetId;
          if (!id || card.classList.contains('is-expanded-overlay')) continue;
          const def = widgets.get(id);
          const threshold = (def && def.condenseHeight) || CONDENSE_HEIGHTS[id] || 175;
          const h = entry.contentRect ? entry.contentRect.height : card.offsetHeight;
          card.classList.toggle('is-condensed', h > 0 && h < threshold);
        }
      })
    : null;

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
  function collectAllFlowStorage(excludeSecrets = true) {
    const appData = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith('flow_')) continue;
        if (key === STORAGE_KEY || key === BACKUP_KEY || LEGACY_KEYS.includes(key)) continue;
        if (excludeSecrets && SECRET_STORAGE_PREFIXES.some((p) => key.startsWith(p))) continue;
        const val = localStorage.getItem(key);
        if (val !== null) {
          try { appData[key] = JSON.parse(val); } catch (e) { appData[key] = val; }
        }
      }
    } catch (e) {}
    return appData;
  }

  function applyAllFlowStorage(appData, excludeSecrets = true) {
    if (!appData || typeof appData !== 'object') return;
    try {
      Object.entries(appData).forEach(([key, val]) => {
        if (!key.startsWith('flow_')) return;
        if (key === STORAGE_KEY || key === BACKUP_KEY || LEGACY_KEYS.includes(key)) return;
        if (excludeSecrets && SECRET_STORAGE_PREFIXES.some((p) => key.startsWith(p))) return;
        localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
      });
    } catch (e) {}
  }

  function getActiveColumnCount() {
    if (typeof window !== 'undefined') {
      if (window.innerWidth <= 820) return 1;
      if (window.innerWidth <= 1180) return 2;
    }
    if (config.colMode !== 'auto') return config.colMode;

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    let hasCol3 = (config.columns[3] || []).some((id) => config.visible[id]);
    let maxNeed = visibleIds.length >= 6 ? 4 : 3;

    for (const id of visibleIds) {
      const span = Math.max(1, Math.min(4, Number(config.spans[id]) || 1));
      const startCol = Math.max(0, Math.min(3, Number(config.spanStarts[id]) || 0));
      if (span >= 4 || startCol + span >= 4) hasCol3 = true;
      maxNeed = Math.max(maxNeed, Math.min(4, startCol + span));
    }
    return hasCol3 ? 4 : Math.min(4, maxNeed);
  }

  function getWidgetLocation(id) {
    for (let c = 0; c < config.columns.length; c++) {
      const idx = config.columns[c].indexOf(id);
      if (idx !== -1) return { col: c, index: idx };
    }
    return null;
  }

  function ensureWidgetPlaced(id, def) {
    const loc = getWidgetLocation(id);
    if (!loc) {
      const preferredCol = typeof def.defaultCol === 'number'
        ? Math.max(0, Math.min(3, def.defaultCol))
        : (HOME_SLOTS[id] ? HOME_SLOTS[id].col : 0);
      while (config.columns.length <= preferredCol) config.columns.push([]);
      config.columns[preferredCol].push(id);
    }
    if (typeof config.visible[id] !== 'boolean') {
      config.visible[id] = def.defaultVisible !== false;
    }
    if (typeof config.spans[id] !== 'number') {
      config.spans[id] = normalizeDefaultSpan(def.defaultSpan);
    }
  }

  function moveWidgetToColumn(id, targetCol, targetIndex = -1) {
    if (config.locked) return;
    pushHistory();
    collapseExpandedWidget();
    const cur = getWidgetLocation(id);
    if (cur) config.columns[cur.col].splice(cur.index, 1);

    const safeCol = Math.max(0, Math.min(3, targetCol));
    while (config.columns.length <= safeCol) config.columns.push([]);
    const list = config.columns[safeCol];
    if (targetIndex >= 0 && targetIndex <= list.length) {
      list.splice(targetIndex, 0, id);
    } else {
      list.push(id);
    }

    const span = Math.max(1, Math.min(4, Number(config.spans[id]) || 1));
    if (span > 1) {
      config.spanStarts[id] = Math.max(0, Math.min(4 - span, safeCol));
    } else {
      delete config.spanStarts[id];
    }

    lastMovedId = id;
    saveConfig();
    renderWorkspace();
  }

  function stepWidgetColumn(id, delta) {
    if (config.locked) return;
    const activeCols = getActiveColumnCount();
    const span = Math.max(1, Math.min(activeCols, Number(config.spans[id]) || 1));
    if (span > 1) {
      const curStart = Math.max(0, Math.min(activeCols - span, Number(config.spanStarts[id]) || 0));
      const nextStart = Math.max(0, Math.min(activeCols - span, curStart + delta));
      if (nextStart === curStart) return;
      pushHistory();
      config.spanStarts[id] = nextStart;
      lastMovedId = id;
      saveConfig();
      renderWorkspace();
      return;
    }
    const loc = getWidgetLocation(id);
    if (!loc) return;
    const nextCol = Math.max(0, Math.min(activeCols - 1, loc.col + delta));
    if (nextCol === loc.col) return;
    moveWidgetToColumn(id, nextCol);
  }

  function stepWidgetOrder(id, delta) {
    if (config.locked) return;
    const loc = getWidgetLocation(id);
    if (!loc) return;
    const list = config.columns[loc.col];
    const nextIdx = loc.index + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    pushHistory();
    collapseExpandedWidget();
    list.splice(loc.index, 1);
    list.splice(nextIdx, 0, id);
    lastMovedId = id;
    saveConfig();
    renderWorkspace();
  }

  function setWidgetSpan(id, spanVal) {
    if (config.locked) return;
    pushHistory();
    collapseExpandedWidget();
    const activeCols = getActiveColumnCount();
    const span = Math.max(1, Math.min(activeCols, Number(spanVal) || 1));
    config.spans[id] = span;
    if (span > 1) {
      const loc = getWidgetLocation(id);
      const baseCol = typeof config.spanStarts[id] === 'number' ? config.spanStarts[id] : (loc ? loc.col : 0);
      config.spanStarts[id] = Math.max(0, Math.min(activeCols - span, baseCol));
    } else {
      delete config.spanStarts[id];
    }
    lastMovedId = id;
    saveConfig();
    renderWorkspace();
  }

  function setWidgetVisible(id, isVisible) {
    const def = widgets.get(id);
    if (!def) return;
    const nextState = Boolean(isVisible);
    if (Boolean(config.visible[id]) === nextState) return;
    pushHistory();
    if (expandedId === id && !nextState) collapseExpandedWidget();
    config.visible[id] = nextState;
    if (nextState) ensureWidgetPlaced(id, def);
    saveConfig();
    renderWorkspace();
    if (typeof def.onToggle === 'function') {
      try { def.onToggle(nextState); } catch (e) {}
    }
  }

  function setColumnMode(mode) {
    if (config.locked) return;
    pushHistory();
    collapseExpandedWidget();
    config.colMode = [2, 3, 4].includes(mode) ? mode : 'auto';
    saveConfig();
    renderWorkspace();
  }

  function toggleLock() {
    pushHistory();
    config.locked = !config.locked;
    if (config.locked) collapseExpandedWidget();
    saveConfig();
    renderWorkspace();
  }

  function resetLayout() {
    pushHistory();
    collapseExpandedWidget();
    const prevVisible = { ...config.visible };
    config = buildHomeConfig();
    widgets.forEach((def, id) => {
      config.visible[id] = def.defaultVisible !== false;
      config.spans[id] = normalizeDefaultSpan(def.defaultSpan);
      ensureWidgetPlaced(id, def);
    });
    saveConfig();
    notifyVisibilityDiff(prevVisible, config.visible);
    renderWorkspace();
  }
  function collapseExpandedWidget() {
    if (!expandedId) return;
    const card = mountedCards.get(expandedId);
    if (card) {
      card.classList.remove('is-expanded-overlay');
      const expBtn = card.querySelector('[data-wact="expand"]');
      if (expBtn) expBtn.innerHTML = '⤢';
      if (expandedPlaceholder && expandedPlaceholder.parentNode) {
        expandedPlaceholder.parentNode.insertBefore(card, expandedPlaceholder);
        expandedPlaceholder.remove();
      }
    }
    const backdrop = document.getElementById('fw-expand-backdrop');
    if (backdrop) backdrop.remove();
    expandedPlaceholder = null;
    expandedId = null;
  }

  function toggleExpandWidget(id) {
    if (expandedId === id) {
      collapseExpandedWidget();
      return;
    }
    collapseExpandedWidget();
    const card = mountedCards.get(id);
    if (!card || !card.parentNode) return;

    expandedId = id;
    expandedPlaceholder = document.createElement('div');
    expandedPlaceholder.style.display = 'none';
    card.parentNode.insertBefore(expandedPlaceholder, card);

    const backdrop = document.createElement('div');
    backdrop.id = 'fw-expand-backdrop';
    backdrop.className = 'fw-expand-backdrop';
    backdrop.onclick = collapseExpandedWidget;
    document.body.appendChild(backdrop);

    document.body.appendChild(card);
    card.classList.add('is-expanded-overlay');
    const expBtn = card.querySelector('[data-wact="expand"]');
    if (expBtn) expBtn.innerHTML = '✕';
  }

  function buildWidgetCard(id, def) {
    const card = document.createElement('div');
    card.className = 'card fw-widget-card';
    card.dataset.widgetId = id;
    if (COMPACT_BAR_WIDGETS.has(id)) card.classList.add('is-compact-bar');

    const minH = def.minHeight || MIN_WIDGET_HEIGHTS[id] || 130;
    card.style.minHeight = `${minH}px`;

    const ctrlBar = document.createElement('div');
    ctrlBar.className = 'fw-w-ctrls';
    ctrlBar.innerHTML = `
      <span class="fw-w-drag" title="Перетащить блок">⋮⋮</span>
      <div class="fw-w-moves">
        <button type="button" class="fw-w-btn" data-wact="col-left" title="Сдвинуть левее">◀</button>
        <button type="button" class="fw-w-btn" data-wact="col-right" title="Сдвинуть правее">▶</button>
        <button type="button" class="fw-w-btn" data-wact="ord-up" title="Поднять выше">▲</button>
        <button type="button" class="fw-w-btn" data-wact="ord-down" title="Опустить ниже">▼</button>
      </div>
      <div class="fw-w-spans">
        <button type="button" class="fw-w-btn" data-wspan="1" title="Ширина: 1 колонка">1</button>
        <button type="button" class="fw-w-btn" data-wspan="2" title="Ширина: 2 колонки">2</button>
        <button type="button" class="fw-w-btn" data-wspan="3" title="Ширина: 3 колонки">3</button>
        <button type="button" class="fw-w-btn" data-wspan="4" title="На всю ширину">4</button>
      </div>
      <button type="button" class="fw-w-btn" data-wact="expand" title="Развернуть">⤢</button>
      <button type="button" class="fw-w-btn" data-wact="hide" title="Скрыть блок">✕</button>
    `;

    const body = document.createElement('div');
    body.className = 'fw-w-body';
    card.appendChild(ctrlBar);
    card.appendChild(body);

    const dragHandle = ctrlBar.querySelector('.fw-w-drag');
    dragHandle.addEventListener('pointerdown', () => {
      if (!config.locked) card.draggable = true;
    });
    card.addEventListener('dragstart', (e) => {
      if (config.locked || expandedId === id) {
        e.preventDefault();
        return;
      }
      draggedId = id;
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      }
    });
    card.addEventListener('dragend', () => {
      draggedId = null;
      card.draggable = false;
      card.classList.remove('is-dragging');
      document.querySelectorAll('.fw-grid-col.is-drag-over').forEach((c) => c.classList.remove('is-drag-over'));
    });

    ctrlBar.querySelector('[data-wact="col-left"]').onclick = () => stepWidgetColumn(id, -1);
    ctrlBar.querySelector('[data-wact="col-right"]').onclick = () => stepWidgetColumn(id, 1);
    ctrlBar.querySelector('[data-wact="ord-up"]').onclick = () => stepWidgetOrder(id, -1);
    ctrlBar.querySelector('[data-wact="ord-down"]').onclick = () => stepWidgetOrder(id, 1);
    ctrlBar.querySelector('[data-wact="expand"]').onclick = () => toggleExpandWidget(id);
    ctrlBar.querySelector('[data-wact="hide"]').onclick = () => setWidgetVisible(id, false);
    ctrlBar.querySelectorAll('[data-wspan]').forEach((btn) => {
      btn.onclick = () => setWidgetSpan(id, Number(btn.dataset.wspan));
    });

    try {
      def.mount(body, card);
    } catch (e) {
      console.error('[FlowWorkspace] Ошибка монтирования виджета:', id, e);
    }

    if (resizeObserver) resizeObserver.observe(card);
    mountedCards.set(id, card);
    return card;
  }

  function updateCardControls(card, id, activeCols) {
    const loc = getWidgetLocation(id);
    const span = Math.max(1, Math.min(activeCols, Number(config.spans[id]) || 1));
    const startCol = span > 1
      ? Math.max(0, Math.min(activeCols - span, Number(config.spanStarts[id]) || 0))
      : (loc ? loc.col : 0);

    const btnLeft = card.querySelector('[data-wact="col-left"]');
    const btnRight = card.querySelector('[data-wact="col-right"]');
    const btnUp = card.querySelector('[data-wact="ord-up"]');
    const btnDown = card.querySelector('[data-wact="ord-down"]');

    if (btnLeft) btnLeft.disabled = config.locked || startCol <= 0;
    if (btnRight) btnRight.disabled = config.locked || (span > 1 ? startCol + span >= activeCols : startCol >= activeCols - 1);

    if (loc && span === 1) {
      const list = config.columns[loc.col] || [];
      if (btnUp) btnUp.disabled = config.locked || loc.index <= 0;
      if (btnDown) btnDown.disabled = config.locked || loc.index >= list.length - 1;
    } else {
      if (btnUp) btnUp.disabled = true;
      if (btnDown) btnDown.disabled = true;
    }

    card.querySelectorAll('[data-wspan]').forEach((btn) => {
      const val = Number(btn.dataset.wspan);
      btn.disabled = config.locked || val > activeCols;
      btn.classList.toggle('active', val === span);
    });
  }

  function renderWorkspace() {
    const grid = document.getElementById('fw-grid');
    if (!grid) return;

    document.body.classList.toggle('fw-locked', Boolean(config.locked));
    const activeCols = getActiveColumnCount();
    grid.style.setProperty('--active-cols', String(activeCols));

    const park = document.createDocumentFragment();
    mountedCards.forEach((card, id) => {
      if (expandedId !== id) park.appendChild(card);
    });
    grid.innerHTML = '';

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const wideIds = [];
    const colBuckets = Array.from({ length: activeCols }, () => []);

    for (let c = 0; c < config.columns.length; c++) {
      const targetCol = Math.min(activeCols - 1, c);
      for (const id of config.columns[c]) {
        if (!widgets.has(id) || !config.visible[id]) continue;
        const span = Math.max(1, Math.min(activeCols, Number(config.spans[id]) || 1));
        if (span > 1) {
          if (!wideIds.includes(id)) wideIds.push(id);
        } else {
          colBuckets[targetCol].push(id);
        }
      }
    }

    for (const id of visibleIds) {
      const span = Math.max(1, Math.min(activeCols, Number(config.spans[id]) || 1));
      if (span > 1 && !wideIds.includes(id)) wideIds.push(id);
      if (span === 1 && !colBuckets.some((b) => b.includes(id))) {
        colBuckets[0].push(id);
      }
    }

    wideIds.forEach((id) => {
      const def = widgets.get(id);
      const card = mountedCards.get(id) || buildWidgetCard(id, def);
      const span = Math.max(1, Math.min(activeCols, Number(config.spans[id]) || 1));
      const startCol = Math.max(0, Math.min(activeCols - span, Number(config.spanStarts[id]) || 0));
      card.style.gridColumn = `${startCol + 1} / span ${span}`;
      card.style.flex = '';
      updateCardControls(card, id, activeCols);
      grid.appendChild(card);
      if (lastMovedId === id) {
        card.classList.remove('is-just-moved');
        void card.offsetWidth;
        card.classList.add('is-just-moved');
      }
    });

    for (let c = 0; c < activeCols; c++) {
      const colEl = document.createElement('div');
      colEl.className = 'fw-grid-col';
      colEl.dataset.colIndex = String(c);

      colEl.addEventListener('dragover', (e) => {
        if (config.locked || !draggedId) return;
        e.preventDefault();
        colEl.classList.add('is-drag-over');
      });
      colEl.addEventListener('dragleave', () => colEl.classList.remove('is-drag-over'));
      colEl.addEventListener('drop', (e) => {
        e.preventDefault();
        colEl.classList.remove('is-drag-over');
        if (config.locked || !draggedId) return;
        const cardsInCol = [...colEl.querySelectorAll('.fw-widget-card')];
        let insertIdx = cardsInCol.length;
        for (let i = 0; i < cardsInCol.length; i++) {
          const rect = cardsInCol[i].getBoundingClientRect();
          if (e.clientY < rect.top + rect.height * 0.5) {
            insertIdx = i;
            break;
          }
        }
        moveWidgetToColumn(draggedId, c, insertIdx);
      });

      const list = colBuckets[c];
      const flexUnits = list.map((id) => {
        if (COMPACT_BAR_WIDGETS.has(id)) return 0;
        const def = widgets.get(id);
        return (def && def.flexWeight) || 1;
      });
      const totalFlex = flexUnits.reduce((acc, v) => acc + v, 0);

      list.forEach((id, idx) => {
        const def = widgets.get(id);
        const card = mountedCards.get(id) || buildWidgetCard(id, def);
        card.style.gridColumn = '';
        if (COMPACT_BAR_WIDGETS.has(id) || totalFlex === 0) {
          card.style.flex = '0 0 auto';
        } else {
          card.style.flex = `${flexUnits[idx]} 1 0px`;
        }
        updateCardControls(card, id, activeCols);
        colEl.appendChild(card);
        if (lastMovedId === id) {
          card.classList.remove('is-just-moved');
          void card.offsetWidth;
          card.classList.add('is-just-moved');
        }
      });

      grid.appendChild(colEl);
    }

    lastMovedId = null;
    updateToolbarUI();
  }
  function updateToolbarUI() {
    const undoBtn = document.getElementById('fw-undo-btn');
    if (undoBtn) undoBtn.disabled = historyStack.length === 0;

    const lockBtn = document.getElementById('fw-lock-btn');
    if (lockBtn) {
      lockBtn.classList.toggle('is-locked', Boolean(config.locked));
      lockBtn.innerHTML = config.locked ? '🔒 Заблокировано' : '🔓 Сетка';
    }

    document.querySelectorAll('[data-colmode]').forEach((btn) => {
      const m = btn.dataset.colmode === 'auto' ? 'auto' : Number(btn.dataset.colmode);
      btn.classList.toggle('active', config.colMode === m);
      btn.disabled = Boolean(config.locked);
    });
  }

  function openSettings() {
    const existing = document.getElementById('fw-settings-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'fw-settings-modal';
    modal.className = 'fw-modal-bg open';
    modal.onclick = (e) => {
      if (e.target === modal) modal.remove();
    };

    const listItems = [...widgets.entries()].map(([id, def]) => {
      const checked = config.visible[id] ? 'checked' : '';
      return `
        <label class="fw-set-item">
          <input type="checkbox" data-vis-id="${id}" ${checked}>
          <span>${def.title || id}</span>
        </label>
      `;
    }).join('');

    const shiftWalkInstalled = Boolean(window.FlowShiftWalk && typeof window.FlowShiftWalk.setVisible === 'function');
    const shiftWalkChecked = shiftWalkInstalled && window.FlowShiftWalk.getState?.().visible ? 'checked' : '';
    const shiftWalkItemHtml = shiftWalkInstalled ? `
      <label class="fw-set-item" style="border-color:rgba(104,184,142,.28);background:rgba(104,184,142,.06)">
        <input type="checkbox" id="fw-shiftwalk-vis" ${shiftWalkChecked}>
        <span>🚶 Дорожка рабочего дня (персонаж внизу экрана)</span>
      </label>
    ` : '';

    modal.innerHTML = `
      <div class="fw-modal">
        <div class="fw-modal-hdr">
          <span>⚙️ Модули и настройки рабочего стола</span>
          <button type="button" class="fw-modal-close" id="fw-set-close">✕</button>
        </div>
        <div class="fw-modal-sec">
          <div class="fw-modal-lbl">Видимые виджеты и трекеры</div>
          <div class="fw-set-list">${listItems}${shiftWalkItemHtml}</div>
        </div>
        <div class="fw-modal-sec">
          <div class="fw-modal-lbl">Резервная копия всего рабочего пространства (JSON)</div>
          <div class="fw-modal-row">
            <button type="button" class="fw-tb-btn" id="fw-exp-btn">⬇ Экспорт JSON</button>
            <button type="button" class="fw-tb-btn" id="fw-imp-btn">⬆ Импорт JSON</button>
            <input type="file" id="fw-imp-file" accept=".json,application/json" style="display:none">
          </div>
          <textarea class="fw-json-box" id="fw-json-area" placeholder="Вставьте сюда JSON конфигурации для восстановления или скопируйте экспортированный файл..."></textarea>
          <div class="fw-modal-row">
            <button type="button" class="fw-tb-btn" id="fw-apply-json">Применить текст JSON</button>
            <button type="button" class="fw-tb-btn" id="fw-home-btn" style="margin-left:auto;color:#ffcccc">↺ Сбросить сетку</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    modal.querySelector('#fw-set-close').onclick = () => modal.remove();

    modal.querySelectorAll('[data-vis-id]').forEach((cb) => {
      cb.onchange = () => setWidgetVisible(cb.dataset.visId, cb.checked);
    });

    const swCb = modal.querySelector('#fw-shiftwalk-vis');
    if (swCb) {
      swCb.onchange = () => {
        window.FlowShiftWalk?.setVisible(swCb.checked);
      };
    }

    const jsonArea = modal.querySelector('#fw-json-area');

    modal.querySelector('#fw-exp-btn').onclick = () => {
      const payload = {
        version: 18,
        exportedAt: new Date().toISOString(),
        layout: config,
        appData: collectAllFlowStorage(true)
      };
      const text = JSON.stringify(payload, null, 2);
      jsonArea.value = text;
      const blob = new Blob([text], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `flow-workplace-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    const applyJsonString = (rawText) => {
      try {
        const parsed = JSON.parse(rawText);
        pushHistory();
        collapseExpandedWidget();
        const prevVisible = { ...config.visible };
        const layoutSrc = parsed.layout || parsed;
        config = sanitizeConfig(layoutSrc);
        if (parsed.appData && typeof parsed.appData === 'object') {
          applyAllFlowStorage(parsed.appData, true);
        }
        saveConfig();
        notifyVisibilityDiff(prevVisible, config.visible);
        renderWorkspace();
        if (window.FlowShiftWalk && parsed.appData?.flow_shift_walk_v1) {
          window.FlowShiftWalk.setVisible(parsed.appData.flow_shift_walk_v1.visible !== false);
        }
        modal.remove();
      } catch (e) {
        alert('Некорректный формат JSON. Проверьте содержимое файла.');
      }
    };

    modal.querySelector('#fw-apply-json').onclick = () => {
      if (jsonArea.value.trim()) applyJsonString(jsonArea.value.trim());
    };

    const fileInput = modal.querySelector('#fw-imp-file');
    modal.querySelector('#fw-imp-btn').onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          jsonArea.value = reader.result;
          applyJsonString(reader.result);
        }
      };
      reader.readAsText(file);
    };

    modal.querySelector('#fw-home-btn').onclick = () => {
      resetLayout();
      modal.remove();
    };
  }

  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    widgets.set(def.id, def);
    ensureWidgetPlaced(def.id, def);
    if (document.getElementById('fw-grid')) {
      renderWorkspace();
    }
  }

  function initToolbar() {
    const undoBtn = document.getElementById('fw-undo-btn');
    if (undoBtn) undoBtn.onclick = undoLayout;

    const lockBtn = document.getElementById('fw-lock-btn');
    if (lockBtn) lockBtn.onclick = toggleLock;

    const setBtn = document.getElementById('fw-settings-btn');
    if (setBtn) setBtn.onclick = openSettings;

    document.querySelectorAll('[data-colmode]').forEach((btn) => {
      btn.onclick = () => {
        const m = btn.dataset.colmode === 'auto' ? 'auto' : Number(btn.dataset.colmode);
        setColumnMode(m);
      };
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const modal = document.getElementById('fw-settings-modal');
        if (modal) modal.remove();
        else if (expandedId) collapseExpandedWidget();
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        const tag = (document.activeElement && document.activeElement.tagName) || '';
        if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
          e.preventDefault();
          undoLayout();
        }
      }
    });

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderWorkspace, 120);
    });
  }

  function boot() {
    initToolbar();
    renderWorkspace();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.FlowWorkspace = {
    registerWidget,
    setWidgetVisible,
    resetLayout,
    undoLayout,
    openSettings,
    on,
    off,
    emit,
    getConfig: () => JSON.parse(JSON.stringify(config))
  };
})();
