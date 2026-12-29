/**
 * Ядро таймеров «Поток» и «Помидоро» (timer.js) — Часть 1/2
 * Звуковой движок (AudioWorklet водопад/дождь, живая волна громкости, гонг/чаша с лимитером)
 * и динамический фавикон вкладки браузера.
 */
(() => {
  'use strict';

  const LOG_KEY = 'flow_timer_log_v1';
  const MODE_KEY = 'flow_timer_active_mode_v1';

  const modes = new Map();
  let activeModeId = localStorage.getItem(MODE_KEY) || 'flow';
  let dom = {};
  let cardEl = null;
  let footEl = null;
  let confirmModalEl = null;

  // --- 1. Динамическая цветная иконка на вкладке браузера (Favicon) ---
  const iconCache = {};
  const FAV_PALETTES = {
    work: ['#6d5dfc', '#a29bfe', '#ffffff'],
    rest: ['#2ecc71', '#68b88e', '#eafff3'],
    warn: ['#e5c05b', '#f39c12', '#fff8e1'],
    crit: ['#e06c75', '#ff7675', '#ffecee']
  };

  function makeFaviconData(palette) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    if (!x) return '';
    x.fillStyle = '#181a1f';
    x.beginPath();
    x.roundRect(0, 0, 64, 64, 16);
    x.fill();
    const g = x.createLinearGradient(8, 56, 56, 8);
    g.addColorStop(0, palette[0]);
    g.addColorStop(0.55, palette[1]);
    g.addColorStop(1, palette[2]);
    x.strokeStyle = g;
    x.shadowColor = palette[0];
    x.shadowBlur = 6;
    [[23, 2.6, 0.85], [17, 3, 1], [11.5, 2.4, 0.8]].forEach(([r, w, a]) => {
      x.globalAlpha = a;
      x.lineWidth = w;
      x.beginPath();
      x.arc(32, 32, r, 0, Math.PI * 2);
      x.stroke();
    });
    return c.toDataURL('image/png');
  }

  for (const k in FAV_PALETTES) {
    iconCache[k] = makeFaviconData(FAV_PALETTES[k]);
  }

  let favLink = document.getElementById('initFav') || document.querySelector("link[rel*='icon']");
  if (!favLink) {
    favLink = document.createElement('link');
    favLink.rel = 'icon';
    document.head.appendChild(favLink);
  }
  let lastIconKey = '';

  function setFavicon(mode) {
    const k = iconCache[mode] ? mode : 'work';
    if (k !== lastIconKey && iconCache[k]) {
      lastIconKey = k;
      favLink.type = 'image/png';
      favLink.href = iconCache[k];
    }
  }
  setFavicon('work');

  // --- 2. Звуковой движок (AudioWorklet + живые волны + лимитер сигналов) ---
  const BG_BASE_GAIN = { brown: 0.34, rain: 0.28, drone: 0.075 };

  let ac = null;
  let bgBusNode = null;
  let duckGainNode = null;
  let signalBusNode = null;
  let signalLimiterNode = null;
  let workletLoaded = false;
  let workletLoadPromise = null;

  let noiseType = 'none';
  let signalType = 'gong';
  let noiseVol = 0.5;
  let signalVol = 0.8;

  let activeBg = null;
  const closingSessions = new Set();
  let duckRestoreTimer = null;
  let previewTimer = null;
  let audioSleepTimer = null;
  let manualSignalNodes = [];
  let scheduledSignalNodes = [];
  let scheduledDeadlineMs = 0;
  let wakeLock = null;
  let sleepTimer = null;

  function wakeAudio() {
    clearTimeout(audioSleepTimer);
    if (!ac) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      ac = new Ctx();

      duckGainNode = ac.createGain();
      duckGainNode.gain.setValueAtTime(1.0, ac.currentTime);
      duckGainNode.connect(ac.destination);

      bgBusNode = ac.createGain();
      bgBusNode.gain.setValueAtTime(0.85, ac.currentTime);
      bgBusNode.connect(duckGainNode);

      // Компрессор-лимитер для глубокого, плотного звучания гонга и поющей чаши без перегруза
      signalLimiterNode = ac.createDynamicsCompressor();
      signalLimiterNode.threshold.setValueAtTime(-6, ac.currentTime);
      signalLimiterNode.knee.setValueAtTime(3, ac.currentTime);
      signalLimiterNode.ratio.setValueAtTime(20, ac.currentTime);
      signalLimiterNode.attack.setValueAtTime(0.002, ac.currentTime);
      signalLimiterNode.release.setValueAtTime(0.12, ac.currentTime);

      signalBusNode = ac.createGain();
      signalBusNode.gain.setValueAtTime(2.6, ac.currentTime);
      signalBusNode.connect(signalLimiterNode);
      signalLimiterNode.connect(ac.destination);
    }
    if (ac.state === 'suspended') ac.resume().catch(() => {});
    return ac;
  }

  function scheduleAudioSleep(delayMs = 1500) {
    clearTimeout(audioSleepTimer);
    audioSleepTimer = setTimeout(() => {
      if (!activeBg && !closingSessions.size && !manualSignalNodes.length &&
          !scheduledSignalNodes.length && ac && ac.state === 'running') {
        ac.suspend().catch(() => {});
      }
    }, delayMs);
  }

  function duckBg(holdMs = 2000, targetLevel = 0.16) {
    const ctx = wakeAudio();
    if (!ctx || !duckGainNode) return;
    clearTimeout(duckRestoreTimer);
    const now = ctx.currentTime;
    duckGainNode.gain.cancelScheduledValues(now);
    duckGainNode.gain.setTargetAtTime(Math.max(0.05, targetLevel), now, 0.08);
    duckRestoreTimer = setTimeout(() => {
      if (!ac || !duckGainNode) return;
      const mediaActive = Boolean(window.FlowMedia?.isAnyPlaying?.());
      duckGainNode.gain.setTargetAtTime(mediaActive ? 0.38 : 1.0, ac.currentTime, 0.28);
    }, holdMs);
  }

  function syncBgWithMedia() {
    if (!ac || !duckGainNode) return;
    const mediaActive = Boolean(window.FlowMedia?.isAnyPlaying?.());
    duckGainNode.gain.setTargetAtTime(mediaActive ? 0.38 : 1.0, ac.currentTime, 0.35);
  }

  function ensureNoiseWorklet() {
    if (workletLoaded) return Promise.resolve(true);
    if (workletLoadPromise) return workletLoadPromise;
    if (!ac || !ac.audioWorklet) return Promise.resolve(false);

    const code = `
      class FlowNoiseProcessor extends AudioWorkletProcessor {
        constructor(o) {
          super();
          this.mode = (o.processorOptions && o.processorOptions.mode) || 'brown';
          this.last = 0;
          this.b0 = this.b1 = this.b2 = this.b3 = this.b4 = this.b5 = this.b6 = 0;
          this.alive = true;
          this.port.onmessage = e => { if (e.data === 'stop') this.alive = false; };
        }
        process(i, o) {
          if (!this.alive) return false;
          const out = o[0][0];
          if (!out) return true;
          if (this.mode === 'brown') {
            for (let k = 0; k < out.length; k++) {
              const w = Math.random() * 2 - 1;
              this.last = (this.last + 0.035 * w) / 1.035;
              out[k] = this.last * 2.4 + w * 0.025;
            }
          } else {
            for (let k = 0; k < out.length; k++) {
              const w = Math.random() * 2 - 1;
              this.b0 = 0.99886 * this.b0 + w * 0.0555179;
              this.b1 = 0.99332 * this.b1 + w * 0.0750759;
              this.b2 = 0.96900 * this.b2 + w * 0.1538520;
              this.b3 = 0.86650 * this.b3 + w * 0.3104856;
              this.b4 = 0.55000 * this.b4 + w * 0.5329522;
              this.b5 = -0.7616 * this.b5 - w * 0.0168980;
              out[k] = (this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + w * 0.5362) * 0.07;
              this.b6 = w * 0.115926;
            }
          }
          return true;
        }
      }
      registerProcessor('flow-noise-processor', FlowNoiseProcessor);
    `;
    const u = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    workletLoadPromise = ac.audioWorklet.addModule(u).then(() => {
      URL.revokeObjectURL(u);
      workletLoaded = true;
      return true;
    }).catch(() => {
      URL.revokeObjectURL(u);
      workletLoadPromise = null;
      return false;
    });
    return workletLoadPromise;
  }

  function createFallbackStreamNode(type) {
    const p = ac.createScriptProcessor(4096, 0, 1);
    if (type === 'brown') {
      let l = 0;
      p.onaudioprocess = (e) => {
        const o = e.outputBuffer.getChannelData(0);
        for (let i = 0; i < o.length; i++) {
          const w = Math.random() * 2 - 1;
          l = (l + 0.035 * w) / 1.035;
          o[i] = l * 2.4 + w * 0.025;
        }
      };
    } else {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      p.onaudioprocess = (e) => {
        const o = e.outputBuffer.getChannelData(0);
        for (let i = 0; i < o.length; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          o[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.07;
          b6 = w * 0.115926;
        }
      };
    }
    return p;
  }

  function nextWaveLevel(cur, step = 0.35) {
    let n = Math.random();
    if (Math.abs(n - cur) < step) {
      n = cur >= 0.5
        ? Math.random() * Math.max(0, cur - step)
        : Math.min(1, cur + step) + Math.random() * (1 - Math.min(1, cur + step));
    }
    return n;
  }

  function scheduleWaveEnvelope(s) {
    if (!s || s.stopping || !ac || !s.waveGain) return;
    const now = ac.currentTime;
    if (s.waveEndTime && s.waveEndTime - now > 900) return;
    const g = s.waveGain.gain;
    let t, cur;
    if (s.waveEndTime && s.waveEndTime > now) {
      t = s.waveEndTime;
      cur = s.waveLastLevel;
    } else {
      g.cancelScheduledValues(now);
      t = now;
      cur = s.waveLastLevel;
    }
    const horizon = now + 2700;
    while (t < horizon) {
      const dur = 15 + Math.random() * 75;
      const nxt = nextWaveLevel(cur, 0.35);
      const steps = Math.max(8, Math.ceil(dur * 2));
      const curve = new Float32Array(steps + 1);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const ease = 0.5 - 0.5 * Math.cos(Math.PI * u);
        const lv = cur + (nxt - cur) * ease;
        curve[i] = Math.max(0.00001, lv * lv);
      }
      g.setValueCurveAtTime(curve, t, dur);
      t += dur;
      cur = nxt;
    }
    s.waveEndTime = t;
    s.waveLastLevel = cur;
  }

  function destroyBgSession(s) {
    clearTimeout(s.stopTimer);
    closingSessions.delete(s);
    if (s.streamNode) {
      try { s.streamNode.port.postMessage('stop'); } catch (e) {}
      try { s.streamNode.onaudioprocess = null; } catch (e) {}
      try { s.streamNode.disconnect(); } catch (e) {}
    }
    s.nodes.forEach((n) => {
      try { n.stop(); } catch (e) {}
      try { n.disconnect(); } catch (e) {}
    });
    [s.waveGain, s.userGain, s.fadeGain].forEach((g) => {
      if (g) try { g.disconnect(); } catch (e) {}
    });
    scheduleAudioSleep(1500);
  }
  function stopBg(fadeSec = 0.45) {
    clearTimeout(previewTimer);
    previewTimer = null;
    closingSessions.forEach(destroyBgSession);
    if (!activeBg) {
      scheduleAudioSleep(1500);
      return;
    }
    const s = activeBg;
    activeBg = null;
    s.stopping = true;
    closingSessions.add(s);

    if (ac && s.fadeGain) {
      const now = ac.currentTime;
      const d = Math.max(0.12, fadeSec);
      s.fadeGain.gain.cancelScheduledValues(now);
      s.fadeGain.gain.setValueAtTime(s.fadeGain.gain.value, now);
      s.fadeGain.gain.linearRampToValueAtTime(0.00001, now + d);
      s.stopTimer = setTimeout(() => destroyBgSession(s), (d + 0.05) * 1000);
    } else {
      destroyBgSession(s);
    }
  }

  async function startBg(fadeSec = 0.6) {
    stopBg(0.25);
    if (noiseType === 'none' || noiseVol <= 0.005) {
      scheduleAudioSleep(1500);
      return;
    }
    wakeAudio();
    if (!ac) return;

    const now = ac.currentTime;
    const base = BG_BASE_GAIN[noiseType] || 0;
    const wg = ac.createGain();
    const ug = ac.createGain();
    const fg = ac.createGain();
    const iw = 0.8 + Math.random() * 0.2;

    wg.gain.setValueAtTime(iw * iw, now);
    ug.gain.setValueAtTime(Math.max(0.00001, base * noiseVol), now);
    fg.gain.setValueAtTime(0.00001, now);
    fg.gain.linearRampToValueAtTime(1, now + Math.max(0.2, fadeSec));

    wg.connect(ug);
    ug.connect(fg);
    fg.connect(bgBusNode);
    syncBgWithMedia();

    const s = {
      type: noiseType,
      waveGain: wg,
      userGain: ug,
      fadeGain: fg,
      streamNode: null,
      nodes: [],
      stopping: false,
      waveEndTime: 0,
      waveLastLevel: iw,
      stopTimer: null
    };
    activeBg = s;
    scheduleWaveEnvelope(s);

    if (noiseType === 'brown' || noiseType === 'rain') {
      const ok = await ensureNoiseWorklet();
      if (activeBg !== s || s.stopping) {
        destroyBgSession(s);
        return;
      }
      const sn = ok
        ? new AudioWorkletNode(ac, 'flow-noise-processor', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { mode: noiseType }
          })
        : createFallbackStreamNode(noiseType);

      const hp = ac.createBiquadFilter();
      const lp = ac.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(noiseType === 'rain' ? 260 : 140, ac.currentTime);
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(noiseType === 'rain' ? 2400 : 950, ac.currentTime);

      sn.connect(hp);
      hp.connect(lp);
      lp.connect(wg);
      s.streamNode = sn;
      s.nodes.push(hp, lp);
    } else if (noiseType === 'drone') {
      [261.63, 392.0, 523.25].forEach((fr) => {
        const o = ac.createOscillator();
        o.type = 'sine';
        o.frequency.setValueAtTime(fr, now);
        o.connect(wg);
        o.start(now);
        s.nodes.push(o);
      });
    }
  }

  function previewBg(keepCheckFn) {
    startBg(0.4);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (!keepCheckFn || !keepCheckFn()) stopBg(0.45);
    }, 2500);
  }

  function stopSignalNodeList(list) {
    list.forEach(({ osc, gain }) => {
      try { osc.onended = null; } catch (e) {}
      try {
        if (ac) {
          const now = ac.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(Math.max(0.00001, gain.gain.value), now);
          gain.gain.linearRampToValueAtTime(0.000001, now + 0.03);
          osc.stop(now + 0.04);
        } else {
          osc.stop();
        }
      } catch (e) {}
      setTimeout(() => {
        try { osc.disconnect(); } catch (e) {}
        try { gain.disconnect(); } catch (e) {}
      }, 60);
    });
  }

  function clearManualSignal() {
    if (manualSignalNodes.length) {
      stopSignalNodeList(manualSignalNodes);
      manualSignalNodes = [];
    }
  }

  function clearScheduledSignal() {
    if (scheduledSignalNodes.length) {
      stopSignalNodeList(scheduledSignalNodes);
      scheduledSignalNodes = [];
    }
    scheduledDeadlineMs = 0;
  }

  function playSignal(delaySec = 0, sched = false) {
    if (!sched && previewTimer) stopBg(0.2);
    sched ? clearScheduledSignal() : clearManualSignal();
    if (signalVol <= 0) return;

    if (delaySec <= 0.05) {
      duckBg(1800, 0.14);
      window.FlowWorkspace?.emit('media:duck', { hold: 2200 });
      window.FlowMedia?.duck?.(2200);
      window.FlowRadio?.duck?.(2200);
    }

    wakeAudio();
    if (!ac) return;

    const bt = ac.currentTime + Math.max(0, delaySec);
    const sc = signalVol * signalVol;
    const cr = [];

    const trig = (fr, tp, off, amp, att, dur) => {
      const o = ac.createOscillator();
      const g = ac.createGain();
      const t = bt + off;
      const a = Math.max(0.05, att);
      const re = t + dur;

      o.type = tp;
      o.frequency.setValueAtTime(fr, t);
      g.gain.setValueAtTime(0.00001, t);
      g.gain.linearRampToValueAtTime(Math.max(0.0001, amp * sc), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, re);
      g.gain.linearRampToValueAtTime(0.000001, re + 0.04);

      o.connect(g);
      g.connect(signalBusNode);
      const en = { osc: o, gain: g };
      cr.push(en);

      o.onended = () => {
        if (sched) scheduledSignalNodes = scheduledSignalNodes.filter((x) => x !== en);
        else manualSignalNodes = manualSignalNodes.filter((x) => x !== en);
        try { o.disconnect(); } catch (e) {}
        try { g.disconnect(); } catch (e) {}
        if (!manualSignalNodes.length && !scheduledSignalNodes.length && !activeBg) {
          scheduleAudioSleep(1500);
        }
      };
      o.start(t);
      o.stop(re + 0.06);
    };

    if (signalType === 'gong') {
      [220, 277.18, 329.63, 440].forEach((f, i) => trig(f, 'sine', i * 0.14, 0.24, 0.08, 2.8));
    } else if (signalType === 'bowl') {
      [[174, 0.42, 5], [175.4, 0.28, 4.8], [478.5, 0.18, 3.4], [922, 0.08, 2]].forEach(
        ([f, a, d]) => trig(f, 'sine', 0, a, 0.18, d)
      );
    } else if (signalType === 'chime') {
      [659.25, 783.99, 987.77, 1318.5].forEach((f, i) => trig(f, 'sine', i * 0.2, 0.28, 0.05, 1.6));
    } else if (signalType === 'pulse') {
      [0, 0.36, 0.72].forEach((o) => trig(440, 'sine', o, 0.38, 0.05, 0.32));
    }

    if (sched) {
      scheduledSignalNodes = cr;
      scheduledDeadlineMs = Date.now() + Math.max(0, delaySec) * 1000;
    } else {
      manualSignalNodes = cr;
    }
  }

  function isDeadlineMatched(nowTs) {
    return scheduledDeadlineMs > 0 && Math.abs(nowTs - scheduledDeadlineMs) < 1200;
  }

  // --- 3. Журнал сессий дня ---
  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadLogs() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOG_KEY) || 'null');
      if (!raw || raw.date !== getTodayTag() || !Array.isArray(raw.items)) return [];
      return raw.items;
    } catch (e) {
      return [];
    }
  }

  let sessionLogs = loadLogs();
  const logContainers = new Set();

  function saveLogs() {
    try {
      localStorage.setItem(LOG_KEY, JSON.stringify({ date: getTodayTag(), items: sessionLogs.slice(0, 60) }));
    } catch (e) {}
  }

  function fmtDurShort(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m > 0 ? `${m}м ${r}с` : `${r}с`;
  }

  function renderAllLogs() {
    const totalWork = sessionLogs.reduce((acc, x) => acc + (Number(x.workSec) || 0), 0);
    const html = `
      <div class="fw-t-lhdr">
        <span>Журнал дня · Фокус: <strong>${Math.floor(totalWork / 60)} мин</strong></span>
        ${sessionLogs.length ? '<button type="button" class="fw-t-lclr" data-log-clr="1">Очистить</button>' : ''}
      </div>
      <div class="fw-t-llist">
        ${sessionLogs.length ? sessionLogs.map((it) => `
          <div class="fw-t-litem ${it.mode === 'pomodoro' ? 'pomo' : ''}">
            <span><span class="fw-t-ldot"></span>${it.mode === 'pomodoro' ? 'Помидоро' : 'Поток'} · ${it.tm}</span>
            <span>Работа: ${fmtDurShort(it.workSec)} · Отдых: ${fmtDurShort(it.restSec)}</span>
          </div>
        `).join('') : '<div style="font-size:11px;color:var(--muted);text-align:center;padding:6px 0">Завершённых сессий сегодня пока нет</div>'}
      </div>
    `;

    logContainers.forEach((box) => {
      box.innerHTML = html;
      const clr = box.querySelector('[data-log-clr]');
      if (clr) {
        clr.onclick = () => {
          sessionLogs = [];
          saveLogs();
          renderAllLogs();
        };
      }
    });
  }

  function addSessionEntry({ mode, workSec, restSec, restPending }) {
    const now = new Date();
    const tm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const id = 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    sessionLogs.unshift({
      id,
      mode,
      workSec: Math.max(0, workSec),
      restSec: Math.max(0, restSec),
      restPending: Boolean(restPending),
      tm
    });
    saveLogs();
    renderAllLogs();
    return id;
  }

  function updateSessionRest(id, restSec, restPending) {
    const item = sessionLogs.find((x) => x.id === id);
    if (!item) return;
    item.restSec = Math.max(0, restSec);
    item.restPending = Boolean(restPending);
    saveLogs();
    renderAllLogs();
  }

  function attachLogContainer(el) {
    if (!el) return;
    logContainers.add(el);
    renderAllLogs();
  }

  // --- 4. WakeLock, уведомления, вкладки и экспорт FlowTimerCore ---
  async function setWakeLock(enable) {
    if (!('wakeLock' in navigator)) return;
    try {
      if (enable && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!enable && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch (e) {}
  }

  function triggerVibe(pattern) {
    try { navigator.vibrate?.(pattern); } catch (e) {}
  }

  function sendNotif(lvl, title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const icon = lvl === 1 ? iconCache.rest : lvl === 2 ? iconCache.warn : iconCache.crit;
    try {
      const n = new Notification(title, { body, icon, tag: 'flow-anchor-' + lvl, renotify: true });
      n.onclick = () => { window.focus(); n.close(); };
    } catch (e) {}
  }

  function keepWave() {
    document.body.classList.remove('paused-anim', 'bg-sleep');
    if (activeBg) scheduleWaveEnvelope(activeBg);
  }

  function scheduleSleep(delayMs = 2000) {
    clearTimeout(sleepTimer);
    sleepTimer = setTimeout(() => {
      document.body.classList.add('paused-anim');
    }, delayMs);
  }

  function paintSlider(el, pct, color) {
    if (!el) return;
    el.style.setProperty(
      '--track-bg',
      `linear-gradient(to right,${color} 0%,${color} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`
    );
  }

  function formatTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function showSwitchConfirm(info, onConfirm) {
    if (!confirmModalEl) {
      confirmModalEl = document.createElement('div');
      confirmModalEl.className = 'pomo-modal-bg';
      confirmModalEl.addEventListener('click', (e) => {
        if (e.target === confirmModalEl) confirmModalEl.classList.remove('open');
      });
      document.body.appendChild(confirmModalEl);
    }
    confirmModalEl.innerHTML = `
      <div class="pomo-modal">
        <div class="pomo-modal-title">${info.title}</div>
        <div class="pomo-modal-desc">${info.desc}</div>
        <div class="pomo-modal-acts">
          <button type="button" class="fw-btn-warn" id="fwt-sw-ok">${info.okLabel || 'Перейти'}</button>
          <button type="button" class="fw-btn-sec" id="fwt-sw-cancel">Остаться</button>
        </div>
      </div>
    `;
    confirmModalEl.querySelector('#fwt-sw-cancel').onclick = () => confirmModalEl.classList.remove('open');
    confirmModalEl.querySelector('#fwt-sw-ok').onclick = () => {
      confirmModalEl.classList.remove('open');
      onConfirm();
    };
    confirmModalEl.classList.add('open');
  }

  function performSwitchMode(nextId) {
    if (!modes.has(nextId) || nextId === activeModeId) return;
    const prev = modes.get(activeModeId);
    prev?.onDeactivate?.();
    activeModeId = nextId;
    try { localStorage.setItem(MODE_KEY, activeModeId); } catch (e) {}
    renderTabs();
    modes.forEach((m, id) => {
      if (m.paneEl) m.paneEl.style.display = id === activeModeId ? 'flex' : 'none';
    });
    const cur = modes.get(activeModeId);
    cur?.onActivate?.();
    cur?.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
  }

  function switchMode(nextId) {
    if (!modes.has(nextId) || nextId === activeModeId) return;
    const prev = modes.get(activeModeId);
    const guard = prev?.canDeactivate?.();
    if (guard) {
      showSwitchConfirm(guard, () => performSwitchMode(nextId));
      return;
    }
    performSwitchMode(nextId);
  }

  function renderTabs() {
    if (!dom.tabs) return;
    const ordered = ['flow', 'pomodoro'].map((id) => modes.get(id)).filter(Boolean);
    dom.tabs.innerHTML = ordered.map((m) => `
      <button type="button" class="fw-t-tab ${m.id === activeModeId ? 'active' : ''}" data-tmode="${m.id}">
        ${m.label}
      </button>
    `).join('');
    dom.tabs.querySelectorAll('[data-tmode]').forEach((btn) => {
      btn.onclick = () => switchMode(btn.dataset.tmode);
    });
  }

  function mountModePane(def) {
    if (!dom.panes || def.mounted) return;
    def.mounted = true;
    const pane = document.createElement('div');
    pane.className = 'fw-t-pane';
    pane.style.display = def.id === activeModeId ? 'flex' : 'none';
    dom.panes.appendChild(pane);
    def.paneEl = pane;
    def.mount(pane, cardEl, footEl);
  }

  function registerMode(def) {
    if (!def || !def.id || typeof def.mount !== 'function') return;
    modes.set(def.id, def);
    if (!localStorage.getItem(MODE_KEY) && def.defaultActive) {
      activeModeId = def.id;
    }
    if (dom.panes) {
      mountModePane(def);
      renderTabs();
      if (def.id === activeModeId) {
        def.onActivate?.();
        def.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
      }
    }
  }

  function mount(container, card, foot) {
    cardEl = card;
    footEl = foot || null;
    container.innerHTML = `
      <div class="fw-t-shell">
        <div class="fw-t-tabs" data-role="tabs"></div>
        <div class="fw-t-panes" data-role="panes"></div>
      </div>
    `;
    dom.tabs = container.querySelector('[data-role="tabs"]');
    dom.panes = container.querySelector('[data-role="panes"]');

    modes.forEach(mountModePane);
    if (!modes.has(activeModeId) && modes.size > 0) {
      activeModeId = [...modes.keys()][0];
    }
    renderTabs();
    const cur = modes.get(activeModeId);
    cur?.onActivate?.();
    cur?.onResize?.(window.FlowWorkspace?.getWidgetMode?.('timer') || 'normal');
  }

  window.FlowWorkspace?.on('media:duck', (p) => duckBg(p?.hold || 2000, 0.16));

  document.addEventListener('visibilitychange', () => {
    const vis = document.visibilityState === 'visible';
    modes.get(activeModeId)?.onVisibility?.(vis);
  });

  window.addEventListener('pagehide', () => {
    modes.get(activeModeId)?.onPageHide?.();
  });

  document.addEventListener('pointerdown', () => {
    modes.get(activeModeId)?.onUnlockAudio?.();
  }, { once: true });

  window.FlowWorkspace?.registerWidget({
    id: 'timer',
    title: 'Таймер Потока и Помидоро',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 130,
    mount,
    onResize(mode) {
      modes.get(activeModeId)?.onResize?.(mode);
    }
  });

  window.FlowTimerCore = {
    registerMode,
    getActiveMode: () => activeModeId,
    getFooterElement: () => footEl,
    getNoise: () => noiseType,
    setNoise: (t) => { noiseType = t; },
    getSignal: () => signalType,
    setSignal: (t) => { signalType = t; },
    getNoiseVol: () => noiseVol,
    setNoiseVol: (v) => {
      noiseVol = Math.max(0, Math.min(1, v));
      if (activeBg && activeBg.userGain && ac) {
        activeBg.userGain.gain.setTargetAtTime(
          Math.max(0.00001, (BG_BASE_GAIN[activeBg.type] || 0) * noiseVol),
          ac.currentTime,
          0.04
        );
      }
    },
    getSignalVol: () => signalVol,
    setSignalVol: (v) => { signalVol = Math.max(0, Math.min(1, v)); },
    startBg,
    stopBg,
    previewBg,
    duckBg,
    syncBgWithMedia,
    playSignal,
    clearScheduledSignal,
    clearManualSignal,
    isDeadlineMatched,
    setWakeLock,
    wakeAudio,
    triggerVibe,
    sendNotif,
    setFavicon,
    keepWave,
    scheduleSleep,
    paintSlider,
    formatTime,
    addSessionEntry,
    updateSessionRest,
    attachLogContainer
  };
})();
