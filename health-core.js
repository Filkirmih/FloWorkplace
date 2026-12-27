(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_core_v1';

  const DEFAULT_PREFS = {
    activeTab: 'water',
    deferDuringFocus: true,
    soundEnabled: true,
    notifEnabled: true
  };

  let prefs = loadPrefs();
  const tabs = new Map();
  const tabStatus = new Map();
  const deferredQueue = new Map();
  let dom = {};
  let focusWatcherTimer = null;
  let wasInFocus = false;

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
      return {
        activeTab: typeof raw.activeTab === 'string' ? raw.activeTab : 'water',
        deferDuringFocus: raw.deferDuringFocus !== false,
        soundEnabled: raw.soundEnabled !== false,
        notifEnabled: raw.notifEnabled !== false
      };
    } catch (e) {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function injectStyles() {
    if (document.getElementById('fw-health-core-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-core-styles';
    st.textContent = [
      '.fw-h-shell{display:flex;flex-direction:column;height:100%;min-height:0;gap:8px}',
      '.fw-h-nav{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;flex-shrink:0}',
      '.fw-h-tab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:6px 4px;border-radius:11px;background:rgba(10,14,22,.5);border:1px solid var(--brd);color:var(--muted);transition:all .2s;position:relative;min-width:0}',
      '.fw-h-tab:hover{background:rgba(255,255,255,.07);color:var(--text)}',
      '.fw-h-tab.active{background:rgba(91,155,213,.22);border-color:rgba(91,155,213,.62);color:var(--text);box-shadow:0 4px 14px rgba(91,155,213,.16)}',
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
      '.fw-h-pill-btn{padding:2px 7px;border-radius:7px;font-size:10.5px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted);display:inline-flex;align-items:center;gap:4px}',
      '.fw-h-pill-btn.on{background:rgba(104,184,142,.18);border-color:rgba(104,184,142,.48);color:#aef0cc}',
      '.fw-h-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}',
      '.fw-h-pane{flex:1;min-height:0;display:flex;flex-direction:column;gap:8px;overflow-y:auto;padding-right:2px}',
      '.fw-h-card{background:rgba(10,14,22,.44);border:1px solid var(--brd);border-radius:14px;padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
      '.fw-h-row{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.fw-h-title{font-size:12.5px;font-weight:600;color:var(--text)}',
      '.fw-h-muted{font-size:11px;color:var(--muted);line-height:1.4}',
      '.fw-h-btn{height:30px;padding:0 11px;border-radius:10px;font-size:11.5px;font-weight:600;background:rgba(91,155,213,.24);border:1px solid rgba(91,155,213,.55);color:#eef5fc;display:inline-flex;align-items:center;justify-content:center;gap:5px}',
      '.fw-h-btn.mint{background:rgba(104,184,142,.24);border-color:rgba(104,184,142,.55);color:#eaf8f0}',
      '.fw-h-btn.amber{background:rgba(229,192,91,.24);border-color:rgba(229,192,91,.55);color:#fdf6df}',
      '.fw-h-btn.violet{background:rgba(167,139,250,.24);border-color:rgba(167,139,250,.55);color:#f3e8ff}',
      '.fw-h-btn.sec{background:rgba(255,255,255,.06);border-color:var(--brd);color:var(--text);font-weight:500}',
      '.fw-widget[data-widget-id="health"].is-condensed:not(.is-expanded-overlay) .fw-h-bar,',
      '.fw-widget[data-widget-id="health"].is-condensed:not(.is-expanded-overlay) .fw-h-body{display:none!important}',
      '.fw-widget[data-widget-id="health"].is-condensed:not(.is-expanded-overlay) .fw-h-shell{justify-content:center}',
      '.fw-widget[data-widget-id="health"].is-condensed:not(.is-expanded-overlay) .fw-h-nav{grid-template-columns:repeat(2,1fr)}'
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
    setTabAlert(tabId, true);
    playSoftCue();

    if (prefs.notifEnabled && 'Notification' in window && Notification.permission === 'granted') {
      const image = makeHealthBanner(accent, bg, tagLabel, title, body);
      if (window.FlowTimerCore?.showPersistentSystemNotif) {
        window.FlowTimerCore.showPersistentSystemNotif(title, {
          body,
          icon: image,
          image,
          tag: `flow-health-${tabId}`
        });
      } else {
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
  }

  function notify(payload) {
    if (!payload || !payload.tabId) return;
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

  function renderNav() {
    if (!dom.nav) return;
    const order = ['water', 'eyes', 'posture', 'exercises'];
    const orderedTabs = [
      ...order.map(id => tabs.get(id)).filter(Boolean),
      ...[...tabs.values()].filter(t => !order.includes(t.id))
    ];

    dom.nav.innerHTML = orderedTabs.map(t => {
      const st = tabStatus.get(t.id) || { sub: t.defaultSub || 'Готов', alert: false };
      const act = t.id === prefs.activeTab ? 'active' : '';
      const al = st.alert ? 'has-alert' : '';
      return `<button type="button" class="fw-h-tab ${act} ${al}" data-htab="${t.id}">
        <span class="fw-h-dot"></span>
        <span class="fw-h-trow"><span>${t.icon}</span><span>${t.label}</span></span>
        <span class="fw-h-tsub" data-hsub="${t.id}">${st.sub}</span>
      </button>`;
    }).join('');

    dom.nav.querySelectorAll('[data-htab]').forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.htab);
    });
  }

  function renderTopBar() {
    if (!dom.bar) return;
    dom.bar.innerHTML = `
      <span>Режим:</span>
      <div style="display:flex;gap:5px;align-items:center">
        <button type="button" class="fw-h-pill-btn ${prefs.deferDuringFocus ? 'on' : ''}" id="fw-h-defer" title="Откладывать напоминания, пока идёт сессия Потока или Помидоро">
          ${prefs.deferDuringFocus ? '🛡 Пауза в фокусе' : '⏰ Всегда вовремя'}
        </button>
        <button type="button" class="fw-h-pill-btn ${prefs.soundEnabled ? 'on' : ''}" id="fw-h-snd" title="Звуковые сигналы здоровья">
          ${prefs.soundEnabled ? '🔔' : '🔕'}
        </button>
      </div>
    `;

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
  }

  function showActivePane() {
    tabs.forEach(t => {
      if (t.paneEl) {
        t.paneEl.style.display = t.id === prefs.activeTab ? 'flex' : 'none';
      }
    });
  }

  function switchTab(id) {
    if (!tabs.has(id)) return;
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
    prev.alert = Boolean(isAlert);
    tabStatus.set(id, prev);
    const btn = dom.nav?.querySelector(`[data-htab="${id}"]`);
    if (btn) btn.classList.toggle('has-alert', prev.alert);
  }

  function mountTabPane(def) {
    if (!dom.body || def.mounted) return;
    def.mounted = true;
    const pane = document.createElement('div');
    pane.className = 'fw-h-pane';
    pane.style.display = def.id === prefs.activeTab ? 'flex' : 'none';
    dom.body.appendChild(pane);
    def.paneEl = pane;
    def.mount(pane);
  }

  function registerTab(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    tabs.set(def.id, def);
    if (!tabStatus.has(def.id)) {
      tabStatus.set(def.id, { sub: def.defaultSub || 'Готов', alert: false });
    }
    if (dom.body) {
      mountTabPane(def);
      renderNav();
      if (def.id === prefs.activeTab) def.onActivate?.();
    }
  }

  function mount(container) {
    injectStyles();
    dom.container = container;

    container.innerHTML = `
      <div class="fw-h-shell">
        <div class="fw-h-nav" data-role="nav"></div>
        <div class="fw-h-bar" data-role="bar"></div>
        <div class="fw-h-body" data-role="body"></div>
      </div>
    `;

    dom.nav = container.querySelector('[data-role="nav"]');
    dom.bar = container.querySelector('[data-role="bar"]');
    dom.body = container.querySelector('[data-role="body"]');

    renderTopBar();
    tabs.forEach(mountTabPane);
    if (!tabs.has(prefs.activeTab) && tabs.size) {
      prefs.activeTab = [...tabs.keys()][0];
    }
    renderNav();
    showActivePane();
    tabs.get(prefs.activeTab)?.onActivate?.();

    if (!focusWatcherTimer) {
      focusWatcherTimer = setInterval(() => {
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
    minHeight: 150,
    condenseHeight: 230,
    mount
  });

  window.FlowHealthCore = {
    registerTab,
    switchTab,
    setTabSub,
    setTabAlert,
    notify,
    playSoftCue,
    isUserInDeepFocus,
    getPrefs: () => ({ ...prefs })
  };
})();
