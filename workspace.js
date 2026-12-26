/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Гибкая колоночная сетка без прокрутки страницы, стартовая раскладка в 3 колонки,
 * регулировка ширины колонок кнопкой ↔ и авто-растяжение блоков до низа экрана.
 */

(function () {
  'use strict';

  const CONFIG_KEY = 'flow_workplace_config_v3';

  // Виджеты, которые занимают строго высоту своей компактной полоски (не растягиваются)
  const FIXED_HEIGHT_WIDGETS = new Set(['media-header', 'favorites']);

  const DEFAULT_CONFIG = {
    locked: false,
    colMode: 'auto', // 'auto' | 2 | 3
    colWeights: [1, 1.15, 1],
    columns: [
      ['timer'],
      ['media-header', 'radio'],
      ['favorites', 'player']
    ],
    visible: {
      'timer': true,
      'media-header': true,
      'favorites': true,
      'radio': true,
      'player': true
    }
  };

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

  // --- 2. Конфигурация колонок, ширины и видимости ---
  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return structuredClone(DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      return {
        locked: Boolean(parsed.locked),
        colMode: [2, 3].includes(parsed.colMode) ? parsed.colMode : 'auto',
        colWeights: Array.isArray(parsed.colWeights) && parsed.colWeights.length
          ? parsed.colWeights.map((w) => Number(w) || 1)
          : [...DEFAULT_CONFIG.colWeights],
        columns: Array.isArray(parsed.columns) && parsed.columns.length
          ? parsed.columns.map((c) => (Array.isArray(c) ? [...c] : []))
          : structuredClone(DEFAULT_CONFIG.columns),
        visible: { ...DEFAULT_CONFIG.visible, ...(parsed.visible || {}) }
      };
    } catch (e) {
      return structuredClone(DEFAULT_CONFIG);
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

  function ensureColumnCount(targetCount) {
    while (config.columns.length < targetCount) {
      config.columns.push([]);
    }
    while (config.colWeights.length < targetCount) {
      config.colWeights.push(1);
    }
    while (config.columns.length > targetCount) {
      const extra = config.columns.pop();
      config.colWeights.pop();
      const shortestCol = config.columns.reduce(
        (bestIdx, col, idx, arr) => (col.length < arr[bestIdx].length ? idx : bestIdx),
        0
      );
      config.columns[shortestCol].push(...extra);
    }
  }

  function moveWidgetTo(widgetId, targetColIdx, targetItemIdx = null) {
    const loc = findWidgetLocation(widgetId);
    if (loc) {
      config.columns[loc.colIdx].splice(loc.itemIdx, 1);
      if (loc.colIdx === targetColIdx && targetItemIdx !== null && loc.itemIdx < targetItemIdx) {
        targetItemIdx = Math.max(0, targetItemIdx - 1);
      }
    }
    const col = config.columns[targetColIdx];
    if (!col) return;
    if (targetItemIdx === null || targetItemIdx >= col.length) {
      col.push(widgetId);
    } else {
      col.splice(Math.max(0, targetItemIdx), 0, widgetId);
    }
    saveConfig();
    renderWorkspace();
  }

  function cycleColumnWidth(widgetId) {
    const loc = findWidgetLocation(widgetId);
    if (!loc) return;
    const steps = [1, 1.35, 1.75];
    const cur = Number(config.colWeights[loc.colIdx]) || 1;
    const closestIdx = steps.reduce(
      (best, val, i) => (Math.abs(val - cur) < Math.abs(steps[best] - cur) ? i : best),
      0
    );
    config.colWeights[loc.colIdx] = steps[(closestIdx + 1) % steps.length];
    saveConfig();
    renderWorkspace();
  }
  // --- 3. Регистрация и создание карточек виджетов ---
  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      fixedHeight: Boolean(def.fixedHeight) || FIXED_HEIGHT_WIDGETS.has(def.id),
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount
    });

    if (!findWidgetLocation(def.id)) {
      const shortestCol = config.columns.reduce(
        (bestIdx, col, idx, arr) => (col.length < arr[bestIdx].length ? idx : bestIdx),
        0
      );
      config.columns[shortestCol].push(def.id);
    }
    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderWorkspace();
  }

  function getEffectiveColumnCount(visibleCount) {
    if (config.colMode === 2 || config.colMode === 3) {
      return config.colMode;
    }
    if (visibleCount <= 1) return 1;
    if (visibleCount <= 3) return 2;
    return 3;
  }

  function createCardElement(id, def) {
    const card = document.createElement('section');
    card.className = 'fw-widget ' + (def.fixedHeight ? 'is-fixed-height' : 'is-flex-height');
    card.dataset.widgetId = id;
    card.innerHTML = `
      <div class="fw-w-hdr">
        <div class="fw-w-title-wrap">
          <span class="fw-drag-handle" title="Перетащить блок">⋮⋮</span>
          <span class="fw-w-title">${escapeHtml(def.title)}</span>
        </div>
        <div class="fw-w-actions">
          <button type="button" class="fw-w-icon-btn" data-act="width" title="Изменить ширину колонки">↔</button>
          <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть блок">✕</button>
        </div>
      </div>
      <div class="fw-w-body"></div>
    `;

    card.querySelector('[data-act="width"]').addEventListener('click', () => {
      cycleColumnWidth(id);
    });

    card.querySelector('[data-act="hide"]').addEventListener('click', () => {
      config.visible[id] = false;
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
      moveWidgetTo(draggedId, colIdx, null);
    });

    return zone;
  }

  function renderWorkspace() {
    const container = document.getElementById('fw-grid');
    if (!container) return;

    const visibleIds = [...widgets.keys()].filter((id) => config.visible[id]);
    const colCount = getEffectiveColumnCount(visibleIds.length);
    ensureColumnCount(colCount);

    container.classList.toggle('is-locked', config.locked);
    container.dataset.cols = String(colCount);

    updateToolbarUI();

    for (const [id, cardEl] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        cardEl.remove();
        mountedCards.delete(id);
      }
    }

    container.innerHTML = '';

    for (let c = 0; c < colCount; c++) {
      const colEl = document.createElement('div');
      colEl.className = 'fw-col';
      colEl.dataset.colIdx = String(c);
      colEl.style.setProperty('--col-weight', String(config.colWeights[c] || 1));

      colEl.addEventListener('dragover', (e) => {
        if (config.locked || !draggedId) return;
        e.preventDefault();
      });

      colEl.addEventListener('drop', (e) => {
        if (config.locked || !draggedId) return;
        if (e.target.closest('.fw-widget') || e.target.closest('.fw-drop-zone')) return;
        e.preventDefault();
        moveWidgetTo(draggedId, c, null);
      });

      const colItems = (config.columns[c] || []).filter((id) => config.visible[id] && widgets.has(id));
      colEl.dataset.items = String(colItems.length);

      let hasFlex = false;
      colItems.forEach((id) => {
        const def = widgets.get(id);
        if (!def.fixedHeight) hasFlex = true;

        let card = mountedCards.get(id);
        const isNew = !card;
        if (isNew) {
          card = createCardElement(id, def);
          mountedCards.set(id, card);
        }

        card.draggable = !config.locked;
        colEl.appendChild(card);

        if (isNew) {
          const body = card.querySelector('.fw-w-body');
          def.mount(body, card);
        }
      });

      colEl.classList.toggle('has-flex-widget', hasFlex);
      colEl.appendChild(createDropZone(c));
      container.appendChild(colEl);
    }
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
    const order = ['auto', 2, 3];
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
      const colLabel = loc ? `Колонка ${loc.colIdx + 1}` : 'Не размещён';
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-col-badge">${colLabel}</span>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        config.visible[def.id] = e.target.checked;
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
      version: 3,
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
    const colsBtn = document.getElementById('fw-cols-btn');
    const lockBtn = document.getElementById('fw-lock-btn');
    const settingsBtn = document.getElementById('fw-settings-btn');
    const closeBtn = document.getElementById('fw-modal-close');
    const modalBg = document.getElementById('fw-settings-modal');
    const exportBtn = document.getElementById('fw-export-json');
    const importBtn = document.getElementById('fw-import-json');
    const importFile = document.getElementById('fw-import-file');
    const resetBtn = document.getElementById('fw-reset-layout');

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
        config = structuredClone(DEFAULT_CONFIG);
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
    getCardElement: (id) => mountedCards.get(id) || null,
    on,
    off,
    emit,
    getConfig: () => structuredClone(config),
    renderWorkspace
  };
})();
