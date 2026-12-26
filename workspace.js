/**
 * Ядро рабочего пространства Flow Workplace (workspace.js)
 * Отвечает за шину событий, 12-колоночную сетку виджетов, Drag-and-Drop,
 * Lock Layout, настройку ширины блоков и экспорт/импорт JSON.
 */

(function () {
  'use strict';

  const CONFIG_KEY = 'flow_workplace_config_v1';

  const DEFAULT_CONFIG = {
    locked: false,
    order: ['timer', 'media-header', 'favorites', 'radio', 'player'],
    visible: {
      'timer': true,
      'media-header': true,
      'favorites': true,
      'radio': true,
      'player': true
    },
    spans: {
      'timer': 4,
      'media-header': 8,
      'favorites': 8,
      'radio': 4,
      'player': 4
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

  // --- 2. Конфигурация workspaceConfig ---
  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (!raw) return structuredClone(DEFAULT_CONFIG);
      const parsed = JSON.parse(raw);
      return {
        locked: Boolean(parsed.locked),
        order: Array.isArray(parsed.order) ? parsed.order : [...DEFAULT_CONFIG.order],
        visible: { ...DEFAULT_CONFIG.visible, ...(parsed.visible || {}) },
        spans: { ...DEFAULT_CONFIG.spans, ...(parsed.spans || {}) }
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

  // --- 3. Регистрация и отрисовка виджетов ---
  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      defaultSpan: def.defaultSpan || 4,
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount
    });

    if (!config.order.includes(def.id)) {
      config.order.push(def.id);
    }
    if (typeof config.visible[def.id] !== 'boolean') {
      config.visible[def.id] = def.defaultVisible !== false;
    }
    if (!config.spans[def.id]) {
      config.spans[def.id] = def.defaultSpan || 4;
    }

    saveConfig();
    renderWorkspace();
  }

  function getCardElement(widgetId) {
    return mountedCards.get(widgetId) || null;
  }

  function cycleWidgetSpan(widgetId) {
    const steps = [4, 6, 8, 12];
    const cur = config.spans[widgetId] || 4;
    const next = steps[(steps.indexOf(cur) + 1) % steps.length];
    config.spans[widgetId] = next;
    saveConfig();
    const card = mountedCards.get(widgetId);
    if (card) {
      card.style.setProperty('--span', String(next));
      card.dataset.span = String(next);
    }
  }

  function renderWorkspace() {
    const grid = document.getElementById('fw-grid');
    if (!grid) return;

    grid.classList.toggle('is-locked', config.locked);
    updateLockUI();

    const orderedIds = [
      ...config.order.filter((id) => widgets.has(id)),
      ...[...widgets.keys()].filter((id) => !config.order.includes(id))
    ];

    // Удаляем карточки скрытых или удалённых виджетов
    for (const [id, cardEl] of mountedCards.entries()) {
      if (!config.visible[id] || !widgets.has(id)) {
        cardEl.remove();
        mountedCards.delete(id);
      }
    }

    orderedIds.forEach((id) => {
      if (!config.visible[id]) return;
      const def = widgets.get(id);
      const span = config.spans[id] || def.defaultSpan || 4;

      let card = mountedCards.get(id);
      const isNew = !card;

      if (isNew) {
        card = document.createElement('section');
        card.className = 'fw-widget';
        card.dataset.widgetId = id;
        card.innerHTML = `
          <div class="fw-w-hdr">
            <div class="fw-w-title-wrap">
              <span class="fw-drag-handle" title="Перетащить модуль">⋮⋮</span>
              <span class="fw-w-title">${escapeHtml(def.title)}</span>
            </div>
            <div class="fw-w-actions">
              <button type="button" class="fw-w-icon-btn" data-act="span" title="Изменить ширину блока">↔</button>
              <button type="button" class="fw-w-icon-btn" data-act="hide" title="Скрыть модуль">✕</button>
            </div>
          </div>
          <div class="fw-w-body"></div>
        `;

        card.querySelector('[data-act="span"]').addEventListener('click', () => {
          cycleWidgetSpan(id);
        });

        card.querySelector('[data-act="hide"]').addEventListener('click', () => {
          config.visible[id] = false;
          saveConfig();
          renderWorkspace();
        });

        bindCardDnD(card, id, grid);
        mountedCards.set(id, card);
      }

      card.draggable = !config.locked;
      card.style.setProperty('--span', String(span));
      card.dataset.span = String(span);
      grid.appendChild(card);

      if (isNew) {
        const body = card.querySelector('.fw-w-body');
        def.mount(body, card);
      }
    });
  }

  function bindCardDnD(card, id, grid) {
    card.addEventListener('dragstart', (e) => {
      if (config.locked) {
        e.preventDefault();
        return;
      }
      if (e.target.closest('input, button, select, textarea, .pc-list, .pc-flist, .log-list')) {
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
      card.classList.remove('is-dragging');
      grid.querySelectorAll('.fw-widget').forEach((el) => el.classList.remove('is-drag-over'));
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
      card.classList.remove('is-drag-over');
      const order = [...config.order];
      const fromIdx = order.indexOf(draggedId);
      const toIdx = order.indexOf(id);
      if (fromIdx !== -1 && toIdx !== -1) {
        order.splice(fromIdx, 1);
        order.splice(toIdx, 0, draggedId);
        config.order = order;
        saveConfig();
        renderWorkspace();
      }
    });
  }

  // --- 4. Верхняя панель, модальное окно и JSON-бэкап ---
  function updateLockUI() {
    const btn = document.getElementById('fw-lock-btn');
    if (!btn) return;
    btn.textContent = config.locked ? '🔒 Сетка закрыта' : '🔓 Сетка открыта';
    btn.classList.toggle('is-locked', config.locked);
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
      const span = config.spans[def.id] || def.defaultSpan || 4;
      row.innerHTML = `
        <span class="fw-modal-left">
          <input type="checkbox" ${isVis ? 'checked' : ''} />
          <span>${escapeHtml(def.title)}</span>
        </span>
        <span class="fw-modal-span">Ширина: ${span}/12</span>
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
      version: 1,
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
    const lockBtn = document.getElementById('fw-lock-btn');
    const settingsBtn = document.getElementById('fw-settings-btn');
    const closeBtn = document.getElementById('fw-modal-close');
    const modalBg = document.getElementById('fw-settings-modal');
    const exportBtn = document.getElementById('fw-export-json');
    const importBtn = document.getElementById('fw-import-json');
    const importFile = document.getElementById('fw-import-file');
    const resetBtn = document.getElementById('fw-reset-layout');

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
    getCardElement,
    on,
    off,
    emit,
    getConfig: () => structuredClone(config),
    renderWorkspace
  };
})();
