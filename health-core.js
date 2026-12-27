/**
 * Ядро модуля «Офисное здоровье» (health-core.js)
 * Стили вынесены в style.css. Поддерживает 3-зонный каркас карточки (Header / Viewport / Footer).
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_core_v1';

  const DEFAULT_PREFS = {
    activeTab: 'water',
    deferDuringFocus: true,
    soundEnabled: true,
    notifEnabled: true,
    disabledTabs: []
  };

  let prefs = loadPrefs();
  const tabs = new Map();
  const tabStatus = new Map();
  const deferredQueue = new Map();
  let dom = {};
  let cfgOpen = false;
  let focusWatcherTimer = null;
  let wasInFocus = false;
  let currentMode = 'normal';

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS, disabledTabs: [] };
      return {
        activeTab: typeof raw.activeTab === 'string' ? raw.activeTab : 'water',
        deferDuringFocus: raw.deferDuringFocus !== false,
        soundEnabled: raw.soundEnabled !== false,
        notifEnabled: raw.notifEnabled !== false,
        disabledTabs: Array.isArray(raw.disabledTabs) ? raw.disabledTabs.filter((x) => typeof x === 'string') : []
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
    c.width = 360;
    c.height = 180;
    const x = c.getContext('2d');
    x.fillStyle = bgHex;
    x.fillRect(0, 0, 360, 180);
    x.fillStyle = accentHex;
    x.fillRect(0, 0, 8, 180);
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
          body,
          icon: image,
          image,
          tag: `flow-health-${tabId}`,
          renotify: true,
          requireInteraction: true
        });
        n.onclick = () => {
          window.focus();
          switchTab(tabId);
          n.close();
        };
      } catch (e) {}
    }
  }

  function notify(payload) {
    if (!payload || !payload.tabId || !isTabEnabled(payload.tabId)) return;
    if (prefs.deferDuringFocus && isUserInDeepFocus()) {
      deferredQueue.set(payload.tabId, payload);
      setTabAlert(payload.tabId, true);
      return;
    }
    deliverReminder(payload);
  }

  function flushDeferredQueue() {
    if (!deferredQueue.size) return;
    const items = [...deferredQueue.values()];
    deferredQueue.clear();
    items.forEach((item, idx) => {
      setTimeout(() => deliverReminder(item), idx * 600);
    });
  }

  function getOrderedTabs() {
    const order = ['water', 'eyes', 'posture', 'exercises'];
    return [
      ...order.map((id) => tabs.get(id)).filter(Boolean),
      ...[...tabs.values()].filter((t) => !order.includes(t.id))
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
        const nextEnabled = getOrderedTabs().find((t) => isTabEnabled(t.id));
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
    window.FlowWorkspace?.solveLayout?.();
  }

  function renderNav() {
    if (!dom.nav) return;
    const enabledTabs = getOrderedTabs().filter((t) => isTabEnabled(t.id));

    if (!enabledTabs.length) {
      dom.nav.innerHTML = `<button type="button" class="fw-h-tab active" id="fw-h-open-cfg">
        <span class="fw-h-trow"><span>⚙️</span><span>Все активности отключены — нажмите, чтобы включить</span></span>
      </button>`;
      dom.nav.querySelector('#fw-h-open-cfg').onclick = () => {
        cfgOpen = true;
        renderTopBar();
      };
      return;
    }

    dom.nav.innerHTML = enabledTabs.map((t) => {
      const st = tabStatus.get(t.id) || { sub: t.defaultSub || 'Готов', alert: false };
      const act = t.id === prefs.activeTab ? 'active' : '';
      const al = st.alert ? 'has-alert' : '';
      return `<button type="button" class="fw-h-tab ${act} ${al}" data-htab="${t.id}" title="Клик — открыть вкладку · Двойной клик — раскрыть карточку">
        <span class="fw-h-dot"></span>
        <span class="fw-h-trow"><span>${t.icon}</span><span>${t.label}</span></span>
        <span class="fw-h-tsub" data-hsub="${t.id}">${st.sub}</span>
      </button>`;
    }).join('');

    dom.nav.querySelectorAll('[data-htab]').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.htab);
      btn.ondblclick = (e) => {
        e.stopPropagation();
        switchTab(btn.dataset.htab);
        window.FlowWorkspace?.expandWidget?.('health');
      };
    });
  }

  function renderTopBar() {
    if (!dom.bar) return;
    dom.bar.innerHTML = `
      <button type="button" class="fw-h-pill-btn ${cfgOpen ? 'on' : ''}" id="fw-h-cfg-btn" title="Включить или отключить отдельные активности">
        ⚙ Активности
      </button>
      <div style="display:flex;gap:5px;align-items:center">
        <button type="button" class="fw-h-pill-btn ${prefs.deferDuringFocus ? 'on' : ''}" id="fw-h-defer" title="Откладывать напоминания, пока идёт сессия Потока или Помидоро">
          ${prefs.deferDuringFocus ? '🛡 Пауза в фокусе' : '⏰ Всегда вовремя'}
        </button>
        <button type="button" class="fw-h-pill-btn ${prefs.soundEnabled ? 'on' : ''}" id="fw-h-snd" title="Звуковые сигналы здоровья">
          ${prefs.soundEnabled ? '🔔' : '🔕'}
        </button>
      </div>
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
        dom.toggles.innerHTML = getOrderedTabs().map((t) => {
          const on = isTabEnabled(t.id);
          return `<label class="fw-h-tog-item ${on ? '' : 'off'}">
            <span>${t.icon} ${t.label}</span>
            <input type="checkbox" data-tog-tab="${t.id}" ${on ? 'checked' : ''}>
          </label>`;
        }).join('');
        dom.toggles.querySelectorAll('[data-tog-tab]').forEach((chk) => {
          chk.onchange = () => toggleTabEnabled(chk.dataset.togTab);
        });
      }
    }
  }

  function syncFooterForActiveTab() {
    if (!dom.foot) return;
    const anyEnabled = getOrderedTabs().some((t) => isTabEnabled(t.id));
    if (!anyEnabled || currentMode === 'mini') {
      dom.foot.innerHTML = '';
      return;
    }
    const activeDef = tabs.get(prefs.activeTab);
    if (activeDef && typeof activeDef.renderFooter === 'function') {
      activeDef.renderFooter(dom.foot, currentMode);
    } else {
      dom.foot.innerHTML = '';
    }
  }

  function showActivePane() {
    const anyEnabled = getOrderedTabs().some((t) => isTabEnabled(t.id));
    if (dom.emptyMsg) {
      dom.emptyMsg.style.display = anyEnabled ? 'none' : 'flex';
    }
    tabs.forEach((t) => {
      if (t.paneEl) {
        const isOpen = anyEnabled && isTabEnabled(t.id) && t.id === prefs.activeTab;
        t.paneEl.classList.toggle('open', isOpen);
      }
    });
    syncFooterForActiveTab();
  }

  function switchTab(id) {
    if (!tabs.has(id) || !isTabEnabled(id)) return;
    prefs.activeTab = id;
    savePrefs();
    setTabAlert(id, false);
    renderNav();
    showActivePane();
    tabs.get(id)?.onActivate?.();
    tabs.get(id)?.onModeChange?.(currentMode);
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
    dom.body.appendChild(pane);
    def.paneEl = pane;
    def.mount(pane, dom.foot);
  }

  function registerTab(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    tabs.set(def.id, def);
    if (!tabStatus.has(def.id)) {
      tabStatus.set(def.id, { sub: def.defaultSub || 'Готов', alert: false });
    }
    if (dom.body) {
      mountTabPane(def);
      if (!isTabEnabled(prefs.activeTab)) {
        const firstOn = getOrderedTabs().find((t) => isTabEnabled(t.id));
        if (firstOn) prefs.activeTab = firstOn.id;
      }
      renderNav();
      renderTopBar();
      showActivePane();
      if (isTabEnabled(prefs.activeTab) && def.id === prefs.activeTab) {
        def.onActivate?.();
        def.onModeChange?.(currentMode);
      }
    }
  }

  function mount(container, card, foot) {
    dom.container = container;
    dom.foot = foot || null;
    currentMode = window.FlowWorkspace?.getWidgetMode?.('health') || 'normal';

    container.innerHTML = `
      <div class="fw-h-shell">
        <div class="fw-h-nav" data-role="nav"></div>
        <div class="fw-h-bar" data-role="bar"></div>
        <div class="fw-h-toggles" data-role="toggles" style="display:none"></div>
        <div class="fw-h-body" data-role="body">
          <div class="fw-h-empty-all" data-role="empty" style="display:none">Все активности выключены.<br>Нажмите «⚙ Активности» выше, чтобы выбрать нужные.</div>
        </div>
      </div>
    `;

    dom.nav = container.querySelector('[data-role="nav"]');
    dom.bar = container.querySelector('[data-role="bar"]');
    dom.toggles = container.querySelector('[data-role="toggles"]');
    dom.body = container.querySelector('[data-role="body"]');
    dom.emptyMsg = container.querySelector('[data-role="empty"]');

    tabs.forEach(mountTabPane);
    if (!isTabEnabled(prefs.activeTab) || !tabs.has(prefs.activeTab)) {
      const firstOn = getOrderedTabs().find((t) => isTabEnabled(t.id));
      if (firstOn) prefs.activeTab = firstOn.id;
    }
    renderNav();
    renderTopBar();
    showActivePane();
    if (isTabEnabled(prefs.activeTab)) {
      tabs.get(prefs.activeTab)?.onActivate?.();
      tabs.get(prefs.activeTab)?.onModeChange?.(currentMode);
    }

    if (!focusWatcherTimer) {
      focusWatcherTimer = setInterval(() => {
        if (!deferredQueue.size) {
          wasInFocus = isUserInDeepFocus();
          return;
        }
        const inFocus = isUserInDeepFocus();
        if (wasInFocus && !inFocus) {
          flushDeferredQueue();
        }
        wasInFocus = inFocus;
      }, 2000);
    }
  }

  window.FlowWorkspace?.registerWidget({
    id: 'health',
    title: 'Офисное здоровье',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 124,
    mount,
    onResize(mode) {
      currentMode = mode;
      syncFooterForActiveTab();
      const activeDef = tabs.get(prefs.activeTab);
      if (activeDef && isTabEnabled(activeDef.id)) {
        activeDef.onModeChange?.(mode);
      }
    }
  });

  window.FlowHealthCore = {
    registerTab,
    switchTab,
    isTabEnabled,
    setTabSub,
    setTabAlert,
    notify,
    playSoftCue,
    isUserInDeepFocus,
    getMode: () => currentMode,
    refreshFooter: syncFooterForActiveTab,
    getPrefs: () => ({ ...prefs })
  };
})();
