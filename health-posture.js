(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_posture_v1';

  const POSTURE_CUES = [
    'Вы сидите уже долгое время — расправьте плечи и макушкой потянитесь вверх.',
    'Проверьте шею: задвиньте подбородок чуть назад, чтобы уши были над плечами.',
    'Опустите плечи вниз от ушей, мягко сведите лопатки и сделайте 2 глубоких вдоха.',
    'Поставьте обе стопы ровно на пол, уберите руку от подбородка и расслабьте челюсть.'
  ];

  const CHECKLIST = [
    { id: 'neck', text: 'Макушкой вверх, подбородок чуть на себя' },
    { id: 'shoulders', text: 'Опустить плечи от ушей и свести лопатки' },
    { id: 'breath', text: '2 глубоких выдоха и расслабить челюсть' }
  ];

  let state = loadState();
  let paneEl = null;
  let checkedIds = new Set();
  let cueIndex = 0;
  let holdTimer = null;
  let holdLeftSec = 0;
  let remindTimer = null;

  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      const today = getTodayKey();
      return {
        dateKey: today,
        checksToday: raw?.dateKey === today ? Math.max(0, Number(raw.checksToday) || 0) : 0,
        remindMin: [0, 20, 30, 45, 60].includes(Number(raw?.remindMin)) ? Number(raw.remindMin) : 30,
        nextRemindAt: Number(raw?.nextRemindAt) || 0
      };
    } catch (e) {
      return { dateKey: getTodayKey(), checksToday: 0, remindMin: 30, nextRemindAt: 0 };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureToday() {
    const today = getTodayKey();
    if (state.dateKey !== today) {
      state.dateKey = today;
      state.checksToday = 0;
      saveState();
    }
  }

  function scheduleNextReminder(fromNow = true) {
    if (state.remindMin <= 0) {
      state.nextRemindAt = 0;
      saveState();
      return;
    }
    if (fromNow || !state.nextRemindAt || state.nextRemindAt <= Date.now()) {
      state.nextRemindAt = Date.now() + state.remindMin * 60 * 1000;
      saveState();
    }
  }

  function isInsideShiftHours() {
    const sw = window.FlowShiftWalk?.getState?.();
    if (!sw || !sw.start || !sw.end) return true;
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = sw.start.split(':').map(Number);
    const [eh, em] = sw.end.split(':').map(Number);
    const startMin = (sh || 0) * 60 + (sm || 0);
    let endMin = (eh || 0) * 60 + (em || 0);
    if (endMin <= startMin) endMin += 1440;
    const adjCur = curMin < startMin - 180 && endMin > 1440 ? curMin + 1440 : curMin;
    return adjCur >= startMin && adjCur <= endMin;
  }

  function injectStyles() {
    if (document.getElementById('fw-health-posture-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-posture-styles';
    st.textContent = [
      '.hp-visual{display:flex;align-items:center;gap:10px;background:rgba(10,14,22,.48);border:1px solid rgba(229,192,91,.3);border-radius:15px;padding:8px 10px}',
      '.hp-svg-box{width:118px;height:94px;flex-shrink:0;border-radius:11px;background:rgba(15,23,42,.65);border:1px solid rgba(255,255,255,.07);display:flex;align-items:center;justify-content:center;overflow:hidden}',
      '.hp-cue-box{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px;text-align:left}',
      '.hp-badge{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:600;padding:2px 7px;border-radius:6px;background:rgba(229,192,91,.18);color:#f3d27a;align-self:flex-start}',
      '.hp-cue-txt{font-size:11.5px;line-height:1.38;color:var(--text)}',
      '.hp-list{display:flex;flex-direction:column;gap:5px}',
      '.hp-chk{display:flex;align-items:center;gap:8px;padding:6px 9px;border-radius:10px;background:rgba(255,255,255,.035);border:1px solid var(--brd);font-size:11.5px;color:var(--text);cursor:pointer;text-align:left;transition:all .18s}',
      '.hp-chk:hover{background:rgba(255,255,255,.07)}',
      '.hp-chk.done{background:rgba(104,184,142,.15);border-color:rgba(104,184,142,.48);color:#eaf8f0}',
      '.hp-box{width:16px;height:16px;border-radius:5px;border:1.5px solid var(--muted);display:flex;align-items:center;justify-content:center;font-size:10px;flex-shrink:0}',
      '.hp-chk.done .hp-box{background:var(--rest);border-color:var(--rest);color:#081018;font-weight:700}',
      '.hp-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--muted)}',
      '.hp-seg{display:flex;gap:3px}',
      '.hp-seg button{padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10px}',
      '.hp-seg button.active{background:rgba(229,192,91,.22);border-color:rgba(229,192,91,.55);color:var(--text);font-weight:600}',
      '@keyframes hpAxisPulse{0%,100%{opacity:.45}50%{opacity:1}}',
      '.hp-axis-line{animation:hpAxisPulse 2.4s infinite ease-in-out}'
    ].join('');
    document.head.appendChild(st);
  }
  const POSTURE_SVG = `
    <svg viewBox="0 0 120 96" width="116" height="92" xmlns="http://w3.org">
      <!-- Пол -->
      <line x1="8" y1="86" x2="112" y2="86" stroke="rgba(255,255,255,.16)" stroke-width="1.5" stroke-linecap="round"/>

      <!-- ЛЕВАЯ ФИГУРА: Сутулая поза (До) -->
      <g opacity="0.62">
        <!-- Кресло -->
        <path d="M16 44 L16 68 L34 68 M24 68 L24 85 M18 85 L30 85" stroke="#64748b" stroke-width="2" fill="none" stroke-linecap="round"/>
        <!-- Ноги -->
        <path d="M22 66 L36 66 L38 84" stroke="#e09f5a" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Сутулая спина -->
        <path d="M22 66 Q17 50 28 38" stroke="#e09f5a" stroke-width="4" fill="none" stroke-linecap="round"/>
        <!-- Голова вперёд -->
        <circle cx="34" cy="31" r="5.5" fill="#e09f5a"/>
        <!-- Рука вперёд -->
        <path d="M26 42 L35 52 L43 52" stroke="#f5cbb4" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="27" y="15" fill="#e09f5a" font-size="8.5" font-weight="600" text-anchor="middle">Сутуло</text>
      </g>

      <!-- Стрелка перехода -->
      <path d="M51 50 L61 50 M58 47 L61 50 L58 53" stroke="rgba(255,255,255,.45)" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>

      <!-- ПРАВАЯ ФИГУРА: Ровная осанка (После) -->
      <g>
        <!-- Вертикальная ось вытяжения -->
        <line class="hp-axis-line" x1="82" y1="16" x2="82" y2="85" stroke="#68b88e" stroke-width="1.2" stroke-dasharray="2.5 2.5"/>
        <!-- Кресло -->
        <path d="M74 42 L74 68 L94 68 M83 68 L83 85 M77 85 L89 85" stroke="#94a3b8" stroke-width="2" fill="none" stroke-linecap="round"/>
        <!-- Ноги под 90° -->
        <path d="M82 66 L96 66 L96 84" stroke="#5b9bd5" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Прямой корпус -->
        <path d="M82 66 L82 37" stroke="#68b88e" stroke-width="4.4" fill="none" stroke-linecap="round"/>
        <!-- Голова на оси -->
        <circle cx="82" cy="27" r="5.8" fill="#8ce0b3"/>
        <!-- Стрелка макушки вверх -->
        <path d="M82 19 L82 12 M79.5 14.5 L82 12 L84.5 14.5" stroke="#8ce0b3" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <!-- Рука расслаблена -->
        <path d="M82 40 L84 53 L95 53" stroke="#f5cbb4" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="84" y="10" fill="#8ce0b3" font-size="8.5" font-weight="700" text-anchor="middle">Ровно</text>
      </g>
    </svg>
  `;

  function syncNavSub() {
    ensureToday();
    if (holdLeftSec > 0) {
      window.FlowHealthCore?.setTabSub('posture', `Тянем: ${holdLeftSec}с`);
    } else {
      window.FlowHealthCore?.setTabSub('posture', `${state.checksToday} раз`);
    }
  }

  function checkPostureReminder() {
    ensureToday();
    if (holdLeftSec <= 0) syncNavSub();
    if (state.remindMin <= 0 || !state.nextRemindAt) return;
    if (Date.now() < state.nextRemindAt) return;

    scheduleNextReminder(true);
    if (!isInsideShiftHours()) return;

    cueIndex = (cueIndex + 1) % POSTURE_CUES.length;
    checkedIds.clear();
    render();

    window.FlowHealthCore?.notify({
      tabId: 'posture',
      title: '🪑 Проверьте осанку и плечи',
      body: POSTURE_CUES[cueIndex],
      accent: '#e5c05b',
      bg: '#2a1f10',
      tagLabel: 'КОНТРОЛЬ ОСАНКИ'
    });
  }

  function completePostureCheck() {
    ensureToday();
    clearInterval(holdTimer);
    holdTimer = null;
    holdLeftSec = 0;
    state.checksToday += 1;
    scheduleNextReminder(true);
    saveState();
    checkedIds.clear();
    cueIndex = (cueIndex + 1) % POSTURE_CUES.length;
    window.FlowHealthCore?.setTabAlert('posture', false);
    window.FlowHealthCore?.playSoftCue();
    render();
  }

  function start15SecStretch() {
    if (holdTimer) {
      clearInterval(holdTimer);
      holdTimer = null;
      holdLeftSec = 0;
      render();
      return;
    }
    holdLeftSec = 15;
    render();
    holdTimer = setInterval(() => {
      holdLeftSec -= 1;
      if (holdLeftSec <= 0) {
        completePostureCheck();
      } else {
        render();
      }
    }, 1000);
  }

  function render() {
    syncNavSub();
    if (!paneEl) return;

    const remMinLeft = state.remindMin > 0 && state.nextRemindAt > Date.now()
      ? Math.max(1, Math.ceil((state.nextRemindAt - Date.now()) / 60000))
      : 0;

    const checklistHtml = CHECKLIST.map(item => {
      const done = checkedIds.has(item.id);
      return `<button type="button" class="hp-chk ${done ? 'done' : ''}" data-pchk="${item.id}">
        <span class="hp-box">${done ? '✓' : ''}</span>
        <span>${item.text}</span>
      </button>`;
    }).join('');

    paneEl.innerHTML = `
      <div class="hp-visual">
        <div class="hp-svg-box">${POSTURE_SVG}</div>
        <div class="hp-cue-box">
          <span class="hp-badge">🪑 Выпрямлений сегодня: ${state.checksToday}</span>
          <div class="hp-cue-txt">${POSTURE_CUES[cueIndex]}</div>
        </div>
      </div>

      <div class="hp-list">${checklistHtml}</div>

      <div class="fw-h-row">
        <button type="button" class="fw-h-btn amber" id="hp-done-btn" style="flex:1">
          ✓ Спина ровная (+1)
        </button>
        <button type="button" class="fw-h-btn ${holdLeftSec > 0 ? 'mint' : 'sec'}" id="hp-stretch-btn">
          ${holdLeftSec > 0 ? `⏳ ${holdLeftSec} сек...` : '🧘 Вытянуться 15с'}
        </button>
      </div>

      <div class="hp-foot">
        <span>Сигнал${remMinLeft ? ` (${remMinLeft}м)` : ''}:</span>
        <div class="hp-seg">
          ${[0, 20, 30, 45, 60].map(min =>
            `<button type="button" data-prem="${min}" class="${state.remindMin === min ? 'active' : ''}">${min === 0 ? 'Выкл' : min + 'м'}</button>`
          ).join('')}
        </div>
      </div>
    `;

    paneEl.querySelectorAll('[data-pchk]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.pchk;
        checkedIds.has(id) ? checkedIds.delete(id) : checkedIds.add(id);
        if (checkedIds.size === CHECKLIST.length) {
          completePostureCheck();
        } else {
          render();
        }
      };
    });

    paneEl.querySelector('#hp-done-btn').onclick = completePostureCheck;
    paneEl.querySelector('#hp-stretch-btn').onclick = start15SecStretch;

    paneEl.querySelectorAll('[data-prem]').forEach(btn => {
      btn.onclick = () => {
        state.remindMin = Number(btn.dataset.prem);
        scheduleNextReminder(true);
        saveState();
        render();
      };
    });
  }

  function mount(container) {
    injectStyles();
    paneEl = container;
    scheduleNextReminder(false);
    render();
    if (!remindTimer) {
      remindTimer = setInterval(checkPostureReminder, 20000);
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'posture',
    icon: '🪑',
    label: 'Осанка',
    defaultSub: '0 раз',
    mount,
    onActivate: render
  });

  window.FlowHealthPosture = {
    completeCheck: completePostureCheck,
    getState: () => structuredClone(state)
  };
})();
