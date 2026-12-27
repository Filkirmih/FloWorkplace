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

  // Префиксы ключей, которые не попадают даже в полный бэкап (для будущего Сейфа)
  const SECRET_STORAGE_PREFIXES = ['flow_vault_'];

  const COMPACT_BAR_WIDGETS = new Set(['media-header', 'favorites']);

  const MIN_WIDGET_HEIGHTS = {
    'timer': 135,
    'media-header': 64,
    'favorites': 88,
    'radio': 130,
    'player': 130
  };

  const CONDENSE_HEIGHTS = {
    'timer': 335,
    'media-header': 68,
    'favorites': 92,
    'radio': 175,
    'player': 175
  };

  const HOME_SLOTS = {
    'timer': { col: 0, order: 0 },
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
      colMode: 'auto', // 'auto' | 2 | 3 | 4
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

  // --- 4. Управление сеткой и перемещениями ---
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
    return MIN_WIDGET_HEIGHTS[id] || 130;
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
        const activeCols = config.columns.filter((c) => c.some((id) => config.visible[id])).length;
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

    widgets.forEach((def, id) => {
      if (typeof currentVisible[id] === 'boolean') {
        config.visible[id] = currentVisible[id];
      }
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
      condenseHeight: typeof def.condenseHeight === 'number' ? def.condenseHeight : CONDENSE_HEIGHTS[def.id],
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
(() => {
const PREFS_KEY='flow_timer_prefs_v1',SESSION_KEY='flow_timer_session_v1',
BG_BASE_GAIN={brown:.34,rain:.28,drone:.075},
NOISE_LABELS={none:'Без шума',brown:'Водопад',rain:'Дождь',drone:'Эмбиент'},
STOPKRAN_OPTIONS=[0,1800,2700,3600,5400],RATIO_OPTIONS=[4,5,6],
NOISE_TYPES=['none','brown','rain','drone'],SIGNAL_TYPES=['gong','bowl','chime','pulse'];

let state='idle',ratio=5,stopKranSec=2700,lastStopKranMilestone=0,
currentNoise='none',currentSignal='gong',maxNoiseVolume=.5,signalVolume=.8,
elapsedMs=0,targetRestMs=0,workStartAt=0,restEndAt=0,lastRenderedSec=-1,
isWideDigits=false,sessions=[];

let hitCount=0,nextTriggerSec=0,lastBaseSec=0,lastAnchorState='',lastTitle='';
let audioCtx=null,bgBusNode=null,signalBusNode=null,signalLimiterNode=null,
workletLoaded=false,workletLoadPromise=null,activeBg=null,
closingSessions=new Set(),previewTimer=null,audioSleepTimer=null,
wakeLock=null,manualSignalNodes=[],scheduledSignalNodes=[],
scheduledDeadlineMs=0,tickInterval=null,
restConfirmArmed=false,restConfirmTimer=null,logClearArmed=false,
logClearTimer=null,armedRowIdx=-1,rowArmTimer=null,holdTimer=null,
holdStartX=0,holdStartY=0,pendingResumeAudio=false;

let dom={},cardEl=null,toastEl=null;

function injectStyles(){
  if(document.getElementById('fw-timer-styles'))return;
  const st=document.createElement('style');
  st.id='fw-timer-styles';
  st.textContent=[
    '.fw-t-wrap{display:flex;flex-direction:column;height:100%;text-align:center;gap:8px}',
    '.fw-t-top{display:flex;align-items:center;justify-content:center;min-height:18px}',
    '.fw-t-mode{font-size:12.5px;letter-spacing:1px;text-transform:uppercase;color:var(--muted);font-weight:600;transition:color .4s}',
    '.fw-t-mode.work{color:var(--work)}.fw-t-mode.rest{color:var(--rest)}',
    '.fw-t-mode.warn-1{color:var(--w1)}.fw-t-mode.warn-2{color:var(--w2)}.fw-t-mode.warn-3{color:var(--w3)}',
    '.fw-t-hint{font-size:11.5px;color:var(--w1);min-height:15px;opacity:0;transition:opacity .3s,color .4s}',
    '.fw-t-hint.visible{opacity:1}.fw-t-hint.warn-1{color:var(--w1)}.fw-t-hint.warn-2{color:var(--w2)}.fw-t-hint.warn-3{color:var(--w3)}',
    '.fw-t-disp-wrap{width:100%;margin:2px 0 6px;transition:filter .4s;filter:drop-shadow(0 4px 20px rgba(91,155,213,.28))}',
    '.fw-t-disp-wrap.rest-glow{filter:drop-shadow(0 4px 20px rgba(104,184,142,.30))}',
    '.fw-t-svg{width:100%;max-height:110px;height:auto;display:block;overflow:visible}',
    '.fw-t-svg text{fill:#f4f7fb;font-size:112px;font-weight:200;font-variant-numeric:tabular-nums;letter-spacing:-3px}',
    '.fw-t-ctrls{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-bottom:2px}',
    '.fw-t-ctr
