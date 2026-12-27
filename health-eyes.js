(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v1';

  const MODES = {
    '20-20-20': {
      id: '20-20-20',
      label: '20-20-20',
      title: 'Правило 20-20-20 + Моргание',
      durSec: 20,
      desc: 'Переведите взгляд на предмет в 6 метрах от экрана (в окно) и спокойно моргайте в такт пульсации.'
    },
    'figure8': {
      id: 'figure8',
      label: 'Восьмёрка ∞',
      title: 'Плавная восьмёрка по всему экрану',
      durSec: 40,
      desc: 'Не поворачивая головы, плавно следите взглядом за сферой по всей ширине экрана.'
    },
    'focus-palm': {
      id: 'focus-palm',
      label: 'Фокус + Пальминг',
      title: 'Глубокий фокус (Близко — Далеко) + Пальминг',
      durSec: 50,
      desc: 'Следите за уходящей вдаль точкой в 3D-перспективе, а в конце закройте глаза тёплыми ладонями.'
    }
  };

  let state = loadState();
  let paneEl = null;
  let miniCanvas = null;
  let miniCtx = null;
  let fsModal = null;
  let fsCanvas = null;
  let fsCtx = null;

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
        dateKey: today,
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
    if (typeof window.FlowShiftWalk?.isWorkingNow === 'function') {
      return window.FlowShiftWalk.isWorkingNow();
    }
    return true;
  }

  function injectStyles() {
    if (document.getElementById('fw-health-eyes-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-eyes-styles';
    st.textContent = [
      '.he-modes{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;flex-shrink:0}',
      '.he-mbtn{height:clamp(24px,6.8cqh,30px);padding:0 4px;border-radius:10px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10.5px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.he-mbtn.active{background:rgba(104,184,142,.22);border-color:rgba(104,184,142,.6);color:var(--text);font-weight:600}',
      '.he-stage{position:relative;width:100%;height:126px;flex-shrink:0;border-radius:15px;background:radial-gradient(circle at 50% 50%,rgba(16,38,29,.85) 0%,rgba(9,13,22,.92) 100%);border:1px solid rgba(104,184,142,.32);overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:border-color .2s}',
      '.he-stage:hover{border-color:rgba(104,184,142,.7)}',
      '.he-stage canvas{width:100%;height:100%;display:block}',
      '.he-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;text-align:center;pointer-events:none}',
      '.he-cue{font-size:12.5px;font-weight:600;color:#eaf8f0;text-shadow:0 2px 10px rgba(0,0,0,.85)}',
      '.he-timer{font-size:11px;font-weight:600;color:#8ce0b3;font-variant-numeric:tabular-nums;background:rgba(0,0,0,.5);padding:2px 9px;border-radius:8px;border:1px solid rgba(104,184,142,.38)}',
      '.he-desc{text-align:left;flex-shrink:0}',
      '.he-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--muted);flex-shrink:0}',
      '.he-seg{display:flex;gap:3px}',
      '.he-seg button{padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10px}',
      '.he-seg button.active{background:rgba(104,184,142,.22);border-color:rgba(104,184,142,.55);color:var(--text);font-weight:600}',
      '.he-fs-bg{position:fixed;inset:0;z-index:98500;background:radial-gradient(circle at 50% 50%,#0e1924 0%,#06090f 100%);display:flex;flex-direction:column;overflow:hidden;user-select:none;animation:heFsFade .25s ease}',
      '@keyframes heFsFade{from{opacity:0}to{opacity:1}}',
      '.he-fs-top{position:absolute;top:18px;left:22px;right:22px;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '.he-fs-pill{padding:6px 14px;border-radius:12px;background:rgba(15,23,42,.78);backdrop-filter:blur(10px);border:1px solid rgba(104,184,142,.42);font-size:13px;font-weight:600;color:#eaf8f0;display:flex;align-items:center;gap:10px;font-variant-numeric:tabular-nums}',
      '.he-fs-close{height:36px;padding:0 16px;border-radius:12px;background:rgba(255,255,255,.08);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.18);color:var(--text);font-size:13px;font-weight:600}',
      '.he-fs-close:hover{background:rgba(224,90,90,.28);border-color:rgba(224,90,90,.65);color:#fff}',
      '.he-fs-canvas{width:100%;height:100%;display:block}',
      '.he-fs-bottom{position:absolute;bottom:28px;left:50%;transform:translateX(-50%);z-index:10;width:min(640px,92vw);padding:12px 20px;border-radius:16px;background:rgba(13,18,28,.82);backdrop-filter:blur(12px);border:1px solid rgba(104,184,142,.38);text-align:center;pointer-events:none}',
      '.he-fs-cue{font-size:18px;font-weight:600;color:#f4f7fb;line-height:1.35}',
      '.he-fs-sub{font-size:12.5px;color:var(--muted);margin-top:4px}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .he-stage{height:64px}',
      '.fw-widget[data-widget-id="health"][data-size="mini"] .he-desc,.fw-widget[data-widget-id="health"][data-size="mini"] .he-foot{display:none}'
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
    if (window.FlowHealthCore?.isTabEnabled?.('eyes') === false) return;
    ensureToday();
    if (!running) syncNavSub();
    if (running || state.remindMin <= 0 || !state.nextRemindAt) return;
    if (Date.now() < state.nextRemindAt) return;

    scheduleNextReminder(true);
    if (!isInsideShiftHours()) return;

    window.FlowHealthCore?.notify({
      tabId: 'eyes',
      title: '👁 Пауза для глаз (20 секунд)',
      body: 'Отведите взгляд от монитора вдаль или запустите полноэкранный тренажёр.',
      accent: '#68b88e',
      bg: '#10291e',
      tagLabel: 'ГИМНАСТИКА ДЛЯ ГЛАЗ'
    });
  }

  function closeFullscreenOverlay() {
    if (fsModal) {
      fsModal.remove();
      fsModal = null;
      fsCanvas = null;
      fsCtx = null;
    }
  }

  function openFullscreenOverlay() {
    closeFullscreenOverlay();
    const m = MODES[state.mode];

    fsModal = document.createElement('div');
    fsModal.className = 'he-fs-bg';
    fsModal.innerHTML = `
      <div class="he-fs-top">
        <div class="he-fs-pill">
          <span>👁 ${m.title}</span>
          <span id="he-fs-tmr" style="color:#8ce0b3">${m.durSec} сек</span>
        </div>
        <button type="button" class="he-fs-close" id="he-fs-stop">✕ Завершить (Esc)</button>
      </div>
      <canvas class="he-fs-canvas" id="he-fs-cv"></canvas>
      <div class="he-fs-bottom">
        <div class="he-fs-cue" id="he-fs-cue"></div>
        <div class="he-fs-sub">${m.desc}</div>
      </div>
    `;

    fsModal.querySelector('#he-fs-stop').onclick = () => stopSession(false);
    document.body.appendChild(fsModal);

    fsCanvas = fsModal.querySelector('#he-fs-cv');
    fsCtx = fsCanvas ? fsCanvas.getContext('2d') : null;
  }

  function startSession() {
    running = true;
    elapsedSec = 0;
    lastFrameMs = performance.now();
    window.FlowHealthCore?.setTabAlert('eyes', false);
    openFullscreenOverlay();
    render();
    if (!rafId) rafId = requestAnimationFrame(animLoop);
  }

  function stopSession(completed = false) {
    running = false;
    elapsedSec = 0;
    closeFullscreenOverlay();
    if (completed) {
      ensureToday();
      state.doneToday += 1;
      scheduleNextReminder(true);
      saveState();
      window.FlowHealthCore?.playSoftCue();
    }
    render();
  }

  function drawSceneInto(targetCanvas, targetCtx, nowMs, isFullscreen) {
    if (!targetCanvas || !targetCtx) return;
    const rect = targetCanvas.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width || (isFullscreen ? window.innerWidth : 280)));
    const h = Math.max(60, Math.floor(rect.height || (isFullscreen ? window.innerHeight : 126)));
    if (targetCanvas.width !== w || targetCanvas.height !== h) {
      targetCanvas.width = w;
      targetCanvas.height = h;
    }

    targetCtx.clearRect(0, 0, w, h);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const m = MODES[state.mode];
    const t = running ? elapsedSec : (nowMs * 0.001);

    targetCtx.strokeStyle = isFullscreen ? 'rgba(104, 184, 142, 0.12)' : 'rgba(104, 184, 142, 0.08)';
    targetCtx.lineWidth = 1;
    targetCtx.beginPath();
    targetCtx.moveTo(24, cy); targetCtx.lineTo(w - 24, cy);
    targetCtx.moveTo(cx, 12); targetCtx.lineTo(cx, h - 12);
    targetCtx.stroke();

    const drawOrb = (x, y, r, color1, color2, coreAlpha = 1) => {
      const glowR = Math.max(6, r * 2.5);
      const g = targetCtx.createRadialGradient(x, y, Math.max(0.5, r * 0.15), x, y, glowR);
      g.addColorStop(0, color1);
      g.addColorStop(0.45, color2);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      targetCtx.fillStyle = g;
      targetCtx.beginPath();
      targetCtx.arc(x, y, glowR, 0, Math.PI * 2);
      targetCtx.fill();

      if (coreAlpha > 0) {
        targetCtx.fillStyle = `rgba(234, 248, 240, ${coreAlpha})`;
        targetCtx.beginPath();
        targetCtx.arc(x, y, Math.max(1.5, r * 0.52), 0, Math.PI * 2);
        targetCtx.fill();
      }
    };

    if (m.id === '20-20-20') {
      const phase = (t % 3.5) / 3.5;
      const blink = phase > 0.78 ? Math.sin(((phase - 0.78) / 0.22) * Math.PI) : 0;
      const eyeW = isFullscreen ? Math.min(240, w * 0.24) : Math.min(82, w * 0.28);
      const eyeH = Math.max(3, (1 - blink * 0.92) * (isFullscreen ? 78 : Math.min(28, h * 0.24)));

      targetCtx.strokeStyle = 'rgba(104, 184, 142, 0.65)';
      targetCtx.lineWidth = isFullscreen ? 3 : 2;
      targetCtx.beginPath();
      targetCtx.moveTo(cx - eyeW, cy);
      targetCtx.quadraticCurveTo(cx, cy - eyeH * 1.6, cx + eyeW, cy);
      targetCtx.quadraticCurveTo(cx, cy + eyeH * 1.6, cx - eyeW, cy);
      targetCtx.stroke();

      const orbR = (isFullscreen ? 26 : Math.min(10, h * 0.12)) * (1 - blink * 0.5);
      drawOrb(cx, cy, orbR, 'rgba(104, 184, 142, 0.95)', 'rgba(56, 189, 248, 0.35)');
    } else if (m.id === 'figure8') {
      const rx = isFullscreen ? w * 0.41 : w * 0.36;
      const ry = isFullscreen ? h * 0.34 : h * 0.32;

      targetCtx.strokeStyle = isFullscreen ? 'rgba(104, 184, 142, 0.22)' : 'rgba(104, 184, 142, 0.16)';
      targetCtx.lineWidth = isFullscreen ? 2.2 : 1.5;
      targetCtx.beginPath();
      for (let i = 0; i <= 80; i++) {
        const a = (i / 80) * Math.PI * 2;
        const px = cx + Math.sin(a) * rx;
        const py = cy + Math.sin(a * 2) * ry * 0.68;
        i === 0 ? targetCtx.moveTo(px, py) : targetCtx.lineTo(px, py);
      }
      targetCtx.stroke();

      const ang = t * (isFullscreen ? 1.15 : 1.45);
      const ox = cx + Math.sin(ang) * rx;
      const oy = cy + Math.sin(ang * 2) * ry * 0.68;
      drawOrb(ox, oy, isFullscreen ? 20 : 11, 'rgba(56, 189, 248, 0.98)', 'rgba(104, 184, 142, 0.45)');
    } else {
      if (running && elapsedSec >= 35) {
        targetCtx.fillStyle = 'rgba(4, 7, 13, 0.86)';
        targetCtx.fillRect(0, 0, w, h);
        const baseR = isFullscreen ? 36 : 16;
        drawOrb(cx, cy, baseR + Math.sin(t * 2) * 5, 'rgba(167, 139, 250, 0.45)', 'rgba(91, 155, 213, 0.16)', 0.5);
      } else {
        const wave = (Math.sin(t * 0.85) + 1) * 0.5;
        const depthCurve = Math.pow(wave, 1.85);

        if (isFullscreen) {
          const maxRing = Math.min(w, h) * 0.44;
          const rings = [1, 0.65, 0.40, 0.22, 0.11, 0.045];
          rings.forEach((scale, idx) => {
            targetCtx.strokeStyle = `rgba(91, 155, 213, ${0.08 + idx * 0.035})`;
            targetCtx.lineWidth = 1.2;
            targetCtx.beginPath();
            targetCtx.arc(cx, cy, maxRing * scale, 0, Math.PI * 2);
            targetCtx.stroke();
          });

          targetCtx.strokeStyle = 'rgba(91, 155, 213, 0.1)';
          targetCtx.beginPath();
          targetCtx.moveTo(cx - maxRing, cy - maxRing * 0.6); targetCtx.lineTo(cx + maxRing, cy + maxRing * 0.6);
          targetCtx.moveTo(cx + maxRing, cy - maxRing * 0.6); targetCtx.lineTo(cx - maxRing, cy + maxRing * 0.6);
          targetCtx.stroke();
        }

        const minR = isFullscreen ? 2.2 : 3.0;
        const maxR = isFullscreen ? 68 : 20;
        const rad = minR + depthCurve * (maxR - minR);
        drawOrb(cx, cy, rad, 'rgba(104, 184, 142, 0.95)', 'rgba(56, 189, 248, 0.35)');
      }
    }
  }

  function getCurrentCueText() {
    const m = MODES[state.mode];
    if (!running) return m.title;
    if (m.id === '20-20-20') {
      const phase = (elapsedSec % 3.5) / 3.5;
      return phase > 0.78 ? 'Мягко моргните веками...' : 'Посмотрите в окно вдаль (6 метров) 🌿';
    }
    if (m.id === 'figure8') {
      return 'Плавно ведите взглядом за сферой по всему экрану ∞';
    }
    if (elapsedSec >= 35) {
      return 'Пальминг: закройте глаза тёплыми ладонями и расслабьтесь 🤲';
    }
    const wave = (Math.sin(elapsedSec * 0.85) + 1) * 0.5;
    if (wave > 0.65) return 'Фокус БЛИЗКО — сфокусируйтесь на крупной сфере';
    if (wave < 0.35) return 'Фокус ВДАЛЬ — всматривайтесь в далёкую точку в глубине';
    return 'Плавный переход фокусировки...';
  }

  function updateOverlayText() {
    const m = MODES[state.mode];
    const left = Math.max(0, Math.ceil(m.durSec - elapsedSec));
    const cueStr = getCurrentCueText();

    if (paneEl) {
      const cueEl = paneEl.querySelector('#he-cue');
      const tmrEl = paneEl.querySelector('#he-tmr');
      if (cueEl) cueEl.textContent = cueStr;
      if (tmrEl) {
        tmrEl.textContent = running
          ? `Идёт на весь экран: ${left} сек`
          : `▶ Нажмите для старта на весь экран (${m.durSec} сек)`;
      }
    }

    if (fsModal) {
      const fsCue = fsModal.querySelector('#he-fs-cue');
      const fsTmr = fsModal.querySelector('#he-fs-tmr');
      if (fsCue) fsCue.textContent = cueStr;
      if (fsTmr) fsTmr.textContent = `Осталось: ${left} сек`;
    }
  }

  function animLoop(nowMs) {
    if (!running) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(animLoop);
    const dt = Math.min(0.1, (nowMs - (lastFrameMs || nowMs)) / 1000);
    lastFrameMs = nowMs;

    elapsedSec += dt;
    const m = MODES[state.mode];
    syncNavSub();
    updateOverlayText();
    if (elapsedSec >= m.durSec) {
      stopSession(true);
      return;
    }
    if (fsCanvas && fsCtx) {
      drawSceneInto(fsCanvas, fsCtx, nowMs, true);
    }
    if (paneEl && paneEl.offsetParent !== null && miniCanvas && miniCtx) {
      drawSceneInto(miniCanvas, miniCtx, nowMs, false);
    }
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

      <div class="he-stage" id="he-stage-box" title="Нажмите, чтобы развернуть упражнение на весь экран">
        <canvas id="he-canvas"></canvas>
        <div class="he-overlay">
          <div class="he-cue" id="he-cue"></div>
          <div class="he-timer" id="he-tmr"></div>
        </div>
      </div>

      <div class="fw-h-muted he-desc">${m.desc}</div>

      <div class="fw-h-row">
        <button type="button" class="fw-h-btn ${running ? 'sec' : 'mint'}" id="he-toggle-run" style="flex:1">
          ${running ? '⏹ Остановить' : `⛶ Начать на весь экран (${m.durSec} сек)`}
        </button>
      </div>

      <div class="he-foot">
        <span>Сигнал · Выполнено: ${state.doneToday}</span>
        <div class="he-seg">
          ${[0, 20, 30, 45, 60].map(min =>
            `<button type="button" data-erem="${min}" class="${state.remindMin === min ? 'active' : ''}">${min === 0 ? 'Выкл' : min + 'м'}</button>`
          ).join('')}
        </div>
      </div>
    `;

    miniCanvas = paneEl.querySelector('#he-canvas');
    miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
    updateOverlayText();
    drawSceneInto(miniCanvas, miniCtx, performance.now(), false);

    paneEl.querySelector('#he-stage-box').onclick = () => {
      if (!running) startSession();
      else if (!fsModal) openFullscreenOverlay();
    };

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

      let resizeObs = null;

  function redrawMiniCanvas() {
    if (!paneEl || paneEl.offsetParent === null || !miniCanvas || !miniCtx) return;
    drawSceneInto(miniCanvas, miniCtx, performance.now(), false);
  }

  function mount(container) {
    injectStyles();
    paneEl = container;
    scheduleNextReminder(false);
    render();
    requestAnimationFrame(redrawMiniCanvas);

    if (!resizeObs && 'ResizeObserver' in window) {
      resizeObs = new ResizeObserver(() => {
        requestAnimationFrame(redrawMiniCanvas);
      });
      resizeObs.observe(container);
    }
    window.addEventListener('resize', redrawMiniCanvas);

    if (!remindTimer) {
      remindTimer = setInterval(checkEyesReminder, 20000);
    }
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && running) {
        stopSession(false);
      }
    });
  }

  window.FlowHealthCore?.registerTab({
    id: 'eyes',
    icon: '👁',
    label: 'Глаза',
    defaultSub: '0 раз',
    mount,
        onActivate() {
      render();
      requestAnimationFrame(redrawMiniCanvas);
    }
  });

  window.FlowHealthEyes = {
    start: startSession,
    getState: () => structuredClone(state)
  };
})();
