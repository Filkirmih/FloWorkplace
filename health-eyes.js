(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v1';

  const MODES = {
    '20-20-20': {
      id: '20-20-20',
      label: '20-20-20',
      title: 'Правило 20-20-20 + Моргание',
      durSec: 20,
      desc: 'Переведите взгляд на предмет в 6 метрах от экрана и спокойно моргайте в такт пульсации.'
    },
    'figure8': {
      id: 'figure8',
      title: 'Плавная восьмёрка и круг',
      label: 'Восьмёрка ∞',
      durSec: 40,
      desc: 'Не поворачивая головы, плавно следите взглядом за светящейся сферой по траектории.'
    },
    'focus-palm': {
      id: 'focus-palm',
      label: 'Фокус + Пальминг',
      title: 'Близко — Далеко + Пальминг',
      durSec: 50,
      desc: 'Чередуйте взгляд на точку и вдаль за монитор, а в конце закройте глаза ладонями.'
    }
  };

  let state = loadState();
  let paneEl = null;
  let canvasEl = null;
  let ctx = null;
  let running = false;
  let elapsedSec = 0;
  let lastFrameMs = 0;
  let rafId = null;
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
        dateKey: raw?.dateKey === today ? today : today,
        doneToday: raw?.dateKey === today ? Math.max(0, Number(raw.doneToday) || 0) : 0,
        mode: raw?.mode && MODES[raw.mode] ? raw.mode : '20-20-20',
        remindMin: [0, 20, 30, 45, 60].includes(Number(raw?.remindMin)) ? Number(raw.remindMin) : 20,
        nextRemindAt: Number(raw?.nextRemindAt) || 0
      };
    } catch (e) {
      return { dateKey: getTodayKey(), doneToday: 0, mode: '20-20-20', remindMin: 20, nextRemindAt: 0 };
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
      state.doneToday = 0;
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
    if (document.getElementById('fw-health-eyes-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-eyes-styles';
    st.textContent = [
      '.he-modes{display:grid;grid-template-columns:repeat(3,1fr);gap:5px}',
      '.he-mbtn{height:30px;padding:0 4px;border-radius:9px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10.5px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.he-mbtn.active{background:rgba(104,184,142,.22);border-color:rgba(104,184,142,.6);color:var(--text);font-weight:600}',
      '.he-stage{position:relative;width:100%;height:132px;border-radius:15px;background:radial-gradient(circle at 50% 50%,rgba(16,38,29,.85) 0%,rgba(9,13,22,.92) 100%);border:1px solid rgba(104,184,142,.32);overflow:hidden;display:flex;align-items:center;justify-content:center}',
      '.he-stage canvas{width:100%;height:100%;display:block}',
      '.he-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;text-align:center;pointer-events:none}',
      '.he-cue{font-size:13px;font-weight:600;color:#eaf8f0;text-shadow:0 2px 10px rgba(0,0,0,.8)}',
      '.he-timer{font-size:11.5px;font-weight:600;color:#8ce0b3;font-variant-numeric:tabular-nums;background:rgba(0,0,0,.45);padding:2px 9px;border-radius:8px;border:1px solid rgba(104,184,142,.35)}',
      '.he-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--muted)}',
      '.he-seg{display:flex;gap:3px}',
      '.he-seg button{padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10px}',
      '.he-seg button.active{background:rgba(104,184,142,.22);border-color:rgba(104,184,142,.55);color:var(--text);font-weight:600}'
    ].join('');
    document.head.appendChild(st);
  }
  function syncNavSub() {
    ensureToday();
    if (running) {
      const m = MODES[state.mode];
      const left = Math.max(0, Math.ceil(m.durSec - elapsedSec));
      window.FlowHealthCore?.setTabSub('eyes', `${left} сек`);
    } else {
      window.FlowHealthCore?.setTabSub('eyes', `${state.doneToday} раз`);
    }
  }

  function checkEyesReminder() {
    ensureToday();
    if (!running) syncNavSub();
    if (running || state.remindMin <= 0 || !state.nextRemindAt) return;
    if (Date.now() < state.nextRemindAt) return;

    scheduleNextReminder(true);
    if (!isInsideShiftHours()) return;

    window.FlowHealthCore?.notify({
      tabId: 'eyes',
      title: '👁 Пауза для глаз (20 секунд)',
      body: 'Отведите взгляд от монитора вдаль или запустите визуальный тренажёр.',
      accent: '#68b88e',
      bg: '#10291e',
      tagLabel: 'ГИМНАСТИКА ДЛЯ ГЛАЗ'
    });
  }

  function startSession() {
    running = true;
    elapsedSec = 0;
    lastFrameMs = performance.now();
    window.FlowHealthCore?.setTabAlert('eyes', false);
    render();
    if (!rafId) rafId = requestAnimationFrame(animLoop);
  }

  function stopSession(completed = false) {
    running = false;
    elapsedSec = 0;
    if (completed) {
      ensureToday();
      state.doneToday += 1;
      scheduleNextReminder(true);
      saveState();
      window.FlowHealthCore?.playSoftCue();
    }
    render();
  }

  function drawStage(nowMs) {
    if (!canvasEl || !ctx) return;
    const rect = canvasEl.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width || 280));
    const h = Math.max(110, Math.floor(rect.height || 132));
    if (canvasEl.width !== w || canvasEl.height !== h) {
      canvasEl.width = w;
      canvasEl.height = h;
    }

    ctx.clearRect(0, 0, w, h);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const m = MODES[state.mode];
    const t = running ? elapsedSec : (nowMs * 0.001);

    // Мягкая координатная сетка фона
    ctx.strokeStyle = 'rgba(104, 184, 142, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(16, cy); ctx.lineTo(w - 16, cy);
    ctx.moveTo(cx, 12); ctx.lineTo(cx, h - 12);
    ctx.stroke();

    const drawOrb = (x, y, r, color1, color2) => {
      const g = ctx.createRadialGradient(x, y, 2, x, y, r * 2.4);
      g.addColorStop(0, color1);
      g.addColorStop(0.45, color2);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#eaf8f0';
      ctx.beginPath();
      ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    };

    if (m.id === '20-20-20') {
      // Пульсирующий контур глаза для спокойного ритма моргания (раз в 3.5 сек)
      const phase = (t % 3.5) / 3.5;
      const blink = phase > 0.78 ? Math.sin(((phase - 0.78) / 0.22) * Math.PI) : 0;
      const eyeW = Math.min(82, w * 0.28);
      const eyeH = Math.max(2, (1 - blink * 0.92) * 28);

      ctx.strokeStyle = 'rgba(104, 184, 142, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - eyeW, cy);
      ctx.quadraticCurveTo(cx, cy - eyeH * 1.6, cx + eyeW, cy);
      ctx.quadraticCurveTo(cx, cy + eyeH * 1.6, cx - eyeW, cy);
      ctx.stroke();

      drawOrb(cx, cy, 10 * (1 - blink * 0.5), 'rgba(104, 184, 142, 0.95)', 'rgba(56, 189, 248, 0.35)');
    } else if (m.id === 'figure8') {
      // Траектория восьмёрки (лемниската) + плавный круг во второй половине
      const rx = w * 0.36;
      const ry = h * 0.32;
      ctx.strokeStyle = 'rgba(104, 184, 142, 0.16)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * Math.PI * 2;
        const px = cx + Math.sin(a) * rx;
        const py = cy + Math.sin(a * 2) * ry * 0.65;
        i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
      }
      ctx.stroke();

      const ang = t * 1.45;
      const ox = cx + Math.sin(ang) * rx;
      const oy = cy + Math.sin(ang * 2) * ry * 0.65;
      drawOrb(ox, oy, 11, 'rgba(56, 189, 248, 0.95)', 'rgba(104, 184, 142, 0.4)');
    } else {
      // Режим Фокус (0..35 сек) + Пальминг (35..50 сек)
      if (running && elapsedSec >= 35) {
        ctx.fillStyle = 'rgba(6, 10, 16, 0.72)';
        ctx.fillRect(0, 0, w, h);
        drawOrb(cx, cy, 16 + Math.sin(t * 2) * 3, 'rgba(167, 139, 250, 0.5)', 'rgba(91, 155, 213, 0.18)');
      } else {
        const wave = (Math.sin(t * 1.1) + 1) * 0.5; // 0 = далеко, 1 = близко
        const rad = 6 + wave * 18;
        drawOrb(cx, cy, rad, 'rgba(104, 184, 142, 0.9)', 'rgba(56, 189, 248, 0.35)');
      }
    }
  }

  function updateOverlayText() {
    if (!paneEl) return;
    const cueEl = paneEl.querySelector('#he-cue');
    const tmrEl = paneEl.querySelector('#he-tmr');
    const m = MODES[state.mode];

    if (!running) {
      if (cueEl) cueEl.textContent = m.title;
      if (tmrEl) tmrEl.textContent = `${m.durSec} сек · Выполнено сегодня: ${state.doneToday}`;
      return;
    }

    const left = Math.max(0, Math.ceil(m.durSec - elapsedSec));
    if (tmrEl) tmrEl.textContent = `Осталось: ${left} сек`;

    if (cueEl) {
      if (m.id === '20-20-20') {
        const phase = (elapsedSec % 3.5) / 3.5;
        cueEl.textContent = phase > 0.78 ? 'Мягко моргните...' : 'Смотрите вдаль (6 метров) 🌿';
      } else if (m.id === 'figure8') {
        cueEl.textContent = 'Плавно ведите взглядом за сферой ∞';
      } else {
        if (elapsedSec >= 35) {
          cueEl.textContent = 'Пальминг: закройте глаза ладонями 🤲';
        } else {
          const isNear = Math.sin(elapsedSec * 1.1) > 0;
          cueEl.textContent = isNear ? 'Фокус БЛИЗКО (на точку)' : 'Фокус ВДАЛЬ (за монитор)';
        }
      }
    }
  }

  function animLoop(nowMs) {
    rafId = requestAnimationFrame(animLoop);
    if (!paneEl || paneEl.offsetParent === null) {
      lastFrameMs = nowMs;
      return;
    }
    const dt = Math.min(0.1, (nowMs - (lastFrameMs || nowMs)) / 1000);
    lastFrameMs = nowMs;

    if (running) {
      elapsedSec += dt;
      const m = MODES[state.mode];
      syncNavSub();
      updateOverlayText();
      if (elapsedSec >= m.durSec) {
        stopSession(true);
        return;
      }
    }
    drawStage(nowMs);
  }

  function render() {
    syncNavSub();
    if (!paneEl) return;
    const m = MODES[state.mode];

    const modesHtml = Object.values(MODES).map(item =>
      `<button type="button" class="he-mbtn ${item.id === state.mode ? 'active' : ''}" data-emode="${item.id}">${item.label}</button>`
    ).join('');

    paneEl.innerHTML = `
      <div class="he-modes">${modesHtml}</div>

      <div class="he-stage">
        <canvas id="he-canvas"></canvas>
        <div class="he-overlay">
          <div class="he-cue" id="he-cue"></div>
          <div class="he-timer" id="he-tmr"></div>
        </div>
      </div>

      <div class="fw-h-muted" style="text-align:left">${m.desc}</div>

      <div class="fw-h-row">
        <button type="button" class="fw-h-btn ${running ? 'sec' : 'mint'}" id="he-toggle-run" style="flex:1">
          ${running ? '⏹ Остановить' : `▶ Начать (${m.durSec} сек)`}
        </button>
      </div>

      <div class="he-foot">
        <span>Напоминать:</span>
        <div class="he-seg">
          ${[0, 20, 30, 45, 60].map(min =>
            `<button type="button" data-erem="${min}" class="${state.remindMin === min ? 'active' : ''}">${min === 0 ? 'Выкл' : min + 'м'}</button>`
          ).join('')}
        </div>
      </div>
    `;

    canvasEl = paneEl.querySelector('#he-canvas');
    ctx = canvasEl ? canvasEl.getContext('2d') : null;
    updateOverlayText();
    drawStage(performance.now());

    paneEl.querySelectorAll('[data-emode]').forEach(btn => {
      btn.onclick = () => {
        if (running) stopSession(false);
        state.mode = btn.dataset.emode;
        saveState();
        render();
      };
    });

    paneEl.querySelector('#he-toggle-run').onclick = () => {
      running ? stopSession(false) : startSession();
    };

    paneEl.querySelectorAll('[data-erem]').forEach(btn => {
      btn.onclick = () => {
        state.remindMin = Number(btn.dataset.erem);
        scheduleNextReminder(true);
        saveState();
        render();
      };
    });

    if (!rafId) {
      rafId = requestAnimationFrame(animLoop);
    }
  }

  function mount(container) {
    injectStyles();
    paneEl = container;
    scheduleNextReminder(false);
    render();
    if (!remindTimer) {
      remindTimer = setInterval(checkEyesReminder, 20000);
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'eyes',
    icon: '👁',
    label: 'Глаза',
    defaultSub: '0 раз',
    mount,
    onActivate: render
  });

  window.FlowHealthEyes = {
    start: startSession,
    getState: () => structuredClone(state)
  };
})();
