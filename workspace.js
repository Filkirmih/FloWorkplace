/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Сетка без пустых ячеек, расширение столбцов без дыр слева,
 * полноширинный режим и жёсткий запрет переполнения колонки по высоте.
 */

(function () {
  'use strict';

  const CONFIG_KEY = 'flow_workplace_config_v8';

  const COMPACT_BAR_WIDGETS = new Set(['media-header', 'favorites']);

  // Минимально читаемые высоты блоков (px) для защиты от переполнения экрана и прокрутки
  const MIN_WIDGET_HEIGHTS = {
    'timer': 390,
    'media-header': 84,
    'favorites': 134,
    'radio': 210,
    'player': 210
  };

  const HOME_SLOTS = {
    'timer': { col: 0, order: 0 },
    'media-header': { col: 1, order: 0 },
    'radio': { col: 1, order: 1 },
    'favorites': { col: 2, order: 0 },
    'player': { col: 2, order: 1 }
  };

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
      colSpans: [1, 1, 1, 1], // Ширина каждой колонки в долях (1..3)
      fullWidthId: null,       // ID блока, растянутого на всю ширину экрана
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
  let draggedId = null;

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

  // --- 2. Конфигурация колонок, ширины и проверка вместимости ---
  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return buildHomeConfig();
      const parsed = JSON.parse(raw);
      const base = buildHomeConfig();
      return {
        locked: Boolean(parsed.locked),
        colMode: [2, 3, 4].includes(parsed.colMode) ? parsed.colMode : 'auto',
        columns: Array.isArray(parsed.columns) && parsed.columns.length >= 3
          ? parsed.columns.map((c) => (Array.isArray(c) ? [...c] : []))
          : base.columns,
        colSpans: Array.isArray(parsed.colSpans) && parsed.colSpans.length >= 3
          ? parsed.colSpans.map((s) => Math.min(3, Math.max(1, Number(s) || 1)))
          : base.colSpans,
        fullWidthId: typeof parsed.fullWidthId === 'string' ? parsed.fullWidthId : null,
        visible: { ...base.visible, ...(parsed.visible || {}) }
      };
    } catch (e) {
      return buildHomeConfig();
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
    } catch (e) {}
  }

  function findWidgetLocation(id) {
    for (let c = 0; c < config.columns.length; c++) {
      const idx = config.columns[c].indexOf(id);
      if (idx !== -1) return { colIdx: c, itemIdx: idx };
    }
    return null;
  }

  function ensureColumnCapacity(minCols) {
    while (config.columns.length < minCols) config.columns.push([]);
    while (config.colSpans.length < minCols) config.colSpans.push(1);
  }

  function getEffectiveColumnCount(visibleIds) {
    if ([2, 3, 4].includes(config.colMode)) {
      return config.colMode;
    }
    const nonFull = visibleIds.filter((id) => id !== config.fullWidthId);
    let cols = nonFull.length <= 1 ? 1 : nonFull.length <= 2 ? 2 : 3;
    if ((config.columns[3] || []).some((id) => config.visible[id] && widgets.has(id) && id !== config.fullWidthId)) {
      cols = 4;
    }
    return cols;
  }

  function getMinHeightForWidget(id) {
    const def = widgets.get(id);
    if (def && typeof def.minHeight === 'number') return def.minHeight;
    return MIN_WIDGET_HEIGHTS[id] || 180;
  }

  // Проверка: поместится ли виджет в целевую колонку без появления прокрутки
  function canFitInColumn(widgetId, targetColIdx) {
    const colsWrap = document.querySelector('.fw-cols');
    const availableH = colsWrap ? colsWrap.clientHeight : Math.max(520, window.innerHeight - 85);
    const gap = 12;

    const currentItems = (config.columns[targetColIdx] || []).filter(
      (id) => config.visible[id] && widgets.has(id) && id !== config.fullWidthId && id !== widgetId
    );
    const nextItems = [...currentItems, widgetId];

    const totalMinH = nextItems.reduce((sum, id) => sum + getMinHeightForWidget(id), 0)
      + Math.max(0, nextItems.length - 1) * gap;

    return totalMinH <= availableH;
  }

  function moveWidgetTo(widgetId, targetColIdx, targetItemIdx = null) {
    ensureColumnCapacity(targetColIdx + 1);
    const loc = findWidgetLocation(widgetId);
    if (loc && loc.colIdx !== targetColIdx && !canFitInColumn(widgetId, targetColIdx)) {
      return false;
    }
    if (config.fullWidthId === widgetId && !canFitInColumn(widgetId, targetColIdx)) {
      return false;
    }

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
    if (config.fullWidthId === widgetId) {
      config.fullWidthId = null;
    }
    saveConfig();
    renderWorkspace();
    return true;
  }

  function changeWidgetWidth(widgetId, delta) {
    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const colCount = getEffectiveColumnCount(visibleIds);
    const loc = findWidgetLocation(widgetId);
    const colIdx = loc ? loc.colIdx : 0;
    const isFull = config.fullWidthId === widgetId;

    if (delta > 0) {
      if (isFull) return;
      const curSpan = Number(config.colSpans[colIdx]) || 1;
      if (curSpan < Math.min(3, colCount)) {
        config.colSpans[colIdx] = curSpan + 1;
      } else {
        // Максимальное расширение — блок занимает всю ширину экрана сверху
        config.fullWidthId = widgetId;
      }
    } else if (delta < 0) {
      if (isFull) {
        config.fullWidthId = null;
        config.colSpans[colIdx] = Math.min(3, colCount);
      } else {
        const curSpan = Number(config.colSpans[colIdx]) || 1;
        if (curSpan > 1) {
          config.colSpans[colIdx] = curSpan - 1;
        }
      }
    }

    saveConfig();
    renderWorkspace();
  }

  function restoreHomeLayout() {
    const currentVisible = { ...config.visible };
    const currentLocked = config.locked;
    config = buildHomeConfig();
    config.locked = currentLocked;

    widgets.forEach((_, id) => {
      if (typeof currentVisible[id] === 'boolean') {
        config.visible[id] = currentVisible[id];
      }
      if (!findWidgetLocation(id)) {
        const home = HOME_SLOTS[id];
        const targetCol = home ? home.col : 2;
        ensureColumnCapacity(targetCol + 1);
        config.columns[targetCol].push(id);
      }
    });

    saveConfig();
    renderWorkspace();
  }
  // --- 3. Регистрация и создание карточек виджетов ---
  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      isCompactBar: Boolean(def.isCompactBar) || COMPACT_BAR_WIDGETS.has(def.id),
      minHeight: typeof def.minHeight === 'number' ? def.minHeight : MIN_WIDGET_HEIGHTS[def.id],
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount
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

    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderWorkspace();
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
    card.innerHTML = `
      <div class="fw-w-hdr">
        <div class="fw-w-title-wrap">
          <span class="fw-drag-handle" title="Перетащить блок">⋮⋮</span>
          <span class="fw-w-title">${escapeHtml(def.title)}</span>
        </div>
        <div class="fw-w-actions">
          <button type="button" class="fw-w-icon-btn" data-act="dec-w" title="Уменьшить ширину">−</button>
          <span class="fw-span-badge" data-role="span-badge">1x</span>
          <button type="button" class="fw-w-icon-btn" data-act="inc-w" title="Увеличить ширину">+</button>
          <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть блок">✕</button>
        </div>
      </div>
      <div class="fw-w-body"></div>
    `;

    card.querySelector('[data-act="dec-w"]').addEventListener('click', () => {
      changeWidgetWidth(id, -1);
    });

    card.querySelector('[data-act="inc-w"]').addEventListener('click', () => {
      changeWidgetWidth(id, 1);
    });

    card.querySelector('[data-act="hide"]').addEventListener('click', () => {
      config.visible[id] = false;
      if (config.fullWidthId === id) config.fullWidthId = null;
      saveConfig();
      renderWorkspace();
    });

    card.addEventListener('dragstart', (e) => {
      if (config.locked) {
        e.preventDefault();
        return;
      }
      if (e.target.closest('input, button, select, textarea, .pc-list, .pc-flist, .fw-t-llist')) {
        e.preventDefault();
        return;
      }
      draggedId = id;
      card.classList.add('is-dragging');
      document.body.classList.add('is-dragging-widget');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      }
    });

    card.addEventListener('dragend', () => {
      draggedId = null;
      card.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging-widget');
      clearDragFeedback();
    });

    card.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      const targetLoc = findWidgetLocation(id);
      if (!targetLoc) return;
      const sourceLoc = findWidgetLocation(draggedId);
      const sameCol = sourceLoc && sourceLoc.colIdx === targetLoc.colIdx && config.fullWidthId !== draggedId;
      if (sameCol || canFitInColumn(draggedId, targetLoc.colIdx)) {
        card.classList.add('is-drag-over');
        card.classList.remove('is-full-reject');
      } else {
        card.classList.add('is-full-reject');
        card.classList.remove('is-drag-over');
      }
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('is-drag-over', 'is-full-reject');
    });

    card.addEventListener('drop', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('is-drag-over', 'is-full-reject');
      const targetLoc = findWidgetLocation(id);
      if (targetLoc) {
        moveWidgetTo(draggedId, targetLoc.colIdx, targetLoc.itemIdx);
      }
    });

    return card;
  }

  function createDropZone(colIdx) {
    const zone = document.createElement('div');
    zone.className = 'fw-drop-zone';
    zone.textContent = 'Перетащите блок сюда';

    zone.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      const colEl = zone.closest('.fw-col');
      const sourceLoc = findWidgetLocation(draggedId);
      const sameCol = sourceLoc && sourceLoc.colIdx === colIdx && config.fullWidthId !== draggedId;
      if (sameCol || canFitInColumn(draggedId, colIdx)) {
        zone.textContent = 'Перетащите блок сюда';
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
      zone.textContent = 'Перетащите блок сюда';
      const colEl = zone.closest('.fw-col');
      if (colEl) colEl.classList.remove('is-full-reject');
    });

    zone.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      clearDragFeedback();
      moveWidgetTo(draggedId, colIdx, null);
    });

    return zone;
  }

  function prepareCard(id, colIdx, colCount) {
    const def = widgets.get(id);
    const isFull = config.fullWidthId === id;
    const colSpan = Number(config.colSpans[colIdx]) || 1;

    let card = mountedCards.get(id);
    const isNew = !card;
    if (isNew) {
      card = createCardElement(id, def);
      mountedCards.set(id, card);
    }

    card.draggable = !config.locked;

    const badge = card.querySelector('[data-role="span-badge"]');
    if (badge) {
      badge.textContent = isFull ? 'Весь экран' : `${colSpan}x`;
    }

    const decBtn = card.querySelector('[data-act="dec-w"]');
    const incBtn = card.querySelector('[data-act="inc-w"]');
    if (decBtn) decBtn.disabled = !isFull && colSpan <= 1;
    if (incBtn) incBtn.disabled = isFull || colCount <= 1;

    return { card, isNew, def };
  }

  function renderWorkspace() {
    const area = document.getElementById('fw-grid');
    if (!area) return;

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    if (config.fullWidthId && (!config.visible[config.fullWidthId] || !widgets.has(config.fullWidthId))) {
      config.fullWidthId = null;
    }

    const colCount = getEffectiveColumnCount(visibleIds);
    ensureColumnCapacity(colCount);

    area.classList.toggle('is-locked', config.locked);
    area.dataset.cols = String(colCount);

    updateToolbarUI();

    for (const [id, cardEl] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        cardEl.remove();
        mountedCards.delete(id);
      }
    }

    area.innerHTML = '';

    // 1. Полноширинный блок сверху (если пользователь расширил блок на всю ширину стола)
    const fullRow = document.createElement('div');
    fullRow.className = 'fw-full-row';
    if (config.fullWidthId && config.visible[config.fullWidthId] && widgets.has(config.fullWidthId)) {
      const loc = findWidgetLocation(config.fullWidthId);
      const { card, isNew, def } = prepareCard(config.fullWidthId, loc ? loc.colIdx : 0, colCount);
      fullRow.appendChild(card);
      if (isNew) {
        def.mount(card.querySelector('.fw-w-body'), card);
      }
    }
    area.appendChild(fullRow);

    // 2. Вертикальные столбцы без пустых ячеек и с пропорциональной шириной (--col-flex)
    const colsWrap = document.createElement('div');
    colsWrap.className = 'fw-cols';
    if (config.locked) colsWrap.classList.add('is-locked');

    const bucketItems = Array.from({ length: colCount }, () => []);
    for (let c = 0; c < config.columns.length; c++) {
      const targetBucket = Math.min(c, colCount - 1);
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id) && id !== config.fullWidthId) {
          bucketItems[targetBucket].push(id);
        }
      });
    }

    for (let c = 0; c < colCount; c++) {
      const colEl = document.createElement('div');
      colEl.className = 'fw-col';
      colEl.dataset.colIdx = String(c);
      colEl.style.setProperty('--col-flex', String(config.colSpans[c] || 1));

      colEl.addEventListener('dragover', (e) => {
        if (config.locked || !draggedId) return;
        e.preventDefault();
      });

      colEl.addEventListener('drop', (e) => {
        if (config.locked || !draggedId) return;
        if (e.target.closest('.fw-widget') || e.target.closest('.fw-drop-zone')) return;
        e.preventDefault();
        clearDragFeedback();
        moveWidgetTo(draggedId, c, null);
      });

      const items = bucketItems[c];
      colEl.dataset.items = String(items.length);

      let hasFlex = false;
      items.forEach((id) => {
        const { card, isNew, def } = prepareCard(id, c, colCount);
        if (!def.isCompactBar) hasFlex = true;
        colEl.appendChild(card);
        if (isNew) {
          def.mount(card.querySelector('.fw-w-body'), card);
        }
      });

      colEl.classList.toggle('has-flex-widget', hasFlex);
      colEl.appendChild(createDropZone(c));
      colsWrap.appendChild(colEl);
    }

    area.appendChild(colsWrap);
  }

  // --- 4. Верхняя панель, модальное окно и JSON-бэкап ---
  function updateToolbarUI() {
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
    const order = ['auto', 2, 3, 4];
    const next = order[(order.indexOf(config.colMode) + 1) % order.length];
    config.colMode = next;
    saveConfig();
    renderWorkspace();
  }

  function openSettings() {
    const modal = document.getElementById('fw-settings-modal');
    const list = document.getElementById('fw-modal-list');
    if (!modal || !list) return;

    list.innerHTML = '';
    widgets.forEach((def) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      const isVis = Boolean(config.visible[def.id]);
      const loc = findWidgetLocation(def.id);
      const info = config.fullWidthId === def.id
        ? 'На весь экран'
        : loc ? `Столбец ${loc.colIdx + 1}` : 'Не размещён';
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-col-badge">${info}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        config.visible[def.id] = e.target.checked;
        if (!e.target.checked && config.fullWidthId === def.id) {
          config.fullWidthId = null;
        }
        saveConfig();
        renderWorkspace();
      });
      list.appendChild(row);
    });

    modal.classList.add('open');
  }

  function closeSettings() {
    const modal = document.getElementById('fw-settings-modal');
    if (modal) modal.classList.remove('open');
  }

  function exportJson() {
    const payload = {
      app: 'Flow Workplace',
      version: 8,
      exportedAt: new Date().toISOString(),
      workspaceConfig: config,
      storage: {}
    };

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('flow_')) {
        payload.storage[k] = localStorage.getItem(k);
      }
    }

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flow-workplace-${new Date().toISOString().slice(0, 10)}.json`;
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
            if (k.startsWith('flow_') && typeof v === 'string') {
              localStorage.setItem(k, v);
            }
          });
        }
        if (data && data.workspaceConfig) {
          localStorage.setItem(CONFIG_KEY, JSON.stringify(data.workspaceConfig));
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
    const homeBtn = document.getElementById('fw-home-btn');
    const colsBtn = document.getElementById('fw-cols-btn');
    const lockBtn = document.getElementById('fw-lock-btn');
    const settingsBtn = document.getElementById('fw-settings-btn');
    const closeBtn = document.getElementById('fw-modal-close');
    const modalBg = document.getElementById('fw-settings-modal');
    const exportBtn = document.getElementById('fw-export-json');
    const importBtn = document.getElementById('fw-import-json');
    const importFile = document.getElementById('fw-import-file');
    const resetBtn = document.getElementById('fw-reset-layout');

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
    if (exportBtn) exportBtn.addEventListener('click', exportJson);
    if (importBtn && importFile) {
      importBtn.addEventListener('click', () => importFile.click());
      importFile.addEventListener('change', (e) => {
        importJson(e.target.files[0]);
        importFile.value = '';
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        config = buildHomeConfig();
        saveConfig();
        for (const card of mountedCards.values()) card.remove();
        mountedCards.clear();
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
    restoreHomeLayout,
    getCardElement: (id) => mountedCards.get(id) || null,
    on,
    off,
    emit,
    getConfig: () => structuredClone(config),
    renderWorkspace
  };
})();
