/**
 * Новогоднее оформление Flow Workplace (new-year.js)
 * Автономный модуль: мягкий снегопад, гирлянда под верхней панелью и морозные акценты.
 * Отключается в любой момент кнопкой в верхней панели или в меню «Модули и JSON».
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_new_year_theme_v1';

  let enabled = loadEnabled();
  let snowCanvas = null;
  let snowCtx = null;
  let garlandEl = null;
  let toggleBtn = null;
  let rafId = null;
  let lastTs = 0;
  let flakes = [];

  function loadEnabled() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) return true;
      return raw === '1';
    } catch (e) {
      return true;
    }
  }

  function saveEnabled(val) {
    try {
      localStorage.setItem(STORAGE_KEY, val ? '1' : '0');
    } catch (e) {}
  }

  function injectStyles() {
    if (document.getElementById('fw-ny-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-ny-styles';
    st.textContent = [
      '#fw-ny-snow{position:fixed;inset:0;z-index:0;pointer-events:none;opacity:.88}',
      'body.fw-ny-on #ambient-bg{background:radial-gradient(circle at 50% 12%,#142842 0%,#0b1526 52%,#070c16 100%)}',
      'body.fw-ny-on .fw-topbar{position:relative;overflow:visible;border-color:rgba(147,197,253,.26);box-shadow:0 8px 26px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.12)}',
      'body.fw-ny-on .fw-brand::after{content:"🎄";font-size:13px;margin-left:2px;filter:drop-shadow(0 0 6px rgba(104,184,142,.55))}',
      'body.fw-ny-on .fw-widget{border-color:rgba(186,230,253,.16);box-shadow:0 10px 26px rgba(0,0,0,.36),inset 0 1px 0 rgba(224,242,254,.1)}',
      'body.fw-ny-on .sw-dock{border-color:rgba(186,230,253,.2)}',
      'body.fw-ny-on .sw-road-fill{background:linear-gradient(90deg,#60a5fa,#a7f3d0 55%,#fbbf24)}',
      '.fw-top-btn.is-ny-active{border-color:rgba(251,191,36,.52);background:linear-gradient(180deg,rgba(251,191,36,.22),rgba(104,184,142,.16));color:#fef3c7}',
      '.fw-ny-garland{position:absolute;left:14px;right:14px;bottom:-7px;height:12px;display:flex;align-items:flex-start;justify-content:space-between;pointer-events:none;z-index:10;overflow:hidden}',
      '.fw-ny-garland::before{content:"";position:absolute;left:0;right:0;top:1px;height:1px;background:rgba(148,163,184,.28)}',
      '.fw-ny-bulb{width:5px;height:7px;border-radius:50% 50% 60% 60%;margin-top:2px;flex-shrink:0;animation:fwNyGlow var(--ny-d,2.4s) infinite ease-in-out alternate;animation-delay:var(--ny-dl,0s)}',
      '.fw-ny-bulb.c0{background:#fbbf24;box-shadow:0 0 8px rgba(251,191,36,.85)}',
      '.fw-ny-bulb.c1{background:#34d399;box-shadow:0 0 8px rgba(52,211,153,.85)}',
      '.fw-ny-bulb.c2{background:#38bdf8;box-shadow:0 0 8px rgba(56,189,248,.85)}',
      '.fw-ny-bulb.c3{background:#fb7185;box-shadow:0 0 8px rgba(251,113,133,.85)}',
      '@keyframes fwNyGlow{0%{opacity:.38;transform:scale(.88)}100%{opacity:1;transform:scale(1.12)}}',
      'body.paused-anim .fw-ny-bulb{animation-play-state:paused!important}',
      '@media(prefers-reduced-motion:reduce){.fw-ny-bulb{animation:none!important}#fw-ny-snow{display:none!important}}'
    ].join('');
    document.head.appendChild(st);
  }

  function buildGarland() {
    const topbar = document.querySelector('.fw-topbar');
    if (!topbar || garlandEl) return;
    garlandEl = document.createElement('div');
    garlandEl.className = 'fw-ny-garland';
    const count = Math.max(18, Math.min(48, Math.floor(window.innerWidth / 34)));
    let html = '';
    for (let i = 0; i < count; i++) {
      const dur = (1.8 + (i % 5) * 0.35).toFixed(2);
      const delay = ((i * 0.27) % 2.2).toFixed(2);
      html += `<span class="fw-ny-bulb c${i % 4}" style="--ny-d:${dur}s;--ny-dl:${delay}s"></span>`;
    }
    garlandEl.innerHTML = html;
    topbar.appendChild(garlandEl);
  }

  function removeGarland() {
    if (garlandEl) {
      garlandEl.remove();
      garlandEl = null;
    }
  }

  function initFlakes(w, h) {
    const targetCount = Math.max(36, Math.min(95, Math.round((w * h) / 22000)));
    flakes = Array.from({ length: targetCount }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 1.1 + Math.random() * 2.5,
      vy: 16 + Math.random() * 28,
      vx: -6 + Math.random() * 12,
      sway: Math.random() * Math.PI * 2,
      swaySpeed: 0.7 + Math.random() * 1.1,
      alpha: 0.25 + Math.random() * 0.55
    }));
  }

  function resizeSnowCanvas() {
    if (!snowCanvas) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (snowCanvas.width !== w || snowCanvas.height !== h) {
      snowCanvas.width = w;
      snowCanvas.height = h;
      if (!flakes.length) initFlakes(w, h);
    }
  }

  function snowLoop(now) {
    if (!enabled || !snowCanvas || !snowCtx) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(snowLoop);
    if (document.visibilityState !== 'visible') {
      lastTs = now;
      return;
    }
    const dt = Math.min(0.05, (now - (lastTs || now)) / 1000);
    lastTs = now;

    const w = snowCanvas.width;
    const h = snowCanvas.height;
    snowCtx.clearRect(0, 0, w, h);

    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i];
      f.sway += f.swaySpeed * dt;
      f.y += f.vy * dt;
      f.x += (f.vx + Math.sin(f.sway) * 11) * dt;

      if (f.y > h + 6) {
        f.y = -6;
        f.x = Math.random() * w;
      }
      if (f.x > w + 6) f.x = -6;
      else if (f.x < -6) f.x = w + 6;

      snowCtx.fillStyle = `rgba(226, 240, 255, ${f.alpha.toFixed(2)})`;
      snowCtx.beginPath();
      snowCtx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      snowCtx.fill();
    }
  }

  function startSnow() {
    if (!snowCanvas) {
      snowCanvas = document.createElement('canvas');
      snowCanvas.id = 'fw-ny-snow';
      const bg = document.getElementById('ambient-bg');
      if (bg && bg.parentNode) bg.parentNode.insertBefore(snowCanvas, bg.nextSibling);
      else document.body.appendChild(snowCanvas);
      snowCtx = snowCanvas.getContext('2d');
    }
    resizeSnowCanvas();
    lastTs = performance.now();
    if (!rafId) rafId = requestAnimationFrame(snowLoop);
  }

  function stopSnow() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (snowCanvas) {
      snowCanvas.remove();
      snowCanvas = null;
      snowCtx = null;
    }
    flakes = [];
  }

  function syncToolbarButton() {
    if (!toggleBtn) return;
    toggleBtn.textContent = enabled ? '🎄 Новый год: Вкл' : '❄️ Новый год';
    toggleBtn.classList.toggle('is-ny-active', enabled);
  }

  function setEnabled(nextVal, syncWorkspace = true) {
    enabled = Boolean(nextVal);
    saveEnabled(enabled);
    document.body.classList.toggle('fw-ny-on', enabled);

    if (enabled) {
      injectStyles();
      buildGarland();
      startSnow();
    } else {
      removeGarland();
      stopSnow();
    }

    syncToolbarButton();
    if (syncWorkspace && window.FlowWorkspace?.setExternalModuleVisible) {
      window.FlowWorkspace.setExternalModuleVisible('new-year', enabled);
    }
  }

  function mountToolbarButton() {
    const actions = document.querySelector('.fw-top-actions');
    if (!actions || toggleBtn) return;
    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'fw-top-btn';
    toggleBtn.title = 'Включить или отключить новогоднее оформление';
    toggleBtn.onclick = () => setEnabled(!enabled, true);
    actions.insertBefore(toggleBtn, actions.firstChild);
    syncToolbarButton();
  }

  function init() {
    injectStyles();
    mountToolbarButton();

    window.FlowWorkspace?.registerExternalModule?.({
      id: 'new-year',
      title: 'Новогоднее оформление (Снег и гирлянда)',
      badge: 'Тема',
      visible: enabled,
      onToggle(nextVis) {
        setEnabled(nextVis, false);
      }
    });

    setEnabled(enabled, false);
    window.addEventListener('resize', () => {
      if (!enabled) return;
      resizeSnowCanvas();
      removeGarland();
      buildGarland();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.FlowNewYear = {
    setEnabled: (v) => setEnabled(v, true),
    isEnabled: () => enabled
  };
})();
