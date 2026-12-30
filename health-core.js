(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_core_v1';

  const DEFAULT_PREFS = {
    activeTab: 'water',
    deferDuringFocus: false,
    soundEnabled: true,
    notifEnabled: true,
    disabledTabs: []
  };

  const MAX_DEFER_MS = 5 * 60 * 1000;

  let prefs = loadPrefs();
  const tabs = new Map();
  const tabStatus = new Map();
  const deferredQueue = new Map();
  let dom = {};
  let cfgOpen = false;
  let focusWatcherTimer = null;
  let wasInFocus = false;

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS, disabledTabs: [] };
      return {
        activeTab: typeof raw.activeTab === 'string' ? raw.activeTab : 'water',
        deferDuringFocus: raw.deferDuringFocus === true,
        soundEnabled: raw.soundEnabled !== false,
        notifEnabled: raw.notifEnabled !== false,
        disabledTabs: Array.isArray(raw.disabledTabs)
          ? raw.disabledTabs.filter(x => typeof x === 'string')
          : []
      };
    } catch (e) {
      return { ...DEFAULT_PREFS, disabledTabs: [] };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function isTabEnabled(id) {
    return !prefs.disabledTabs.includes(id);
  }

  function injectStyles() {
    if (document.getElementById('fw-health-core-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-core-styles';
    st.textContent = [
      '.fw-h-shell{display:flex;flex-direction:column;height:100%;min-height:0;gap:8px}',
      '.fw-h-nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(0,1fr));gap:5px;flex-shrink:0}',
      '.fw-h-tab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:6px 4px;border-radius:10px;background:rgba(10,14,22,.5);border:1px solid var(--brd);color:var(--muted);transition:all .2s;position:relative;min-width:0}',
      '.fw-h-tab:hover{background:rgba(255,255,255,.07);color:var(--text)}',
      '.fw-h-tab.active{background:rgba(91,155,213,.22);border-color:rgba(91,155,213,.62);color:var(--text)}',
      '.fw-h-tab[data-htab="water"].active{background:rgba(56,189,248,.2);border-color:rgba(56,189,248,.6)}',
      '.fw-h-tab[data-htab="eyes"].active{background:rgba(104,184,142,.22);border-color:rgba(104,184,142,.6)}',
      '.fw-h-tab[data-htab="posture"].active{background:rgba(229,192,91,.2);border-color:rgba(229,192,91,.6)}',
      '.fw-h-tab[data-htab="exercises"].active{background:rgba(167,139,250,.22);border-color:rgba(167,139,250,.6)}',
      '.fw-h-trow{display:flex;align-items:center;gap:4px;font-size:11.5px;font-weight:600;white-space:nowrap}',
      '.fw-h-tsub{font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}',
      '.fw-h-tab.active .fw-h-tsub{color:var(--text);opacity:.88}',
      '.fw-h-dot{position:absolute;top:5px;right:5px;width:6px;height:6px;border-radius:50%;background:var(--w1);box-shadow:0 0 8px var(--w1);display:none}',
      '.fw-h-tab.has-alert .fw-h-dot{display:block}',
      '.fw-h-bar{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;border-radius:10px;background:rgba(10,14,22,.4);border:1px solid rgba(255,255,255,.06);font-size:10.5px;color:var(--muted);flex-shrink:0}',
      '.fw-h-pill-btn{padding:2px 7px;border-radius:10px;font-size:10.5px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted);display:inline-flex;align-items:center;gap:4px}',
      '.fw-h-pill-btn.on{background:rgba(104,184,142,.18);border-color:rgba(104,184,142,.48);color:#aef0cc}',
      '.fw-h-toggles{display:grid;grid-template-columns:repeat(2,1fr);gap:5px;padding:6px 8px;border-radius:12px;background:rgba(10,14,22,.6);border:1px solid rgba(91,155,213,.3);flex-shrink:0}',
      '.fw-h-tog-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid var(--brd);font-size:11px;color:var(--text);cursor:pointer}',
      '.fw-h-tog-item.off{opacity:.5}',
      '.fw-h-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}',
      '.fw-h-pane{display:none;flex:1 1 0;min-height:0;flex-direction:column;gap:7px;overflow-y:auto;overflow-x:hidden;padding-right:2px}',
      '.fw-h-pane.open{display:flex}',
      '.fw-h-card{background:rgba(10,14,22,.44);border:1px solid var(--brd);border-radius:14px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
      '.fw-h-row{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.fw-h-title{font-size:12.5px;font-weight:600;color:var(--text)}',
      '.fw-h-muted{font-size:11px;color:var(--muted);line-height:1.4}',
      '.fw-h-btn{height:30px;padding:0 11px;border-radius:10px;font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;justify-content:center;gap:5px}',
      '.fw-h-btn.mint{background:linear-gradient(180deg,rgba(104,184,142,.34),rgba(104,184,142,.18));border:1px solid rgba(104,184,142,.62);color:#eaf8f0}',
      '.fw-h-btn.amber{background:linear-gradient(180deg,rgba(229,192,91,.34),rgba(229,192,91,.18));border:1px solid rgba(229,192,91,.62);color:#fdf6df}',
      '.fw-h-btn.violet{background:linear-gradient(180deg,rgba(167,139,250,.34),rgba(167,139,250,.18));border:1px solid rgba(167,139,250,.62);color:#f3e8ff}',
      '.fw-h-btn.sec{background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--text);font-weight:500}',
      '.fw-h-empty-all{flex:1;display:flex;align-items:center;justify-content:center;text-align:center;font-size:12px;color:var(--muted);padding:16px}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-bar,',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-toggles,',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-body{display:none!important}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-shell{justify-content:center}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-nav{gap:4px}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .fw-h-tab{padding:4px 2px}'
    ].join('');
    document.head.appendChild(st);
  }

  function isUserInDeepFocus() {
    const modeEl = document.querySelector('.fw-t-mode');
    if (!modeEl || modeEl.offsetParent === null) return false;
    return modeEl.classList.contains('work') || modeEl.classList.contains('pomo');
  }

  function playSoftCue() {
    if (!prefs.soundEnabled) return;
    window.FlowWorkspace?.emit('media:duck', { hold: 2000 });
    window.FlowMedia?.duck?.(2000);
    if (window.FlowTimerCore?.playSignal) {
      window.FlowTimerCore.playSignal(0, false);
    }
  }

  function makeHealthBanner(accentHex, bgHex, tagText, titleText, subText) {
    const c = document.createElement('canvas');
    c.width = 360; c.height = 180;
    const x = c.getContext('2d');
    x.fillStyle = bgHex; x.fillRect(0, 0, 360, 180);
    x.fillStyle = accentHex; x.fillRect(0, 0, 8, 180);
    x.font = 'bold 11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = accentHex;
    x.fillText(tagText, 26, 40);
    x.font = 'bold 21px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = '#f4f7fb';
    x.fillText(String(titleText || '').slice(0, 26), 26, 80);
    x.font = '500 14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    x.fillStyle = '#9aa1b0';
    x.fillText(String(subText || 'Flow Workplace · Офисное здоровье').slice(0, 38), 26, 118);
    return c.toDataURL('image/png');
  }

  function deliverReminder(payload) {
    const { tabId, title, body, accent = '#5b9bd5', bg = '#102236', tagLabel = 'ОФИСНОЕ ЗДОРОВЬЕ' } = payload;
    if (!isTabEnabled(tabId)) return;
    setTabAlert(tabId, true);
    playSoftCue();
    if (prefs.notifEnabled && 'Notification' in window && Notification.permission === 'granted') {
      const image = makeHealthBanner(accent, bg, tagLabel, title, body);
      try {
        const n = new Notification(title, {
          body, icon: image, image, tag: `flow-health-${tabId}`,
          renotify: true, requireInteraction: true
        });
        n.onclick = () => { window.focus(); switchTab(tabId); n.close(); };
      } catch (e) {}
    }
  }

  function notify(payload) {
    if (!payload || !payload.tabId || !isTabEnabled(payload.tabId)) return;

    if (prefs.deferDuringFocus && isUserInDeepFocus()) {
      const now = Date.now();
      const existing = deferredQueue.get(payload.tabId);
      if (!existing) {
        deferredQueue.set(payload.tabId, { payload, ts: now });
      } else {
        existing.payload = payload;
      }
      setTabAlert(payload.tabId, true);

      const queued = deferredQueue.get(payload.tabId);
      if (queued && now - queued.ts > MAX_DEFER_MS) {
        deferredQueue.delete(payload.tabId);
        deliverReminder(payload);
      }
      return;
    }

    deliverReminder(payload);
  }

  function flushDeferredQueue() {
    if (!deferredQueue.size) return;
    const items = [...deferredQueue.values()].map(v => v.payload);
    deferredQueue.clear();
    items.forEach((item, idx) => {
      setTimeout(() => deliverReminder(item), idx * 600);
    });
  }

  function getOrderedTabs() {
    const order = ['water', 'eyes', 'posture', 'exercises'];
    return [
      ...order.map(id => tabs.get(id)).filter(Boolean),
      ...[...tabs.values()].filter(t => !order.includes(t.id))
    ];
  }

  function toggleTabEnabled(id) {
    const idx = prefs.disabledTabs.indexOf(id);
    if (idx >= 0) {
      prefs.disabledTabs.splice(idx, 1);
      prefs.activeTab = id;
    } else {
      prefs.disabledTabs.push(id);
      deferredQueue.delete(id);
      if (prefs.activeTab === id) {
        const nextEnabled = getOrderedTabs().find(t => isTabEnabled(t.id));
        if (nextEnabled) prefs.activeTab = nextEnabled.id;
      }
    }
    savePrefs();
    renderNav();
    renderTopBar();
    showActivePane();
    if (isTabEnabled(prefs.activeTab)) {
      tabs.get(prefs.activeTab)?.onActivate?.();
    }
  }

  function enableAllTabs() {
    prefs.disabledTabs = [];
    if (!prefs.activeTab || !tabs.has(prefs.activeTab)) {
      const first = getOrderedTabs()[0];
      if (first) prefs.activeTab = first.id;
    }
    savePrefs();
    renderNav();
    renderTopBar();
    showActivePane();
    if (isTabEnabled(prefs.activeTab)) {
      tabs.get(prefs.activeTab)?.onActivate?.();
    }
  }

  function renderNav() {
    if (!dom.nav) return;

    const allTabs = getOrderedTabs();
    const enabledTabs = allTabs.filter(t => isTabEnabled(t.id));

    // Если модули ещё не зарегистрировались — не пугаем пользователя
    if (!allTabs.length) {
      dom.nav.innerHTML = `<div class="fw-h-muted" style="padding:6px 8px">Загрузка модулей…</div>`;
      return;
    }

    // Если все вкладки отключены — рисуем реальную кнопку и открываем настройки
    if (!enabledTabs.length) {
      dom.nav.innerHTML = `
        <button class="fw-h-pill-btn" id="fw-h-open-cfg" style="width:100%;justify-content:center;padding:6px;grid-column:1/-1">
          ⚙ Все активности отключены — нажмите, чтобы включить
        </button>`;
      const btn = dom.nav.querySelector('#fw-h-open-cfg');
      if (btn) {
        btn.onclick = () => {
          cfgOpen = true;
          renderTopBar();
          if (dom.toggles) dom.toggles.style.display = 'grid';
        };
      }
      return;
    }

    dom.nav.innerHTML = enabledTabs.map(t => {
      const st = tabStatus.get(t.id) || { sub: t.defaultSub || 'Готов', alert: false };
      const act = t.id === prefs.activeTab ? 'active' : '';
      const al = st.alert ? 'has-alert' : '';
      return `
        <button class="fw-h-tab ${act} ${al}" data-htab="${t.id}">
          <span class="fw-h-trow">${t.icon || ''}${t.label || t.id}</span>
          <span class="fw-h-tsub" data-hsub="${t.id}">${st.sub}</span>
          <span class="fw-h-dot"></span>
        </button>`;
    }).join('');

    dom.nav.querySelectorAll('[data-htab]').forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.htab);
      btn.ondblclick = e => {
        e.stopPropagation();
        switchTab(btn.dataset.htab);
        window.FlowWorkspace?.expandWidget?.('health');
      };
    });
  }

  function renderTopBar() {
    if (!dom.bar) return;

    dom.bar.innerHTML = `
      <button class="fw-h-pill-btn" id="fw-h-cfg-btn">⚙ Активности</button>
      <button class="fw-h-pill-btn ${prefs.deferDuringFocus ? 'on' : ''}" id="fw-h-defer">
        ${prefs.deferDuringFocus ? '⏸ Пауза в фокусе' : '⏰ Всегда вовремя'}
      </button>
      <button class="fw-h-pill-btn ${prefs.soundEnabled ? 'on' : ''}" id="fw-h-snd">${prefs.soundEnabled ? '🔊' : '🔇'}</button>
    `;

    dom.bar.querySelector('#fw-h-cfg-btn').onclick = () => {
      cfgOpen = !cfgOpen;
      renderTopBar();
    };

    dom.bar.querySelector('#fw-h-defer').onclick = () => {
      prefs.deferDuringFocus = !prefs.deferDuringFocus;
      savePrefs();
      renderTopBar();
      if (!prefs.deferDuringFocus) flushDeferredQueue();
    };

    dom.bar.querySelector('#fw-h-snd').onclick = () => {
      prefs.soundEnabled = !prefs.soundEnabled;
      savePrefs();
      renderTopBar();
    };

    if (dom.toggles) {
      if (!cfgOpen) {
        dom.toggles.style.display = 'none';
        dom.toggles.innerHTML = '';
      } else {
        dom.toggles.style.display = 'grid';
        dom.toggles.innerHTML = getOrderedTabs().map(t => {
          const on = isTabEnabled(t.id);
          return `<label class="fw-h-tog-item ${on ? '' : 'off'}">
            <span>${t.icon || ''} ${t.label || t.id}</span>
            <input type="checkbox" data-tog-tab="${t.id}" ${on ? 'checked' : ''}>
          </label>`;
        }).join('') + `
          <button class="fw-h-pill-btn" id="fw-h-enable-all" style="grid-column:1/-1;justify-content:center;padding:5px">
            Включить все
          </button>`;

        dom.toggles.querySelectorAll('[data-tog-tab]').forEach(chk => {
          chk.onchange = () => toggleTabEnabled(chk.dataset.togTab);
        });

        const enableAllBtn = dom.toggles.querySelector('#fw-h-enable-all');
        if (enableAllBtn) enableAllBtn.onclick = enableAllTabs;
      }
    }
  }

  function showActivePane() {
    const allTabs = getOrderedTabs();
    const anyEnabled = allTabs.some(t => isTabEnabled(t.id));

    if (dom.emptyMsg) {
      dom.emptyMsg.style.display = (allTabs.length > 0 && !anyEnabled) ? 'flex' : 'none';
    }

    tabs.forEach(t => {
      if (t.paneEl) {
        const isOpen = allTabs.length > 0 && anyEnabled && isTabEnabled(t.id) && t.id === prefs.activeTab;
        t.paneEl.classList.toggle('open', isOpen);
        t.paneEl.style.display = isOpen ? 'flex' : 'none';
      }
    });
  }

  function switchTab(id) {
    if (!tabs.has(id) || !isTabEnabled(id)) return;
    prefs.activeTab = id;
    savePrefs();
    setTabAlert(id, false);
    renderNav();
    showActivePane();
    tabs.get(id)?.onActivate?.();
  }

  function setTabSub(id, text) {
    const prev = tabStatus.get(id) || { sub: '', alert: false };
    prev.sub = text;
    tabStatus.set(id, prev);
    const el = dom.nav?.querySelector(`[data-hsub="${id}"]`);
    if (el) el.textContent = text;
  }

  function setTabAlert(id, isAlert) {
    const prev = tabStatus.get(id) || { sub: '', alert: false };
    prev.alert = Boolean(isAlert) && isTabEnabled(id);
    tabStatus.set(id, prev);
    const btn = dom.nav?.querySelector(`[data-htab="${id}"]`);
    if (btn) btn.classList.toggle('has-alert', prev.alert);
  }

  function mountTabPane(def) {
    if (!dom.body || def.mounted) return;
    def.mounted = true;
    const isOpen = isTabEnabled(def.id) && def.id === prefs.activeTab;
    const pane = document.createElement('div');
    pane.className = 'fw-h-pane' + (isOpen ? ' open' : '');
    pane.style.display = isOpen ? 'flex' : 'none';
    dom.body.appendChild(pane);
    def.paneEl = pane;
    try {
      def.mount(pane, window.FlowHealthCore);
    } catch (err) {
      console.error('[FlowHealthCore] Ошибка mount вкладки', def.id, err);
    }
  }

  function registerTab(def) {
    if (!def) return;
    const id = def.id || def.tabId || def.key;
    const mountFn = def.mount || def.render || def.init || def.onMount;

    if (!id || typeof mountFn !== 'function') {
      console.warn('[FlowHealthCore] registerTab отклонён — ожидаются { id, mount }:', def);
      return;
    }

    const tabDef = { ...def, id, mount: mountFn };
    tabs.set(id, tabDef);

    if (!tabStatus.has(id)) {
      tabStatus.set(id, { sub: tabDef.defaultSub || 'Готов', alert: false });
    }

    if (dom.body) {
      mountTabPane(tabDef);
      if (!isTabEnabled(prefs.activeTab) || !tabs.has(prefs.activeTab)) {
        const firstOn = getOrderedTabs().find(t => isTabEnabled(t.id));
        if (firstOn) prefs.activeTab = firstOn.id;
      }
      renderNav();
      renderTopBar();
      showActivePane();
      if (isTabEnabled(prefs.activeTab) && tabDef.id === prefs.activeTab) {
        tabDef.onActivate?.();
      }
    }
  }

  function mount(container) {
    injectStyles();
    dom.container = container;
    container.innerHTML = `
      <div class="fw-h-shell">
        <div class="fw-h-nav" data-role="nav"></div>
        <div class="fw-h-bar" data-role="bar"></div>
        <div class="fw-h-toggles" data-role="toggles" style="display:none"></div>
        <div class="fw-h-body" data-role="body"></div>
        <div class="fw-h-empty-all" data-role="empty" style="display:none">
          Все активности выключены.<br>Нажмите «⚙ Активности» выше, чтобы выбрать нужные.
        </div>
      </div>`;

    dom.nav = container.querySelector('[data-role="nav"]');
    dom.bar = container.querySelector('[data-role="bar"]');
    dom.toggles = container.querySelector('[data-role="toggles"]');
    dom.body = container.querySelector('[data-role="body"]');
    dom.emptyMsg = container.querySelector('[data-role="empty"]');

    tabs.forEach(mountTabPane);

    if (!isTabEnabled(prefs.activeTab) || !tabs.has(prefs.activeTab)) {
      const firstOn = getOrderedTabs().find(t => isTabEnabled(t.id));
      if (firstOn) prefs.activeTab = firstOn.id;
    }

    // Если вкладки есть, но все отключены — сразу открываем настройки
    if (tabs.size > 0 && !getOrderedTabs().some(t => isTabEnabled(t.id))) {
      cfgOpen = true;
    }

    renderNav();
    renderTopBar();
    showActivePane();

    if (isTabEnabled(prefs.activeTab)) {
      tabs.get(prefs.activeTab)?.onActivate?.();
    }

    if (!focusWatcherTimer) {
      focusWatcherTimer = setInterval(() => {
        if (!deferredQueue.size) { wasInFocus = isUserInDeepFocus(); return; }
        const inFocus = isUserInDeepFocus();
        if (wasInFocus && !inFocus) {
          flushDeferredQueue();
        }
        wasInFocus = inFocus;
      }, 2000);
    }
  }

  // Запрос разрешения на уведомления при первом клике
  let notifPermissionRequested = false;
  function requestNotificationPermissionOnce() {
    if (notifPermissionRequested) return;
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') {
      notifPermissionRequested = true;
      Notification.requestPermission().catch(() => {});
    }
  }
  document.addEventListener('click', requestNotificationPermissionOnce, { once: true });

  window.FlowWorkspace?.registerWidget({
    id: 'health',
    title: 'Офисное здоровье',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 130,
    mount
  });

  window.FlowHealthCore = {
    registerTab,
    addTab: registerTab,
    register: registerTab,
    switchTab,
    isTabEnabled,
    setTabSub,
    setTabAlert,
    notify,
    playSoftCue,
    isUserInDeepFocus,
    getPrefs: () => ({ ...prefs })
  };
})();
