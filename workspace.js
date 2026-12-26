/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Многоколоночная сетка (1..4 колонки), точное расширение каждого блока
 * кнопками − и + на 1..4 колонки, пустые слоты для сброса и JSON-бэкап.
 */

(function () {
  'use strict';

  const CONFIG_KEY = 'flow_workplace_config_v4';

  // Виджеты, которые по умолчанию занимают 2 вертикальных ряда (высокие блоки)
  const TALL_WIDGETS = new Set(['timer']);

  const DEFAULT_CONFIG = {
    locked: false,
    colMode: 'auto', // 'auto' | 2 | 3 | 4
    order: ['timer', 'media-header', 'favorites', 'radio', 'player'],
    spans: {
      'timer': 1,
      'media-header': 1,
      'favorites': 1,
      'radio': 1,
      'player': 1
    },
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

  // --- 2. Конфигурация сетки, ширины (1..4 колонки) и видимости ---
  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return structuredClone(DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      return {
        locked: Boolean(parsed.locked),
        colMode: [2, 3, 4].includes(parsed.colMode) ? parsed.colMode : 'auto',
        order: Array.isArray(parsed.order) ? [...parsed.order] : [...DEFAULT_CONFIG.order],
        spans: { ...DEFAULT_CONFIG.spans, ...(parsed.spans || {}) },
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

  function getEffectiveColumnCount(visibleCount) {
    if ([2, 3, 4].includes(config.colMode)) {
      return config.colMode;
    }
    if (visibleCount <= 1) return 1;
    if (visibleCount <= 3) return 2;
    return 3;
  }

  function changeWidgetSpan(widgetId, delta) {
    const visibleCount = [...widgets.keys()].filter((id) => config.visible[id]).length;
    const maxCols = getEffectiveColumnCount(visibleCount);
    const current = Math.min(maxCols, Math.max(1, Number(config.spans[widgetId]) || 1));
    const next = Math.min(4, Math.min(maxCols, Math.max(1, current + delta)));
    if (next === current) return;
    config.spans[widgetId] = next;
    saveConfig();
    renderWorkspace();
  }

  function moveWidgetOrder(fromId, toId) {
    const order = [...config.order];
    const fromIdx = order.indexOf(fromId);
    const toIdx = order.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, fromId);
    config.order = order;
    saveConfig();
    renderWorkspace();
  }

  function moveWidgetToEnd(widgetId) {
    const order = [...config.order];
    const idx = order.indexOf(widgetId);
    if (idx === -1) return;
    order.splice(idx, 1);
    order.push(widgetId);
    config.order = order;
    saveConfig();
    renderWorkspace();
  }

  // --- 3. Регистрация и создание карточек виджетов ---
  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      isTall: Boolean(def.isTall) || TALL_WIDGETS.has(def.id),
      defaultSpan: Math.min(4, Math.max(1, Number(def.defaultSpan) || 1)),
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount
    });

    if (!config.order.includes(def.id)) {
      config.order.push(def.id);
    }
    if (!config.spans[def.id]) {
      config.spans[def.id] = Math.min(4, Math.max(1, Number(def.defaultSpan) || 1));
    }
    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderWorkspace();
  }

  function createCardElement(id, def) {
    const card = document.createElement('section');
    card.className = 'fw-widget';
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
      moveWidgetOrder(draggedId, id);
    });

    return card;
  }
  function createEmptySlot() {
    const slot = document.createElement('div');
    slot.className = 'fw-empty-slot';
    slot.textContent = 'Перетащите блок сюда';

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
      slot.classList.remove('is-over');
      moveWidgetToEnd(draggedId);
    });

    return slot;
  }

  function renderWorkspace() {
    const container = document.getElementById('fw-grid');
    if (!container) return;

    const orderedIds = [
      ...config.order.filter((id) => widgets.has(id)),
      ...[...widgets.keys()].filter((id) => !config.order.includes(id))
    ];
    config.order = orderedIds;

    const visibleIds = orderedIds.filter((id) => config.visible[id]);
    const colCount = getEffectiveColumnCount(visibleIds.length);

    container.classList.toggle('is-locked', config.locked);
    container.dataset.cols = String(colCount);
    container.style.setProperty('--cols', String(colCount));

    updateToolbarUI();

    for (const [id, cardEl] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        cardEl.remove();
        mountedCards.delete(id);
      }
    }

    container.innerHTML = '';

    // Разрешаем бросать блок в любое пустое пространство самой сетки
    container.addEventListener('dragover', (e) => {
      if (config.locked || !draggedId) return;
      e.preventDefault();
    });

    container.addEventListener('drop', (e) => {
      if (config.locked || !draggedId) return;
      if (e.target.closest('.fw-widget') || e.target.closest('.fw-empty-slot')) return;
      e.preventDefault();
      moveWidgetToEnd(draggedId);
    });

    visibleIds.forEach((id) => {
      const def = widgets.get(id);
      const rawSpan = Math.max(1, Number(config.spans[id]) || 1);
      const effectiveSpan = Math.min(colCount, rawSpan);

      let card = mountedCards.get(id);
      const isNew = !card;
      if (isNew) {
        card = createCardElement(id, def);
        mountedCards.set(id, card);
      }

      card.draggable = !config.locked;
      card.style.setProperty('--span', String(effectiveSpan));
      card.style.setProperty('--row-span', def.isTall ? '2' : '1');

      const badge = card.querySelector('[data-role="span-badge"]');
      if (badge) badge.textContent = `${effectiveSpan}/${colCount}`;

      const decBtn = card.querySelector('[data-act="dec-w"]');
      const incBtn = card.querySelector('[data-act="inc-w"]');
      if (decBtn) decBtn.disabled = effectiveSpan <= 1;
      if (incBtn) incBtn.disabled = effectiveSpan >= colCount;

      container.appendChild(card);

      if (isNew) {
        const body = card.querySelector('.fw-w-body');
        def.mount(body, card);
      }
    });

    // Добавляем свободный слот в конец сетки для удобного сброса на пустое место
    if (visibleIds.length > 0) {
      container.appendChild(createEmptySlot());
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

    const visibleCount = [...widgets.keys()].filter((id) => config.visible[id]).length;
    const colCount = getEffectiveColumnCount(visibleCount);

    list.innerHTML = '';
    widgets.forEach((def) => {
      const row = document.createElement('label');
      row.className = 'fw-modal-item';
      const isVis = Boolean(config.visible[def.id]);
      const span = Math.min(colCount, Math.max(1, Number(config.spans[def.id]) || 1));
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-col-badge">Ширина: ${span}/${colCount} кол.</span>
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
      version: 4,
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
