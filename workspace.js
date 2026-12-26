(() => {
  const CFG_KEY = 'flow_workplace_cfg_v1';

  // Реестр всех доступных модулей (будет пополняться на следующих этапах)
  const MODULE_CATALOG = [
    {
      id: 'flow-timer',
      title: '⏱ Потоковый таймер',
      category: 'Время и аудио (Ядро Flow)',
      defaultEnabled: true,
      defaultSpan: 1,
      desc: 'Таймер плавного потока, стоп-кран, фоновые шумы и журнал циклов'
    },
    {
      id: 'media-hub',
      title: '🎧 Музыка и Радио',
      category: 'Время и аудио (Ядро Flow)',
      defaultEnabled: true,
      defaultSpan: 2,
      desc: 'Единый плеер с онлайн-радио (Radio Browser), избранным и локальной фонотекой'
    }
  ];

  // Готовые профили из дорожной карты
  const PRESETS = {
    full: {
      name: 'Рабочий стол (Всё)',
      modules: ['flow-timer', 'media-hub'],
      spans: { 'flow-timer': 1, 'media-hub': 2 }
    },
    focus: {
      name: 'Глубокий фокус',
      modules: ['flow-timer', 'media-hub'],
      spans: { 'flow-timer': 1, 'media-hub': 2 }
    },
    timerOnly: {
      name: 'Только Таймер',
      modules: ['flow-timer'],
      spans: { 'flow-timer': 1 }
    }
  };

  const DEFAULT_CFG = {
    locked: false,
    dnd: false,
    dndStartedAt: 0,
    activePreset: 'full',
    order: ['flow-timer', 'media-hub'],
    enabled: { 'flow-timer': true, 'media-hub': true },
    spans: { 'flow-timer': 1, 'media-hub': 2 },
    collapsed: {}
  };

  let cfg = loadConfig();
  const mountedModules = new Map(); // id -> { mount, unmount, getSummary }
  const deferredToasts = [];
  let draggedId = null;

  function loadConfig() {
    try {
      const raw = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        return {
          ...DEFAULT_CFG,
          ...raw,
          enabled: { ...DEFAULT_CFG.enabled, ...(raw.enabled || {}) },
          spans: { ...DEFAULT_CFG.spans, ...(raw.spans || {}) },
          collapsed: { ...(raw.collapsed || {}) }
        };
      }
    } catch (e) {}
    return JSON.parse(JSON.stringify(DEFAULT_CFG));
  }

  function saveConfig() {
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  // --- Регистрация модулей ---
  function registerModule(id, handlers) {
    mountedModules.set(id, handlers);
  }

  // --- Уровень 1: Верхняя панель ---
  function renderTopbar() {
    const tb = document.getElementById('wpTopbar');
    if (!tb) return;

    const presetsHtml = Object.entries(PRESETS).map(([key, pr]) =>
      `<button type="button" class="wp-preset-pill ${cfg.activePreset === key ? 'active' : ''}" data-preset="${key}">${pr.name}</button>`
    ).join('');

    tb.innerHTML = `
      <div class="wp-tb-left">
        <div class="wp-brand"><span class="wp-brand-dot"></span><span>Flow Workplace</span></div>
        <button type="button" class="wp-tb-btn ${cfg.dnd ? 'active-dnd' : ''}" id="wpDndBtn">
          ${cfg.dnd ? '🔴 На совещании (Звук выкл)' : '🟢 На месте'}
        </button>
      </div>
      <div class="wp-tb-center">
        ${presetsHtml}
      </div>
      <div class="wp-tb-right">
        <button type="button" class="wp-tb-btn ${cfg.locked ? 'active-lock' : ''}" id="wpLockBtn" title="Заблокировать перетаскивание">
          ${cfg.locked ? '🔒 Сетка закрыта' : '🔓 Сетка открыта'}
        </button>
        <button type="button" class="wp-tb-btn" id="wpSettingsBtn">⚙️ Модули</button>
      </div>
    `;

    tb.querySelector('#wpDndBtn').onclick = toggleDnd;
    tb.querySelector('#wpLockBtn').onclick = () => {
      cfg.locked = !cfg.locked;
      saveConfig();
      renderTopbar();
      document.getElementById('wpGrid')?.classList.toggle('is-locked', cfg.locked);
    };
    tb.querySelector('#wpSettingsBtn').onclick = openSettingsModal;
    tb.querySelectorAll('[data-preset]').forEach(btn => {
      btn.onclick = () => applyPreset(btn.dataset.preset);
    });
  }

  function toggleDnd() {
    cfg.dnd = !cfg.dnd;
    cfg.dndStartedAt = cfg.dnd ? Date.now() : 0;
    saveConfig();
    renderTopbar();

    if (cfg.dnd) {
      // Ставим радио/музыку на паузу при входе на совещание
      window.FlowMedia?.stopRadio?.(true);
      window.FlowMedia?.stopMusic?.(true);
      window.FlowMedia?.refresh?.();
      notify({
        id: 'dnd-status',
        level: 2,
        badge: 'Режим совещания',
        title: 'Звук поставлен на паузу',
        desc: 'Некритичные напоминания будут отложены до завершения встречи.',
        autoCloseMs: 4000
      });
    } else {
      // Показываем отложенные уведомления, если накопились
      while (deferredToasts.length) {
        const item = deferredToasts.shift();
        renderToast(item);
      }
    }
  }

  function applyPreset(key) {
    const pr = PRESETS[key];
    if (!pr) return;
    cfg.activePreset = key;
    MODULE_CATALOG.forEach(m => {
      cfg.enabled[m.id] = pr.modules.includes(m.id);
      if (pr.spans[m.id]) cfg.spans[m.id] = pr.spans[m.id];
    });
    saveConfig();
    renderTopbar();
    renderGrid();
  }

  // --- Уровень 2: Сетка виджетов и Drag-and-Drop ---
  function renderGrid() {
    const grid = document.getElementById('wpGrid');
    if (!grid) return;
    grid.classList.toggle('is-locked', cfg.locked);

    // Актуализируем список order, если появились новые модули в каталоге
    MODULE_CATALOG.forEach(m => {
      if (!cfg.order.includes(m.id)) cfg.order.push(m.id);
    });

    // Размонтируем отключённые
    MODULE_CATALOG.forEach(m => {
      if (!cfg.enabled[m.id]) {
        const mod = mountedModules.get(m.id);
        if (mod && typeof mod.unmount === 'function') mod.unmount();
      }
    });

    grid.innerHTML = '';

    cfg.order.forEach(id => {
      const meta = MODULE_CATALOG.find(m => m.id === id);
      if (!meta || !cfg.enabled[id]) return;

      const span = cfg.spans[id] || meta.defaultSpan || 1;
      const isCollapsed = !!cfg.collapsed[id];
      const mod = mountedModules.get(id);
      const summary = isCollapsed && mod?.getSummary ? mod.getSummary() : '';

      const card = document.createElement('section');
      card.className = `wp-widget ${span === 2 ? 'span-2' : ''} ${isCollapsed ? 'collapsed' : ''}`;
      card.dataset.modId = id;
      card.draggable = !cfg.locked;

      card.innerHTML = `
        <div class="wp-w-hdr">
          <div class="wp-w-left">
            <span class="wp-drag-handle" title="Перетащить блок">⋮⋮</span>
            <span class="wp-w-title">${meta.title}</span>
            ${summary ? `<span class="wp-w-summary">${summary}</span>` : ''}
          </div>
          <div class="wp-w-actions">
            <button type="button" class="wp-w-act" data-act="span" title="Ширина 1x / 2x">${span === 2 ? '1x' : '2x'}</button>
            <button type="button" class="wp-w-act" data-act="collapse" title="Свернуть / Развернуть">${isCollapsed ? '▼' : '▲'}</button>
          </div>
        </div>
        <div class="wp-w-body" id="wp-body-${id}"></div>
      `;

      // Кнопки карточки
      card.querySelector('[data-act="span"]').onclick = () => {
        cfg.spans[id] = (cfg.spans[id] || 1) === 2 ? 1 : 2;
        saveConfig();
        renderGrid();
      };
      card.querySelector('[data-act="collapse"]').onclick = () => {
        cfg.collapsed[id] = !cfg.collapsed[id];
        saveConfig();
        renderGrid();
      };

      // Drag-and-Drop логика
      card.addEventListener('dragstart', e => {
        if (cfg.locked) { e.preventDefault(); return; }
        draggedId = id;
        card.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('dragend', () => {
        draggedId = null;
        card.classList.remove('dragging');
        grid.querySelectorAll('.drag-target').forEach(el => el.classList.remove('drag-target'));
      });
      card.addEventListener('dragover', e => {
        if (cfg.locked || !draggedId || draggedId === id) return;
        e.preventDefault();
        card.classList.add('drag-target');
      });
      card.addEventListener('dragleave', () => {
        card.classList.remove('drag-target');
      });
      card.addEventListener('drop', e => {
        e.preventDefault();
        card.classList.remove('drag-target');
        if (cfg.locked || !draggedId || draggedId === id) return;
        const fromIdx = cfg.order.indexOf(draggedId);
        const toIdx = cfg.order.indexOf(id);
        if (fromIdx >= 0 && toIdx >= 0) {
          cfg.order.splice(fromIdx, 1);
          cfg.order.splice(toIdx, 0, draggedId);
          saveConfig();
          renderGrid();
        }
      });

      grid.appendChild(card);

      // Монтируем содержимое модуля
      const bodyEl = card.querySelector(`#wp-body-${id}`);
      if (mod && typeof mod.mount === 'function') {
        mod.mount(bodyEl, card);
      }
    });
  }

  function updateWidgetSummary(id, text) {
    const card = document.querySelector(`.wp-widget[data-mod-id="${id}"]`);
    if (!card) return;
    let badge = card.querySelector('.wp-w-summary');
    if (!text || !card.classList.contains('collapsed')) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'wp-w-summary';
      card.querySelector('.wp-w-left').appendChild(badge);
    }
    badge.textContent = text;
  }

  // --- Уровень 3: Единая очередь тостов ---
  function notify(opts) {
    // opts: { id, level: 1|2|3, badge, title, desc, critical, actions: [{label, primary, onClick}], autoCloseMs }
    if (cfg.dnd && !opts.critical) {
      deferredToasts.push(opts);
      return;
    }
    renderToast(opts);
  }

  function dismissToast(id) {
    const stack = document.getElementById('wpToasts');
    if (!stack) return;
    const old = stack.querySelector(`[data-toast-id="${id}"]`);
    if (old) old.remove();
  }

  function renderToast(opts) {
    const stack = document.getElementById('wpToasts');
    if (!stack) return;
    if (opts.id) dismissToast(opts.id);

    const el = document.createElement('div');
    el.className = `wp-toast lvl-${opts.level || 1}`;
    if (opts.id) el.dataset.toastId = opts.id;

    const actionsHtml = (opts.actions || []).map((a, idx) =>
      `<button type="button" data-tact="${idx}" style="${a.primary ? 'background:rgba(104,184,142,.28);border-color:rgba(104,184,142,.65);color:#eaf8f0' : ''}">${a.label}</button>`
    ).join('');

    el.innerHTML = `
      <div class="wp-toast-top">
        <span class="wp-toast-badge">${opts.badge || 'Flow'}</span>
        <button type="button" data-tclose="1" style="padding:2px 7px;border:none;background:transparent;color:var(--muted)">✕</button>
      </div>
      <div class="wp-toast-title">${opts.title || ''}</div>
      ${opts.desc ? `<div class="wp-toast-desc">${opts.desc}</div>` : ''}
      ${actionsHtml ? `<div class="wp-toast-bar">${actionsHtml}</div>` : ''}
    `;

    el.querySelector('[data-tclose]').onclick = () => el.remove();
    (opts.actions || []).forEach((a, idx) => {
      const btn = el.querySelector(`[data-tact="${idx}"]`);
      if (btn) btn.onclick = () => {
        el.remove();
        if (typeof a.onClick === 'function') a.onClick();
      };
    });

    stack.appendChild(el);
    if (opts.autoCloseMs) {
      setTimeout(() => el.remove(), opts.autoCloseMs);
    }
  }

  // --- Модальное окно настроек (Каталог + Экспорт/Импорт JSON) ---
  function openSettingsModal() {
    const bd = document.getElementById('wpModalBackdrop');
    if (!bd) return;

    const cats = {};
    MODULE_CATALOG.forEach(m => {
      if (!cats[m.category]) cats[m.category] = [];
      cats[m.category].push(m);
    });

    const catsHtml = Object.entries(cats).map(([catName, mods]) => `
      <div>
        <div class="wp-cat-title">${catName}</div>
        ${mods.map(m => `
          <div class="wp-mod-row">
            <label>
              <input type="checkbox" data-mod-chk="${m.id}" ${cfg.enabled[m.id] ? 'checked' : ''}>
              <div>
                <div style="font-size:13px;font-weight:600;color:var(--text)">${m.title}</div>
                <div style="font-size:11.5px;color:var(--muted)">${m.desc}</div>
              </div>
            </label>
          </div>
        `).join('')}
      </div>
    `).join('');

    bd.innerHTML = `
      <div class="wp-modal">
        <div class="wp-modal-hdr">
          <strong style="font-size:15px">⚙️ Настройка рабочего пространства</strong>
          <button type="button" id="wpCloseModal">✕ Закрыть</button>
        </div>
        <div class="wp-modal-body">
          ${catsHtml}
          <div>
            <div class="wp-cat-title">Резервная копия и перенос между устройствами (JSON)</div>
            <div class="wp-json-box">
              <button type="button" id="wpExportJson">⬇ Скачать конфигурацию (JSON)</button>
              <button type="button" id="wpImportJson">⬆ Загрузить из JSON</button>
              <input type="file" id="wpJsonFile" accept=".json" style="display:none">
            </div>
          </div>
        </div>
      </div>
    `;

    bd.classList.add('open');
    bd.onclick = e => { if (e.target === bd) bd.classList.remove('open'); };
    bd.querySelector('#wpCloseModal').onclick = () => bd.classList.remove('open');

    bd.querySelectorAll('[data-mod-chk]').forEach(chk => {
      chk.onchange = () => {
        cfg.enabled[chk.dataset.modChk] = chk.checked;
        cfg.activePreset = '';
        saveConfig();
        renderTopbar();
        renderGrid();
      };
    });

    bd.querySelector('#wpExportJson').onclick = () => {
      const dump = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('flow_')) dump[k] = localStorage.getItem(k);
      }
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `flow-workplace-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    };

    const fileInp = bd.querySelector('#wpJsonFile');
    bd.querySelector('#wpImportJson').onclick = () => fileInp.click();
    fileInp.onchange = async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        Object.entries(data).forEach(([k, v]) => {
          if (k.startsWith('flow_')) localStorage.setItem(k, String(v));
        });
        location.reload();
      } catch (err) {
        alert('Ошибка чтения JSON файла');
      }
    };
  }

  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('bg-sleep', document.hidden);
  });

  window.FlowCore = {
    registerModule,
    notify,
    dismissToast,
    updateWidgetSummary,
    isDnd: () => cfg.dnd,
    boot: () => {
      renderTopbar();
      renderGrid();
    }
  };
})();
