/**
 * Вкладка «Контроль осанки и посадки» (health-posture.js)
 * Стили вынесены в style.css. Кнопка подтверждения осанки закреплена в нижнем футере.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_posture_v1';

  const CHECKLIST = [
    { id: 'shoulders', title: 'Плечи опущены и расслаблены', sub: 'Не тяните плечи к ушам при работе с клавиатурой' },
    { id: 'neck',      title: 'Макушка тянется вверх',        sub: 'Подбородок параллелен полу, шея без наклона вперёд' },
    { id: 'back',      title: 'Поясница опирается на спинку', sub: 'Угол в коленях и локтях около 90°' },
    { id: 'feet',      title: 'Стопы полностью на полу',      sub: 'Не скрещивайте ноги под стулом' }
  ];

  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const today = getTodayTag();
    const fallback = {
      date: today,
      intervalMin: 30,
      checksCount: 0,
      lastCheckAt: Date.now(),
      lastRemindAt: 0,
      checkedIds: []
    };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return fallback;
      const intervalMin = [20, 30, 45, 60].includes(Number(raw.intervalMin)) ? Number(raw.intervalMin) : 30;
      if (raw.date !== today) return { ...fallback, intervalMin };
      return {
        date: today,
        intervalMin,
        checksCount: Math.max(0, Number(raw.checksCount) || 0),
        lastCheckAt: Number(raw.lastCheckAt) || Date.now(),
        lastRemindAt: Number(raw.lastRemindAt) || 0,
        checkedIds: Array.isArray(raw.checkedIds) ? raw.checkedIds : []
      };
    } catch (e) {
      return fallback;
    }
  }

  let state = loadState();
  let paneEl = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureFreshDay() {
    const today = getTodayTag();
    if (state.date !== today) {
      state.date = today;
      state.checksCount = 0;
      state.lastCheckAt = Date.now();
      state.lastRemindAt = 0;
      state.checkedIds = [];
      saveState();
    }
  }

  function updateTabBadge() {
    ensureFreshDay();
    const minAgo = Math.max(0, Math.floor((Date.now() - state.lastCheckAt) / 60000));
    window.FlowHealthCore?.setTabSub('posture', `${state.checksCount} проверок · ${minAgo}м`);
  }

  function confirmPosture() {
    ensureFreshDay();
    state.checksCount++;
    state.lastCheckAt = Date.now();
    state.checkedIds = CHECKLIST.map((c) => c.id);
    saveState();
    window.FlowHealthCore?.setTabAlert('posture', false);
    window.FlowHealthCore?.playSoftCue?.();
    updateTabBadge();
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function renderFooter(footEl) {
    if (!footEl) return;
    footEl.innerHTML = `
      <button type="button" class="fw-btn-warn hp-foot-btn" id="hp-confirm-btn">✅ Спина ровная · Сбросить таймер</button>
    `;
    footEl.querySelector('#hp-confirm-btn').onclick = confirmPosture;
  }

  function render() {
    if (!paneEl) return;
    ensureFreshDay();
    const minAgo = Math.max(0, Math.floor((Date.now() - state.lastCheckAt) / 60000));
    const remMin = Math.max(0, state.intervalMin - minAgo);

    paneEl.innerHTML = `
      <div class="hp-top">
        <div class="hp-timer-box">
          <div class="fw-h-muted">Прошло без проверки</div>
          <div class="hp-big">${minAgo} мин <span style="font-size:11px;font-weight:400;color:var(--muted)">(${remMin > 0 ? `напомню через ${remMin}м` : 'пора проверить!'})</span></div>
        </div>
        <div class="hp-seg">
          ${[20, 30, 45, 60].map((m) => `<button type="button" class="${state.intervalMin === m ? 'active' : ''}" data-hp-int="${m}">${m}м</button>`).join('')}
        </div>
      </div>

      <div class="hp-list">
        ${CHECKLIST.map((item) => {
          const done = state.checkedIds.includes(item.id);
          return `<div class="hp-item ${done ? 'done' : ''}" data-hp-chk="${item.id}">
            <div class="hp-chk">${done ? '✓' : ''}</div>
            <div class="hp-itxt">
              <div class="hp-ititle">${item.title}</div>
              <div class="hp-isub">${item.sub}</div>
            </div>
          </div>`;
        }).join('')}
      </div>
    `;

    paneEl.querySelectorAll('[data-hp-int]').forEach((b) => {
      b.onclick = () => {
        state.intervalMin = Number(b.dataset.hpInt) || 30;
        saveState();
        render();
      };
    });

    paneEl.querySelectorAll('[data-hp-chk]').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset.hpChk;
        const idx = state.checkedIds.indexOf(id);
        if (idx >= 0) state.checkedIds.splice(idx, 1);
        else state.checkedIds.push(id);
        saveState();
        if (state.checkedIds.length === CHECKLIST.length) {
          confirmPosture();
        } else {
          render();
        }
      };
    });
  }

  function checkPostureReminder() {
    if (window.FlowShiftWalk?.isWorkingNow && !window.FlowShiftWalk.isWorkingNow()) return;
    if (!window.FlowHealthCore?.isTabEnabled?.('posture')) return;
    ensureFreshDay();
    const now = Date.now();
    const minAgo = (now - state.lastCheckAt) / 60000;
    const remAgo = (now - state.lastRemindAt) / 60000;
    if (minAgo >= state.intervalMin && remAgo >= state.intervalMin) {
      state.lastRemindAt = now;
      state.checkedIds = [];
      saveState();
      window.FlowHealthCore?.notify({
        tabId: 'posture',
        title: '🪑 Проверьте осанку и положение спины',
        body: 'Расправьте плечи, выпрямите шею и обопритесь поясницей на спинку кресла.',
        accent: '#e5c05b',
        bg: '#2a1f10',
        tagLabel: 'КОНТРОЛЬ ОСАНКИ'
      });
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'posture',
    icon: '🪑',
    label: 'Осанка',
    defaultSub: '0 проверок',
    mount(pane) {
      paneEl = pane;
      updateTabBadge();
      render();
      setInterval(() => {
        checkPostureReminder();
        updateTabBadge();
        if (paneEl && paneEl.classList.contains('open')) render();
      }, 30000);
    },
    renderFooter,
    onActivate() {
      updateTabBadge();
      render();
    }
  });
})();
