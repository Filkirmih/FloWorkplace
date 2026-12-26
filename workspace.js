/**
 * Ядро модульного рабочего пространства (workspace.js)
 * Управляет шиной событий, сеткой виджетов, Drag-and-Drop, Lock Layout и JSON-бэкапом
 */

(function () {
  'use strict';

  const CONFIG_STORAGE_KEY = 'flow_workspace_config_v1';

  const defaultConfig = {
    locked: false,
    order: ['timer', 'radio', 'player'],
    visible: {
      timer: true,
      radio: true,
      player: true
    }
  };

  let workspaceConfig = loadConfig();
  const widgets = new Map();
  const listeners = new Map();
  let draggedWidgetId = null;

  // --- 1. Шина событий между модулями ---
  function on(eventName, handler) {
    if (!listeners.has(eventName)) {
      listeners.set(eventName, new Set());
    }
    listeners.get(eventName).add(handler);
    return () => off(eventName, handler);
  }

  function off(eventName, handler) {
    if (listeners.has(eventName)) {
      listeners.get(eventName).delete(handler);
    }
  }

  function emit(eventName, payload) {
    if (!listeners.has(eventName)) return;
    listeners.get(eventName).forEach((fn) => {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[FlowWorkspace] Ошибка в обработчике ${eventName}:`, err);
      }
    });
  }

  // --- 2. Конфигурация workspaceConfig ---
  function loadConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
      if (!raw) return structuredClone(defaultConfig);
      const parsed = JSON.parse(raw);
      return {
        locked: Boolean(parsed.locked),
        order: Array.isArray(parsed.order) ? parsed.order : [...defaultConfig.order],
        visible: { ...defaultConfig.visible, ...(parsed.visible || {}) }
      };
    } catch (e) {
      return structuredClone(defaultConfig);
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(workspaceConfig));
    } catch (e) {}
  }

  // --- 3. Регистрация и отрисовка виджетов ---
  function registerWidget(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;

    widgets.set(def.id, {
      id: def.id,
      title: def.title || def.id,
      defaultVisible: def.defaultVisible !== false,
      mount: def.mount
    });

    if (!workspaceConfig.order.includes(def.id)) {
      workspaceConfig.order.push(def.id);
    }
    if (typeof workspaceConfig.visible[def.id] !== 'boolean') {
      workspaceConfig.visible[def.id] = def.defaultVisible !== false;
    }

    saveConfig();
    renderGrid();
  }

  function renderGrid() {
    const gridEl = document.getElementById('fw-grid');
    if (!gridEl) return;

    gridEl.classList.toggle('is-locked', workspaceConfig.locked);
    gridEl.innerHTML = '';

    const orderedIds = [
      ...workspaceConfig.order.filter((id) => widgets.has(id)),
      ...[...widgets.keys()].filter((id) => !workspaceConfig.order.includes(id))
    ];

    orderedIds.forEach((id) => {
      if (!workspaceConfig.visible[id]) return;
      const widget = widgets.get(id);

      const card = document.createElement('section');
      card.className = 'fw-card';
      card.dataset.widgetId = id;
      card.draggable = !workspaceConfig.locked;

      card.innerHTML = `
        <div class="fw-card-header">
          <div class="fw-card-title-wrap">
            <span class="fw-drag-handle" title="Перетащить блок">⋮⋮</span>
            <h2 class="fw-card-title">${escapeHtml(widget.title)}</h2>
          </div>
          <button type="button" class="fw-btn-icon fw-card-hide" data-hide-id="${id}" title="Скрыть виджет">✕</button>
        </div>
        <div class="fw-card-body"></div>
      `;

      // Скрытие карточки
      card.querySelector('[data-hide-id]').addEventListener('click', () => {
        workspaceConfig.visible[id] = false;
        saveConfig();
        renderGrid();
      });

      // Drag-and-Drop карточек
      card.addEventListener('dragstart', (e) => {
        if (workspaceConfig.locked) {
          e.preventDefault();
          return;
        }
        // Не начинаем перетаскивание карточки, если пользователь тянет слайдер или файл
        if (e.target.closest('input, button, select, textarea')) {
          e.preventDefault();
          return;
        }
        draggedWidgetId = id;
        card.classList.add('is-dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      });

      card.addEventListener('dragend', () => {
        draggedWidgetId = null;
        card.classList.remove('is-dragging');
        gridEl.querySelectorAll('.fw-card').forEach((el) => el.classList.remove('is-drag-over'));
      });

      card.addEventListener('dragover', (e) => {
        if (workspaceConfig.locked || !draggedWidgetId || draggedWidgetId === id) return;
        e.preventDefault();
        card.classList.add('is-drag-over');
      });

      card.addEventListener('dragleave', () => {
        card.classList.remove('is-drag-over');
      });

      card.addEventListener('drop', (e) => {
        if (workspaceConfig.locked || !draggedWidgetId || draggedWidgetId === id) return;
        e.preventDefault();
        card.classList.remove('is-drag-over');
        reorderWidgets(draggedWidgetId, id);
      });

      gridEl.appendChild(card);

      // Монтируем содержимое виджета
      const bodyEl = card.querySelector('.fw-card-body');
      widget.mount(bodyEl);
    });

    updateLockButtonUI();
  }

  function reorderWidgets(fromId, toId) {
    const order = [...workspaceConfig.order];
    const fromIdx = order.indexOf(fromId);
    const toIdx = order.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1) return;

    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, fromId);
    workspaceConfig.order = order;
    saveConfig();
    renderGrid();
  }

  // --- 4. Верхняя панель, Lock Layout, модалка настроек и JSON-бэкап ---
  function updateLockButtonUI() {
    const lockBtn = document.getElementById('fw-lock-btn');
    if (!lockBtn) return;
    lockBtn.textContent = workspaceConfig.locked ? '🔒 Сетка закрыта' : '🔓 Сетка открыта';
    lockBtn.classList.toggle('is-locked', workspaceConfig.locked);
  }

  function toggleLock() {
    workspaceConfig.locked = !workspaceConfig.locked;
    saveConfig();
    renderGrid();
  }

  function openSettingsModal() {
    const modal = document.getElementById('fw-settings-modal');
    const list = document.getElementById('fw-settings-widgets');
    if (!modal || !list) return;

    list.innerHTML = '';
    widgets.forEach((widget) => {
      const label = document.createElement('label');
      label.className = 'fw-settings-row';
      const checked = Boolean(workspaceConfig.visible[widget.id]);
      label.innerHTML = `
        <input type="checkbox" ${checked ? 'checked' : ''} data-widget-toggle="${widget.id}" />
        <span>${escapeHtml(widget.title)}</span>
      `;
      label.querySelector('input').addEventListener('change', (e) => {
        workspaceConfig.visible[widget.id] = e.target.checked;
        saveConfig();
        renderGrid();
      });
      list.appendChild(label);
    });

    modal.classList.add('is-open');
  }

  function closeSettingsModal() {
    const modal = document.getElementById('fw-settings-modal');
    if (modal) modal.classList.remove('is-open');
  }

  function exportAllToJson() {
    const backup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      workspaceConfig,
      storage: {}
    };

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('flow_')) {
        backup.storage[key] = localStorage.getItem(key);
      }
    }

    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flow-workplace-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importAllFromJson(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(e.target.result);
        if (parsed && parsed.storage && typeof parsed.storage === 'object') {
          Object.entries(parsed.storage).forEach(([k, v]) => {
            if (k.startsWith('flow_') && typeof v === 'string') {
              localStorage.setItem(k, v);
            }
          });
        }
        if (parsed && parsed.workspaceConfig) {
          localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(parsed.workspaceConfig));
        }
        window.location.reload();
      } catch (err) {
        alert('Не удалось прочитать файл конфигурации JSON.');
      }
    };
    reader.readAsText(file);
  }

  function resetWorkspace() {
    workspaceConfig = structuredClone(defaultConfig);
    saveConfig();
    renderGrid();
    closeSettingsModal();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function initToolbar() {
    const lockBtn = document.getElementById('fw-lock-btn');
    const settingsBtn = document.getElementById('fw-settings-btn');
    const closeModalBtn = document.getElementById('fw-close-modal');
    const modalBackdrop = document.getElementById('fw-settings-modal');
    const exportBtn = document.getElementById('fw-export-btn');
    const importBtn = document.getElementById('fw-import-btn');
    const importInput = document.getElementById('fw-import-input');
    const resetBtn = document.getElementById('fw-reset-workspace-btn');

    if (lockBtn) lockBtn.addEventListener('click', toggleLock);
    if (settingsBtn) settingsBtn.addEventListener('click', openSettingsModal);
    if (closeModalBtn) closeModalBtn.addEventListener('click', closeSettingsModal);
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) closeSettingsModal();
      });
    }
    if (exportBtn) exportBtn.addEventListener('click', exportAllToJson);
    if (importBtn && importInput) {
      importBtn.addEventListener('click', () => importInput.click());
      importInput.addEventListener('change', (e) => {
        importAllFromJson(e.target.files[0]);
        importInput.value = '';
      });
    }
    if (resetBtn) resetBtn.addEventListener('click', resetWorkspace);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initToolbar();
      renderGrid();
    });
  } else {
    initToolbar();
    renderGrid();
  }

  window.FlowWorkspace = {
    registerWidget,
    on,
    off,
    emit,
    getConfig: () => structuredClone(workspaceConfig),
    renderGrid
  };
})();
