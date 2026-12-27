/**
 * Модуль таймеров «Поток» и «Помидоро» (timer.js) — Часть 1/2
 * Стили вынесены в style.css. Поддерживает 3-зонный каркас карточки (Viewport / Footer).
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_timer_state_v1';
  const THEMES = [
    { name: 'Хрустальный',    n: [523.25, 659.25], o: [783.99, 659.25], r: [523.25, 659.25, 783.99], t: 'sine' },
    { name: 'Мягкий колокол', n: [440, 554.37],    o: [659.25, 587.33], r: [440, 554.37, 659.25],    t: 'triangle' },
    { name: 'Глубокий дзен',  n: [261.63, 329.63], o: [392.00, 349.23], r: [261.63, 329.63, 392.00], t: 'sine' }
  ];

  const PAL = {
    work: { bg: 'linear-gradient(135deg,#090d16 0%,#111d2e 50%,#0a192f 100%)', glow: 'radial-gradient(circle,rgba(91,155,213,.24) 0%,rgba(91,155,213,0) 70%)', w1: 'rgba(91,155,213,.15)', w2: 'rgba(91,155,213,.24)' },
    rest: { bg: 'linear-gradient(135deg,#091410 0%,#0f291e 50%,#091c15 100%)', glow: 'radial-gradient(circle,rgba(104,184,142,.24) 0%,rgba(104,184,142,0) 70%)', w1: 'rgba(104,184,142,.15)', w2: 'rgba(104,184,142,.24)' },
    pomo: { bg: 'linear-gradient(135deg,#170b0e 0%,#2b1218 50%,#1c0a0f 100%)', glow: 'radial-gradient(circle,rgba(224,108,117,.24) 0%,rgba(224,108,117,0) 70%)', w1: 'rgba(224,108,117,.15)', w2: 'rgba(224,108,117,.24)' },
    w1:   { bg: 'linear-gradient(135deg,#171409 0%,#2e2610 50%,#1f1909 100%)', glow: 'radial-gradient(circle,rgba(229,192,91,.24) 0%,rgba(229,192,91,0) 70%)', w1: 'rgba(229,192,91,.15)', w2: 'rgba(229,192,91,.24)' },
    w2:   { bg: 'linear-gradient(135deg,#171009 0%,#301f10 50%,#211408 100%)', glow: 'radial-gradient(circle,rgba(224,159,90,.24) 0%,rgba(224,159,90,0) 70%)', w1: 'rgba(224,159,90,.15)', w2: 'rgba(224,159,90,.24)' },
    w3:   { bg: 'linear-gradient(135deg,#170909 0%,#301010 50%,#210808 100%)', glow: 'radial-gradient(circle,rgba(224,90,90,.26) 0%,rgba(224,90,90,0) 70%)', w1: 'rgba(224,90,90,.16)', w2: 'rgba(224,90,90,.26)' }
  };

  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadPersisted() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return {};
      if (raw.date !== getTodayTag()) {
        return {
          thIdx: Number(raw.thIdx) || 0,
          muted: Boolean(raw.muted),
          flowMins: Number(raw.flowMins) || 35,
          pomoW: Number(raw.pomoW) || 25,
          pomoR: Number(raw.pomoR) || 5,
          pomoCustom: Boolean(raw.pomoCustom)
        };
      }
      return raw;
    } catch (e) {
      return {};
    }
  }

  const saved = loadPersisted();
  const st = {
    thIdx: saved.thIdx || 0,
    muted: Boolean(saved.muted),
    flowMins: saved.flowMins || 35,
    pomoW: saved.pomoW || 25,
    pomoR: saved.pomoR || 5,
    pomoCustom: Boolean(saved.pomoCustom),
    flowLaps: Array.isArray(saved.flowLaps) ? saved.flowLaps : [],
    pomoLaps: Array.isArray(saved.pomoLaps) ? saved.pomoLaps : [],
    pomoCycles: Number(saved.pomoCycles) || 0,
    pomoTotalWorkSec: Number(saved.pomoTotalWorkSec) || 0
  };

  function savePersisted() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        date: getTodayTag(),
        thIdx: st.thIdx,
        muted: st.muted,
        flowMins: st.flowMins,
        pomoW: st.pomoW,
        pomoR: st.pomoR,
        pomoCustom: st.pomoCustom,
        flowLaps: st.flowLaps.slice(0, 50),
        pomoLaps: st.pomoLaps.slice(0, 50),
        pomoCycles: st.pomoCycles,
        pomoTotalWorkSec: st.pomoTotalWorkSec
      }));
    } catch (e) {}
  }

  let ac = null;
  let lastBeep = 0;

  function ensureAudio() {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    if (!ac) ac = new C();
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  function playSignal(lvl = 0, isRestTone = false) {
    if (st.muted) return;
    const nowMs = Date.now();
    if (nowMs - lastBeep < 1400) return;
    lastBeep = nowMs;
    const ctx = ensureAudio();
    if (!ctx) return;
    window.FlowWorkspace?.emit('media:duck', { hold: 2000 });
    window.FlowMedia?.duck?.(2000);
    const th = THEMES[st.thIdx];
    const notes = isRestTone ? th.r : (lvl > 0 ? th.o : th.n);
    const vol = lvl === 3 ? 0.34 : lvl === 2 ? 0.27 : 0.21;
    let t = ctx.currentTime + 0.04;
    for (let rep = 0; rep < (lvl >= 2 ? 2 : 1); rep++) {
      notes.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = th.t;
        osc.frequency.setValueAtTime(f, t + idx * 0.17);
        g.gain.setValueAtTime(0.0001, t + idx * 0.17);
        g.gain.linearRampToValueAtTime(vol, t + idx * 0.17 + 0.04);
        g.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.17 + 0.52);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(t + idx * 0.17);
        osc.stop(t + idx * 0.17 + 0.56);
      });
      t += notes.length * 0.17 + 0.28;
    }
  }

  function makeNotifIcon(c1, c2) {
    const cv = document.createElement('canvas');
    cv.width = 96;
    cv.height = 96;
    const x = cv.getContext('2d');
    const g = x.createLinearGradient(0, 0, 96, 96);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    x.fillStyle = g;
    x.beginPath();
    x.arc(48, 48, 44, 0, Math.PI * 2);
    x.fill();
    x.strokeStyle = '#ffffff';
    x.lineWidth = 6;
    x.beginPath();
    x.arc(48, 48, 26, 0, Math.PI * 2);
    x.stroke();
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(48, 33);
    x.lineTo(48, 48);
    x.lineTo(59, 54);
    x.stroke();
    return cv.toDataURL('image/png');
  }

  const ICONS = {
    work: makeNotifIcon('#5b9bd5', '#2a5885'),
    rest: makeNotifIcon('#68b88e', '#2d6a4f'),
    pomo: makeNotifIcon('#e06c75', '#8a2b33'),
    warn: makeNotifIcon('#e5c05b', '#9c6b19')
  };

  function pushNotif(title, body, iconKey = 'work', tag = 'flow-timer') {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(title, {
        body,
        icon: ICONS[iconKey] || ICONS.work,
        tag,
        renotify: true,
        requireInteraction: true
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch (e) {}
  }

  function requestNotifPerm() {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  }

  function fmt(s) {
    const abs = Math.abs(Math.floor(s));
    const m = Math.floor(abs / 60);
    const sec = abs % 60;
    return `${s < 0 ? '+' : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  function paintTrack(el, pct, color) {
    if (!el) return;
    el.style.setProperty('--track-bg', `linear-gradient(to right,${color} 0%,${color} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
  }

  function setAmbientPalette(key) {
    const p = PAL[key] || PAL.work;
    const bg = document.getElementById('ambient-bg');
    const glow = document.getElementById('bg-glow');
    const w1 = document.getElementById('wave-path-1');
    const w2 = document.getElementById('wave-path-2');
    if (bg) bg.style.background = p.bg;
    if (glow) glow.style.background = p.glow;
    if (w1) w1.setAttribute('fill', p.w1);
    if (w2) w2.setAttribute('fill', p.w2);
  }

  function getWarnLvl(ovSec) {
    if (ovSec >= 600) return 3;
    if (ovSec >= 300) return 2;
    if (ovSec >= 1) return 1;
    return 0;
  }

  // --- Переменные состояния таймеров ---
  const flow = {
    mode: 'work',
    run: false,
    tId: null,
    endTs: 0,
    rem: st.flowMins * 60,
    wSec: 0,
    lastOv: 0,
    lvl: 0,
    el: {},
    card: null,
    foot: null
  };

  const pomo = {
    phase: 'work',
    run: false,
    tId: null,
    endTs: 0,
    rem: st.pomoW * 60,
    el: {},
    card: null,
    foot: null
  };

  function syncBodyAnim() {
    document.body.classList.toggle('paused-anim', !flow.run && !pomo.run);
  }

  // --- Логика ПОТОКА ---
  function flowSaveLap(type, sec) {
    if (sec < 5) return;
    const now = new Date();
    const tm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    const dur = m > 0 ? `${m} мин ${s} сек` : `${s} сек`;
    st.flowLaps.unshift({ type, dur, tm });
    savePersisted();
    flowRenderLaps();
  }

  function flowRenderLaps() {
    if (!flow.el.llist) return;
    if (!st.flowLaps.length) {
      flow.el.llist.innerHTML = '<div style="font-size:11px;color:var(--muted);text-align:center;padding:8px 0">Пока нет завершённых сессий</div>';
      return;
    }
    flow.el.llist.innerHTML = st.flowLaps.map((l) => `
      <div class="fw-t-litem ${l.type === 'rest' ? 'rest' : ''}">
        <span><span class="fw-t-ldot"></span>${l.type === 'work' ? 'Поток' : 'Отдых'}</span>
        <span>${l.dur} · ${l.tm}</span>
      </div>
    `).join('');
  }

  function flowApplyPalette() {
    if (!flow.card) return;
    flow.card.classList.remove('overtime-1', 'overtime-2', 'overtime-3');
    flow.el.time?.classList.remove('w1', 'w2', 'w3', 'rest');
    if (flow.mode === 'rest') {
      flow.el.time?.classList.add('rest');
      if (!pomo.run) setAmbientPalette('rest');
    } else if (flow.lvl > 0) {
      flow.card.classList.add('overtime-' + flow.lvl);
      flow.el.time?.classList.add('w' + flow.lvl);
      if (!pomo.run) setAmbientPalette('w' + flow.lvl);
    } else if (!pomo.run) {
      setAmbientPalette('work');
    }
  }

  function flowRenderFooter() {
    if (!flow.foot) return;
    const mode = window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal';
    if (mode === 'mini') {
      flow.foot.innerHTML = '';
      return;
    }
    flow.foot.innerHTML = `
      <button type="button" class="${flow.mode === 'rest' ? 'fw-btn-rest' : 'fw-btn-prim'} fw-t-btn" id="fwt-f-main">
        ${flow.run ? 'Пауза' : 'Начать'}
      </button>
      <button type="button" class="${flow.mode === 'work' ? 'fw-btn-rest' : 'fw-btn-prim'} fw-t-btn" id="fwt-f-sw">
        ${flow.mode === 'work' ? 'На отдых' : 'К работе'}
      </button>
      <button type="button" class="fw-btn-sec fw-t-btn-sm" id="fwt-f-rst">Сброс</button>
    `;
    flow.foot.querySelector('#fwt-f-main').onclick = flowToggle;
    flow.foot.querySelector('#fwt-f-sw').onclick = () => {
      if (flow.mode === 'work') {
        const w = flow.wSec > 0 ? flow.wSec : Math.max(0, st.flowMins * 60 - flow.rem);
        flowSaveLap('work', w);
        flowSetMode('rest', Math.max(60, Math.round(w / 5)), true);
      } else {
        const spent = Math.max(0, Math.round((flow.endTs ? (st.flowMins * 60 - flow.rem) : 0)));
        if (spent >= 5) flowSaveLap('rest', spent);
        flowSetMode('work', st.flowMins * 60, false);
      }
    };
    flow.foot.querySelector('#fwt-f-rst').onclick = () => {
      if (flow.mode === 'work' && flow.wSec >= 5) flowSaveLap('work', flow.wSec);
      flowSetMode('work', st.flowMins * 60, false);
    };
  }

  function flowUpdateUI() {
    if (!flow.el.time) return;
    const str = fmt(flow.rem);
    flow.el.time.textContent = str;
    if (flow.el.mTime) flow.el.mTime.textContent = str;
    if (flow.el.mBtn) flow.el.mBtn.textContent = flow.run ? '⏸' : '▶';
    flow.el.sbox.style.display = (flow.mode === 'work' && !flow.run && flow.wSec === 0) ? 'flex' : 'none';
    const pct = ((st.flowMins - 5) / 85) * 100;
    paintTrack(flow.el.rng, pct, 'rgba(91,155,213,.85)');
    flow.el.slbl.textContent = st.flowMins + ' мин';
    if (flow.run) document.title = `${str} — ${flow.mode === 'work' ? 'Поток' : 'Отдых'}`;
    else if (!pomo.run) document.title = 'Flow Workplace';
    flowRenderFooter();
  }
  function flowTick() {
    flow.rem = Math.round((flow.endTs - Date.now()) / 1000);
    if (flow.mode === 'work') {
      flow.wSec = st.flowMins * 60 - flow.rem;
      if (flow.rem <= 0) {
        const ov = Math.abs(flow.rem);
        const nl = getWarnLvl(ov);
        if (nl > flow.lvl) {
          flow.lvl = nl;
          flowApplyPalette();
          if (nl === 1) {
            playSignal(1, false);
            pushNotif('Время потока вышло', 'Пора сделать перерыв.', 'warn', 'flow-work-ov');
          } else if (nl === 2) {
            playSignal(2, false);
            pushNotif('Переработка +5 минут', 'Рекомендуется отдохнуть.', 'warn', 'flow-work-ov');
          } else if (nl === 3) {
            playSignal(3, false);
            pushNotif('Переработка +10 минут!', 'Высокая нагрузка. Сделайте паузу.', 'warn', 'flow-work-ov');
          }
        } else if (nl === 3 && ov - flow.lastOv >= 60) {
          flow.lastOv = ov;
          playSignal(3, false);
        }
      }
    } else if (flow.rem <= 0) {
      const restTotal = Math.max(60, Math.round(flow.wSec / 5));
      flowSaveLap('rest', restTotal);
      playSignal(0, true);
      pushNotif('Отдых завершён', 'Можно возвращаться в поток.', 'rest', 'flow-rest-done');
      flowSetMode('work', st.flowMins * 60, false);
      return;
    }
    flowUpdateUI();
  }

  function flowSetMode(m, sec, autoStart = false) {
    clearInterval(flow.tId);
    flow.run = false;
    flow.mode = m;
    flow.rem = sec;
    flow.lvl = 0;
    flow.lastOv = 0;
    if (m === 'work') {
      flow.wSec = 0;
      flow.el.mode.textContent = 'ПОТОК';
      flow.el.mode.className = 'fw-t-mode work';
    } else {
      flow.el.mode.textContent = 'ОТДЫХ';
      flow.el.mode.className = 'fw-t-mode rest';
    }
    flowApplyPalette();
    flowUpdateUI();
    syncBodyAnim();
    window.FlowShiftWalk?.refresh?.();
    if (autoStart) flowToggle();
  }

  function flowToggle() {
    ensureAudio();
    requestNotifPerm();
    if (flow.run) {
      clearInterval(flow.tId);
      flow.run = false;
      flowUpdateUI();
      syncBodyAnim();
    } else {
      if (pomo.run) pomoToggle();
      flow.endTs = Date.now() + flow.rem * 1000;
      flow.run = true;
      flowUpdateUI();
      syncBodyAnim();
      flow.tId = setInterval(flowTick, 250);
    }
  }

  // --- Логика ПОМИДОРО ---
  function pomoRenderLaps() {
    if (!pomo.el.llist) return;
    if (pomo.el.stat) {
      pomo.el.stat.textContent = `Циклов: ${st.pomoCycles} · Фокус: ${Math.floor(st.pomoTotalWorkSec / 60)} мин`;
    }
    if (!st.pomoLaps.length) {
      pomo.el.llist.innerHTML = '<div style="font-size:11px;color:var(--muted);text-align:center;padding:8px 0">Пока нет завершённых помидоров</div>';
      return;
    }
    pomo.el.llist.innerHTML = st.pomoLaps.map((l) => `
      <div class="fw-t-litem ${l.type === 'rest' ? 'rest' : 'pomo'}">
        <span><span class="fw-t-ldot"></span>${l.type === 'work' ? 'Помидор' : 'Перерыв'}</span>
        <span>${l.dur} · ${l.tm}</span>
      </div>
    `).join('');
  }

  function pomoApplyPalette() {
    if (!pomo.card) return;
    pomo.el.time?.classList.remove('pomo', 'rest');
    if (pomo.phase === 'work') {
      pomo.el.time?.classList.add('pomo');
      if (pomo.run) setAmbientPalette('pomo');
    } else {
      pomo.el.time?.classList.add('rest');
      if (pomo.run) setAmbientPalette('rest');
    }
    if (!pomo.run && !flow.run) setAmbientPalette(flow.mode === 'rest' ? 'rest' : 'work');
  }

  function pomoRenderFooter() {
    if (!pomo.foot) return;
    const mode = window.FlowWorkspace?.getWidgetMode?.('pomodoro') || 'normal';
    if (mode === 'mini') {
      pomo.foot.innerHTML = '';
      return;
    }
    pomo.foot.innerHTML = `
      <button type="button" class="${pomo.phase === 'rest' ? 'fw-btn-rest' : 'fw-btn-pomo'} fw-t-btn" id="fwp-main">
        ${pomo.run ? 'Пауза' : 'Старт'}
      </button>
      <button type="button" class="fw-btn-sec fw-t-btn-sm" id="fwp-skip">Пропустить</button>
      <button type="button" class="fw-btn-sec fw-t-btn-sm" id="fwp-rst">Сброс</button>
    `;
    pomo.foot.querySelector('#fwp-main').onclick = pomoToggle;
    pomo.foot.querySelector('#fwp-skip').onclick = () => {
      if (pomo.phase === 'work') pomoSwitchPhase('rest', false);
      else pomoSwitchPhase('work', false);
    };
    pomo.foot.querySelector('#fwp-rst').onclick = () => pomoSwitchPhase('work', false);
  }

  function pomoUpdateUI() {
    if (!pomo.el.time) return;
    const str = fmt(pomo.rem);
    pomo.el.time.textContent = str;
    if (pomo.el.mTime) pomo.el.mTime.textContent = str;
    if (pomo.el.mBtn) pomo.el.mBtn.textContent = pomo.run ? '⏸' : '▶';
    pomo.el.cbox.style.display = st.pomoCustom ? 'flex' : 'none';
    paintTrack(pomo.el.wRng, ((st.pomoW - 5) / 85) * 100, 'rgba(224,108,117,.85)');
    paintTrack(pomo.el.rRng, ((st.pomoR - 1) / 29) * 100, 'rgba(104,184,142,.85)');
    pomo.el.wLbl.textContent = st.pomoW + ' мин';
    pomo.el.rLbl.textContent = st.pomoR + ' мин';
    if (pomo.run) document.title = `${str} — ${pomo.phase === 'work' ? 'Помидор' : 'Перерыв'}`;
    else if (!flow.run) document.title = 'Flow Workplace';
    pomoRenderFooter();
  }

  function pomoSwitchPhase(nextPhase, autoStart = true) {
    clearInterval(pomo.tId);
    pomo.run = false;
    pomo.phase = nextPhase;
    pomo.rem = (nextPhase === 'work' ? st.pomoW : st.pomoR) * 60;
    pomo.el.mode.textContent = nextPhase === 'work' ? `ФОКУС ${st.pomoW}/${st.pomoR}` : `ПЕРЕРЫВ ${st.pomoR} МИН`;
    pomo.el.mode.className = 'fw-t-mode ' + (nextPhase === 'work' ? 'pomo' : 'rest');
    pomoApplyPalette();
    pomoUpdateUI();
    syncBodyAnim();
    window.FlowShiftWalk?.refresh?.();
    if (autoStart) pomoToggle();
  }

  function pomoTick() {
    pomo.rem = Math.round((pomo.endTs - Date.now()) / 1000);
    if (pomo.rem <= 0) {
      const now = new Date();
      const tm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      if (pomo.phase === 'work') {
        st.pomoCycles++;
        st.pomoTotalWorkSec += st.pomoW * 60;
        st.pomoLaps.unshift({ type: 'work', dur: `${st.pomoW} мин`, tm });
        savePersisted();
        pomoRenderLaps();
        playSignal(1, false);
        pushNotif('Помидор завершён!', `Время отдохнуть ${st.pomoR} мин.`, 'pomo', 'flow-pomo');
        pomoSwitchPhase('rest', true);
      } else {
        st.pomoLaps.unshift({ type: 'rest', dur: `${st.pomoR} мин`, tm });
        savePersisted();
        pomoRenderLaps();
        playSignal(0, true);
        pushNotif('Перерыв окончен', 'Начинаем следующий цикл фокуса.', 'rest', 'flow-pomo');
        pomoSwitchPhase('work', true);
      }
      return;
    }
    pomoUpdateUI();
  }

  function pomoToggle() {
    ensureAudio();
    requestNotifPerm();
    if (pomo.run) {
      clearInterval(pomo.tId);
      pomo.run = false;
      pomoUpdateUI();
      syncBodyAnim();
    } else {
      if (flow.run) flowToggle();
      pomo.endTs = Date.now() + pomo.rem * 1000;
      pomo.run = true;
      pomoApplyPalette();
      pomoUpdateUI();
      syncBodyAnim();
      pomo.tId = setInterval(pomoTick, 250);
    }
  }

  // --- Монтирование виджета «Поток» ---
  function mountFlow(container, card, foot) {
    flow.card = card;
    flow.foot = foot || null;
    container.innerHTML = `
      <div class="fw-t-mini-bar">
        <span class="fw-t-mini-time" id="fwt-m-time">${fmt(flow.rem)}</span>
        <button type="button" class="fw-btn-prim fw-t-mini-btn" id="fwt-m-btn" title="Старт / Пауза">▶</button>
      </div>
      <div class="fw-t-wrap">
        <div class="fw-t-mode work" id="fwt-f-mode">ПОТОК</div>
        <div class="fw-t-time" id="fwt-f-time">${fmt(flow.rem)}</div>
        <div class="fw-t-sbox" id="fwt-f-sbox">
          <div class="fw-t-shdr"><span>Длительность</span><span class="fw-t-sval" id="fwt-f-slbl">${st.flowMins} мин</span></div>
          <input type="range" id="fwt-f-rng" min="5" max="90" step="5" value="${st.flowMins}">
        </div>
        <div class="fw-t-aud">
          <button type="button" class="fw-t-th" id="fwt-f-th">♪ ${THEMES[st.thIdx].name}</button>
          <button type="button" class="fw-t-mut ${st.muted ? 'muted' : ''}" id="fwt-f-mut">${st.muted ? '🔇' : '🔔'}</button>
        </div>
        <div class="fw-t-laps">
          <div class="fw-t-lhdr"><span>Сессии дня</span><button type="button" class="fw-t-lclr" id="fwt-f-lclr">Очистить</button></div>
          <div class="fw-t-llist" id="fwt-f-llist"></div>
        </div>
      </div>
    `;

    flow.el = {
      mTime: container.querySelector('#fwt-m-time'),
      mBtn: container.querySelector('#fwt-m-btn'),
      mode: container.querySelector('#fwt-f-mode'),
      time: container.querySelector('#fwt-f-time'),
      sbox: container.querySelector('#fwt-f-sbox'),
      rng: container.querySelector('#fwt-f-rng'),
      slbl: container.querySelector('#fwt-f-slbl'),
      th: container.querySelector('#fwt-f-th'),
      mut: container.querySelector('#fwt-f-mut'),
      llist: container.querySelector('#fwt-f-llist')
    };

    flow.el.mBtn.onclick = (e) => { e.stopPropagation(); flowToggle(); };
    flow.el.rng.oninput = (e) => {
      st.flowMins = parseInt(e.target.value, 10) || 35;
      if (!flow.run && flow.mode === 'work' && flow.wSec === 0) flow.rem = st.flowMins * 60;
      savePersisted();
      flowUpdateUI();
    };
    flow.el.th.onclick = () => {
      st.thIdx = (st.thIdx + 1) % THEMES.length;
      flow.el.th.textContent = '♪ ' + THEMES[st.thIdx].name;
      if (pomo.el.th) pomo.el.th.textContent = '♪ ' + THEMES[st.thIdx].name;
      savePersisted();
      playSignal(0, false);
    };
    flow.el.mut.onclick = () => {
      st.muted = !st.muted;
      flow.el.mut.textContent = st.muted ? '🔇' : '🔔';
      flow.el.mut.classList.toggle('muted', st.muted);
      if (pomo.el.mut) {
        pomo.el.mut.textContent = st.muted ? '🔇' : '🔔';
        pomo.el.mut.classList.toggle('muted', st.muted);
      }
      savePersisted();
    };
    container.querySelector('#fwt-f-lclr').onclick = () => {
      st.flowLaps = [];
      savePersisted();
      flowRenderLaps();
    };

    flowRenderLaps();
    flowUpdateUI();
  }

  // --- Монтирование виджета «Помидоро» ---
  function mountPomo(container, card, foot) {
    pomo.card = card;
    pomo.foot = foot || null;
    container.innerHTML = `
      <div class="fw-t-mini-bar">
        <span class="fw-t-mini-time" id="fwp-m-time">${fmt(pomo.rem)}</span>
        <button type="button" class="fw-btn-pomo fw-t-mini-btn" id="fwp-m-btn" title="Старт / Пауза">▶</button>
      </div>
      <div class="fw-t-wrap">
        <div class="fw-t-mode pomo" id="fwp-mode">ФОКУС ${st.pomoW}/${st.pomoR}</div>
        <div class="fw-t-time pomo" id="fwp-time">${fmt(pomo.rem)}</div>
        <div class="fw-t-presets">
          <button type="button" class="fw-t-pre ${!st.pomoCustom && st.pomoW === 25 ? 'active' : ''}" data-pw="25" data-pr="5">25 / 5</button>
          <button type="button" class="fw-t-pre ${!st.pomoCustom && st.pomoW === 50 ? 'active' : ''}" data-pw="50" data-pr="10">50 / 10</button>
          <button type="button" class="fw-t-pre ${st.pomoCustom ? 'active' : ''}" id="fwp-cust-btn">Свой</button>
        </div>
        <div class="fw-t-sbox" id="fwp-cbox" style="display:${st.pomoCustom ? 'flex' : 'none'}">
          <div class="fw-t-shdr"><span>Работа</span><span class="fw-t-sval" id="fwp-wlbl">${st.pomoW} мин</span></div>
          <input type="range" id="fwp-wrng" min="5" max="90" step="5" value="${st.pomoW}">
          <div class="fw-t-shdr"><span>Отдых</span><span class="fw-t-sval" id="fwp-rlbl">${st.pomoR} мин</span></div>
          <input type="range" id="fwp-rrng" class="rest-slider" min="1" max="30" step="1" value="${st.pomoR}">
        </div>
        <div class="fw-t-aud">
          <button type="button" class="fw-t-th" id="fwp-th">♪ ${THEMES[st.thIdx].name}</button>
          <button type="button" class="fw-t-mut ${st.muted ? 'muted' : ''}" id="fwp-mut">${st.muted ? '🔇' : '🔔'}</button>
        </div>
        <div class="fw-t-laps">
          <div class="fw-t-lhdr"><span id="fwp-stat">Циклов: ${st.pomoCycles}</span><button type="button" class="fw-t-lclr" id="fwp-lclr">Очистить</button></div>
          <div class="fw-t-llist" id="fwp-llist"></div>
        </div>
      </div>
    `;

    pomo.el = {
      mTime: container.querySelector('#fwp-m-time'),
      mBtn: container.querySelector('#fwp-m-btn'),
      mode: container.querySelector('#fwp-mode'),
      time: container.querySelector('#fwp-time'),
      cbox: container.querySelector('#fwp-cbox'),
      wRng: container.querySelector('#fwp-wrng'),
      wLbl: container.querySelector('#fwp-wlbl'),
      rRng: container.querySelector('#fwp-rrng'),
      rLbl: container.querySelector('#fwp-rlbl'),
      th: container.querySelector('#fwp-th'),
      mut: container.querySelector('#fwp-mut'),
      stat: container.querySelector('#fwp-stat'),
      llist: container.querySelector('#fwp-llist')
    };

    pomo.el.mBtn.onclick = (e) => { e.stopPropagation(); pomoToggle(); };
    container.querySelectorAll('.fw-t-pre[data-pw]').forEach((btn) => {
      btn.onclick = () => {
        st.pomoCustom = false;
        st.pomoW = parseInt(btn.dataset.pw, 10);
        st.pomoR = parseInt(btn.dataset.pr, 10);
        container.querySelectorAll('.fw-t-pre').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        savePersisted();
        pomoSwitchPhase('work', false);
      };
    });
    container.querySelector('#fwp-cust-btn').onclick = (e) => {
      st.pomoCustom = !st.pomoCustom;
      container.querySelectorAll('.fw-t-pre').forEach((b) => b.classList.remove('active'));
      if (st.pomoCustom) e.target.classList.add('active');
      savePersisted();
      pomoUpdateUI();
    };
    pomo.el.wRng.oninput = (e) => {
      st.pomoW = parseInt(e.target.value, 10) || 25;
      savePersisted();
      if (!pomo.run && pomo.phase === 'work') pomoSwitchPhase('work', false);
      else pomoUpdateUI();
    };
    pomo.el.rRng.oninput = (e) => {
      st.pomoR = parseInt(e.target.value, 10) || 5;
      savePersisted();
      if (!pomo.run && pomo.phase === 'rest') pomoSwitchPhase('rest', false);
      else pomoUpdateUI();
    };
    pomo.el.th.onclick = () => flow.el.th?.click();
    pomo.el.mut.onclick = () => flow.el.mut?.click();
    container.querySelector('#fwp-lclr').onclick = () => {
      st.pomoLaps = [];
      st.pomoCycles = 0;
      st.pomoTotalWorkSec = 0;
      savePersisted();
      pomoRenderLaps();
    };

    pomoRenderLaps();
    pomoUpdateUI();
  }

  window.FlowWorkspace?.registerWidget({
    id: 'timer',
    title: 'Поток и Отдых',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 130,
    mount: mountFlow,
    onResize: flowRenderFooter
  });

  window.FlowWorkspace?.registerWidget({
    id: 'pomodoro',
    title: 'Помидоро',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 130,
    mount: mountPomo,
    onResize: pomoRenderFooter
  });

  window.FlowTimerCore = { playSignal };
})();
