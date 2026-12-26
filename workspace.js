/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Направленное расширение блоков вправо (с авто-добавлением 4-й колонки)
 * и влево при достижении края, штатные места и JSON-бэкап.
 */

(function () {
  'use strict';

  const CONFIG_KEY = 'flow_workplace_config_v7';

  const COMPACT_BAR_WIDGETS = new Set(['media-header', 'favorites']);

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
      spans: {
        'timer': 1,
        'media-header': 1,
        'favorites': 1,
        'radio': 1,
        'player': 1
      },
      spanStarts: {}, // { [widgetId]: 1..4 } — явная стартовая колонка для широких блоков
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

  // --- 2. Конфигурация колонок, направленного расширения и видимости ---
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
        spans: { ...base.spans, ...(parsed.spans || {}) },
        spanStarts: parsed.spanStarts && typeof parsed.spanStarts === 'object' ? { ...parsed.spanStarts } : {},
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
    while (config.columns.length < minCols) {
      config.columns.push([]);
    }
  }

  function getEffectiveColumnCount(visibleIds) {
    if ([2, 3, 4].includes(config.colMode)) {
      return config.colMode;
    }
    let cols = visibleIds.length <= 1 ? 1 : visibleIds.length <= 2 ? 2 : 3;

    // Если какой-то блок размещён в 4-й колонке или расширен вправо до 4-й — автоматически добавляем 4-й столбец
    if ((config.columns[3] || []).some((id) => config.visible[id] && widgets.has(id))) {
      cols = 4;
    }
    visibleIds.forEach((id) => {
      const span = Math.max(1, Number(config.spans[id]) || 1);
      if (span > 1) {
        const loc = findWidgetLocation(id);
        const start = Number(config.spanStarts[id]) || (loc ? loc.colIdx + 1 : 1);
        const neededCols = Math.min(4, start + span - 1);
        if (neededCols > cols) cols = neededCols;
      }
    });

    return cols;
  }

  function moveWidgetTo(widgetId, targetColIdx, targetItemIdx = null) {
    ensureColumnCapacity(targetColIdx + 1);
    const loc = findWidgetLocation(widgetId);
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
    delete config.spanStarts[widgetId];
    saveConfig();
    renderWorkspace();
  }

  function changeWidgetSpan(widgetId, delta) {
    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const currentCols = getEffectiveColumnCount(visibleIds);
    const loc = findWidgetLocation(widgetId);
    const homeCol1Based = loc ? loc.colIdx + 1 : 1;

    const currentSpan = Math.min(4, Math.max(1, Number(config.spans[widgetId]) || 1));
    const currentStart = currentSpan > 1
      ? (Number(config.spanStarts[widgetId]) || homeCol1Based)
      : homeCol1Based;

    if (delta > 0) {
      const nextSpan = Math.min(4, currentSpan + 1);
      if (nextSpan === currentSpan) return;

      // Сначала пробуем расширить ВПРАВО от текущего столбца
      const desiredEnd = currentStart + nextSpan - 1;
      const maxAllowedCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;

      if (desiredEnd <= maxAllowedCols) {
        // Если right-edge выходит за текущие 3 столбца, getEffectiveColumnCount сам добавит 4-й столбец
        config.spans[widgetId] = nextSpan;
        config.spanStarts[widgetId] = currentStart;
      } else {
        // Упёрлись в правый край (4-й столбец) — расширяем ВЛЕВО на 1 столбец
        const shiftedStart = Math.max(1, maxAllowedCols - nextSpan + 1);
        config.spans[widgetId] = Math.min(maxAllowedCols, nextSpan);
        config.spanStarts[widgetId] = shiftedStart;
      }
    } else if (delta < 0) {
      const nextSpan = Math.max(1, currentSpan - 1);
      if (nextSpan === currentSpan) return;

      config.spans[widgetId] = nextSpan;
      if (nextSpan === 1) {
        // При возврате к ширине 1 блок возвращается в свой исходный столбец
        delete config.spanStarts[widgetId];
      } else {
        const nextCols = getEffectiveColumnCount(visibleIds);
        config.spanStarts[widgetId] = Math.min(currentStart, Math.max(1, nextCols - nextSpan + 1));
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

    if (!config.spans[def.id]) {
      config.spans[def.id] = 1;
    }
    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderWorkspace();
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
          <button type="button" class="fw-w-icon-btn" data-act="dec-w" title="Уменьшить ширину на 1 колонку">−</button>
          <span class="fw-span-badge" data-role="span-badge">1/3</span>
          <button type="button" class="fw-w-icon-btn" data-act="inc-w" title="Увеличить ширину на 1 колонку">+</button>
          <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть блок">✕</button>
        </div>
      </div>
      <div class="fw-w-body"></div>
    `;

    card.querySelector('[data-act="dec-w"]').addEventListener('click', () => {
      changeWidgetSpan(id, -1);
    });

    card.querySelector('[data-act="inc-w"]').addEventListener('click', () => {
      changeWidgetSpan(id, 1);
    });

    card.querySelector('[data-act="hide"]').addEventListener('click', () => {
      config.visible[id] = false;
      delete config.spanStarts[id];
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
      document.querySelectorAll('.is-drag-over, .is-over').forEach((el) => {
        el.classList.remove('is-drag-over', 'is-over');
      });
    });

    card.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      card.classList.add('is-drag-over');
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('is-drag-over');
    });

    card.addEventListener('drop', (e) => {
      if (config.locked || !draggedId || draggedId === id) return;
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('is-drag-over');
      const targetLoc = findWidgetLocation(id);
      if (targetLoc) {
        if ((config.spans[draggedId] || 1) > 1 && (config.spans[id] || 1) === 1) {
          config.spans[draggedId] = 1;
        }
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
      zone.classList.add('is-over');
    });

    zone.addEventListener('dragleave', () => {
      zone.classList.remove('is-over');
    });

    zone.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('is-over');
      if ((config.spans[draggedId] || 1) > 1) {
        config.spans[draggedId] = 1;
      }
      moveWidgetTo(draggedId, colIdx, null);
    });

    return zone;
  }

  function prepareCard(id, colCount) {
    const def = widgets.get(id);
    const loc = findWidgetLocation(id);
    const homeStart = loc ? Math.min(colCount, loc.colIdx + 1) : 1;

    const rawSpan = Math.max(1, Number(config.spans[id]) || 1);
    const effectiveSpan = Math.min(colCount, rawSpan);

    let colStart = 'auto';
    if (effectiveSpan > 1) {
      const savedStart = Number(config.spanStarts[id]) || homeStart;
      const clampedStart = Math.max(1, Math.min(colCount - effectiveSpan + 1, savedStart));
      colStart = String(clampedStart);
    }

    let card = mountedCards.get(id);
    const isNew = !card;
    if (isNew) {
      card = createCardElement(id, def);
      mountedCards.set(id, card);
    }

    card.draggable = !config.locked;
    card.style.setProperty('--span', String(effectiveSpan));
    card.style.setProperty('--col-start', colStart);

    const badge = card.querySelector('[data-role="span-badge"]');
    if (badge) badge.textContent = `${effectiveSpan}/${colCount}`;

    const maxAllowedCols = [2, 3, 4].includes(config.colMode) ? config.colMode : 4;
    const decBtn = card.querySelector('[data-act="dec-w"]');
    const incBtn = card.querySelector('[data-act="inc-w"]');
    if (decBtn) decBtn.disabled = effectiveSpan <= 1;
    if (incBtn) incBtn.disabled = effectiveSpan >= maxAllowedCols;

    return { card, isNew, def, effectiveSpan };
  }

  function renderWorkspace() {
    const area = document.getElementById('fw-grid');
    if (!area) return;

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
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

    // 1. Верхняя полоса для широких блоков (span > 1) с точной привязкой к столбцу (--col-start)
    const wideRow = document.createElement('div');
    wideRow.className = 'fw-wide-row';
    wideRow.style.setProperty('--cols', String(colCount));

    const wideIds = [];
    for (let c = 0; c < config.columns.length; c++) {
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id)) {
          const eff = Math.min(colCount, Math.max(1, Number(config.spans[id]) || 1));
          if (eff > 1 && !wideIds.includes(id)) {
            wideIds.push(id);
          }
        }
      });
    }

    wideIds.forEach((id) => {
      const { card, isNew, def } = prepareCard(id, colCount);
      wideRow.appendChild(card);
      if (isNew) {
        def.mount(card.querySelector('.fw-w-body'), card);
      }
    });

    area.appendChild(wideRow);

    // 2. Вертикальные колонки
    const colsWrap = document.createElement('div');
    colsWrap.className = 'fw-cols';
    if (config.locked) colsWrap.classList.add('is-locked');

    const bucketItems = Array.from({ length: colCount }, () => []);
    for (let c = 0; c < config.columns.length; c++) {
      const targetBucket = Math.min(c, colCount - 1);
      (config.columns[c] || []).forEach((id) => {
        if (config.visible[id] && widgets.has(id) && !wideIds.includes(id)) {
          bucketItems[targetBucket].push(id);
        }
      });
    }

    for (let c = 0; c < colCount; c++) {
      const colEl = document.createElement('div');
      colEl.className = 'fw-col';
      colEl.dataset.colIdx = String(c);

      colEl.addEventListener('dragover', (e) => {
        if (config.locked || !draggedId) return;
        e.preventDefault();
      });

      colEl.addEventListener('drop', (e) => {
        if (config.locked || !draggedId) return;
        if (e.target.closest('.fw-widget') || e.target.closest('.fw-drop-zone')) return;
        e.preventDefault();
        if ((config.spans[draggedId] || 1) > 1) {
          config.spans[draggedId] = 1;
        }
        moveWidgetTo(draggedId, c, null);
      });

      const items = bucketItems[c];
      colEl.dataset.items = String(items.length);

      let hasFlex = false;
      items.forEach((id) => {
        const { card, isNew, def } = prepareCard(id, colCount);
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

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const colCount = getEffectiveColumnCount(visibleIds);

    list.innerHTML = '';
    widgets.forEach((def) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      const isVis = Boolean(config.visible[def.id]);
      const loc = findWidgetLocation(def.id);
      const span = Math.min(colCount, Math.max(1, Number(config.spans[def.id]) || 1));
      const info = span > 1 ? `Ширина: ${span}/${colCount} кол.` : loc ? `Колонка ${loc.colIdx + 1}` : 'Не размещён';
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-col-badge">${info}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        config.visible[def.id] = e.target.checked;
        if (!e.target.checked) delete config.spanStarts[def.id];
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
      version: 7,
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
