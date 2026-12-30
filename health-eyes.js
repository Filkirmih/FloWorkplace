(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v1';
  const PROC_W = 224;
  const PROC_H = 168;
  const LOW_BLINK_COOLDOWN_MS = 150000;
  const REST_20_20_20_MS = 20 * 60 * 1000;

  const EYE_IDX = {
    left: [33, 160, 158, 133, 153, 144],
    right: [362, 385, 387, 263, 373, 380]
  };

  const DEFAULT_PREFS = {
    deviceId: '',
    videoHidden: false,
    autoStart: true,
    calibratedOpen: 0.29,
    calibratedClosed: 0.21,
    thresholdOpen: 0.25,
    thresholdClosed: 0.19,
    soundOnAlert: true
  };

  let prefs = loadPrefs();
  let coreApi = null;

  let landmarker = null;
  let landmarkerInitPromise = null;
  let stream = null;
  let running = false;
  let starting = false;

  let videoEl = null;
  let canvasEl = null;
  let ctx = null;
  let timerWorker = null;

  let cvBusy = false;
  let cvActive = false;
  let cvIntervalMs = 80;
  let emaInferMs = 45;
  let lastAdaptAt = 0;

  let fpsTimestamps = [];
  let currentFps = 0;
  let currentEar = null;
  let currentLight = 'unknown';
  let currentLightText = '—';
  let currentStatus = 'idle';
  let currentStatusText = 'Камера выключена';
  let faceDetected = false;

  let blinkTimes = [];
  let totalBlinks = 0;
  let closedFrames = 0;
  let wasClosed = false;
  let sessionStartTs = 0;
  let lastLowBlinkAlertTs = 0;
  let lastRestAlertTs = 0;

  let calibrating = false;
  let calibSamples = [];
  let calibStartTs = 0;
  const CALIB_DURATION_MS = 3000;

  let frameCounter = 0;
  let lastUiRender = 0;
  let lastDeviceList = [];
  let keepAliveCtx = null;
  let keepAliveOsc = null;
  let keepAliveGain = null;
  let hiddenCheckTimer = null;

  let dom = {};

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return { ...DEFAULT_PREFS };
      return {
        deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
        videoHidden: raw.videoHidden === true,
        autoStart: raw.autoStart !== false,
        calibratedOpen: clampNum(raw.calibratedOpen, 0.15, 0.5, DEFAULT_PREFS.calibratedOpen),
        calibratedClosed: clampNum(raw.calibratedClosed, 0.1, 0.35, DEFAULT_PREFS.calibratedClosed),
        thresholdOpen: clampNum(raw.thresholdOpen, 0.15, 0.45, DEFAULT_PREFS.thresholdOpen),
        thresholdClosed: clampNum(raw.thresholdClosed, 0.08, 0.3, DEFAULT_PREFS.thresholdClosed),
        soundOnAlert: raw.soundOnAlert !== false
      };
    } catch (e) {
      return { ...DEFAULT_PREFS };
    }
  }

  function clampNum(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
  }

  function injectStyles() {
    if (document.getElementById('fw-eyes-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-eyes-styles';
    st.textContent = [
      '.fw-e-card{background:rgba(10,14,22,.44);border:1px solid var(--brd);border-radius:14px;padding:10px;display:flex;flex-direction:column;gap:8px}',
      '.fw-e-top{display:flex;align-items:flex-start;gap:10px}',
      '.fw-e-video-wrap{width:118px;height:88px;border-radius:10px;overflow:hidden;background:#080b11;border:1px solid var(--brd);flex-shrink:0;position:relative}',
      '.fw-e-video-wrap.hidden-video{display:none}',
      '.fw-e-video{width:100%;height:100%;object-fit:cover;transform:scaleX(-1)}',
      '.fw-e-video-placeholder{position:absolute;inset:0;display:none;align-items:center;justify-content:center;font-size:10px;color:var(--muted);text-align:center;padding:4px}',
      '.fw-e-video-wrap.no-cam .fw-e-video-placeholder{display:flex}',
      '.fw-e-center{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}',
      '.fw-e-status{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:8px;font-size:11px;font-weight:600;width:fit-content;background:rgba(104,184,142,.16);border:1px solid rgba(104,184,142,.42);color:#b9f0d1}',
      '.fw-e-status.closed{background:rgba(229,192,91,.16);border-color:rgba(229,192,91,.45);color:#f6e2a7}',
      '.fw-e-status.warn{background:rgba(239,107,107,.16);border-color:rgba(239,107,107,.45);color:#f6b8b8}',
      '.fw-e-status.idle{background:rgba(255,255,255,.06);border-color:var(--brd);color:var(--muted)}',
      '.fw-e-btns{display:flex;flex-wrap:wrap;gap:5px}',
      '.fw-e-btn{height:26px;padding:0 9px;border-radius:9px;font-size:11px;font-weight:600;display:inline-flex;align-items:center;gap:4px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--text)}',
      '.fw-e-btn.stop{background:rgba(104,184,142,.18);border-color:rgba(104,184,142,.5);color:#c9f3dc}',
      '.fw-e-btn.run{background:rgba(91,155,213,.2);border-color:rgba(91,155,213,.55);color:#d7e9fb}',
      '.fw-e-btn.calib{background:rgba(229,192,91,.14);border-color:rgba(229,192,91,.45);color:#f5e5b8}',
      '.fw-e-metrics{font-size:10.5px;color:var(--muted);white-space:nowrap;display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex-shrink:0}',
      '.fw-e-metrics-main{font-variant-numeric:tabular-nums;font-weight:600;color:#c7d0de}',
      '.fw-e-metrics-sub{font-variant-numeric:tabular-nums;font-size:10px;opacity:.85}',
      '.fw-e-bar{height:3px;border-radius:3px;background:rgba(255,255,255,.07);overflow:hidden}',
      '.fw-e-bar-fill{height:100%;background:linear-gradient(90deg,#68b88e,#5b9bd5);transition:width .2s}',
      '.fw-e-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--muted);flex-wrap:wrap}',
      '.fw-e-select{height:25px;border-radius:8px;background:rgba(10,14,22,.6);border:1px solid var(--brd);color:var(--text);font-size:10.5px;padding:0 6px;max-width:150px}',
      '.fw-e-check{display:inline-flex;align-items:center;gap:4px;cursor:pointer}'
    ].join('');
    document.head.appendChild(st);
  }

  function getCore() {
    return coreApi || window.FlowHealthCore || null;
  }

  function dist2D(a, b) {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.hypot(dx, dy);
  }

  function calcSingleEAR(pts, lm) {
    const p1 = lm[pts[0]], p2 = lm[pts[1]], p3 = lm[pts[2]];
    const p4 = lm[pts[3]], p5 = lm[pts[4]], p6 = lm[pts[5]];
    if (!p1 || !p2 || !p3 || !p4 || !p5 || !p6) return null;
    const v1 = dist2D(p2, p6);
    const v2 = dist2D(p3, p5);
    const h = dist2D(p1, p4);
    if (h < 1e-6) return null;
    return (v1 + v2) / (2 * h);
  }

  function calcEAR(lm) {
    const l = calcSingleEAR(EYE_IDX.left, lm);
    const r = calcSingleEAR(EYE_IDX.right, lm);
    if (l == null && r == null) return null;
    if (l == null) return r;
    if (r == null) return l;
    return (l + r) / 2;
  }

  function classifyLight(luma) {
    if (luma >= 95) return { key: 'bright', text: 'Светло', icon: '☀' };
    if (luma >= 45) return { key: 'medium', text: 'Средне', icon: '⛅' };
    return { key: 'dark', text: 'Темно', icon: '🌙' };
  }

  function createTimerWorker() {
    if (timerWorker) return timerWorker;
    const src = `
      let cvId = null;
      self.onmessage = function(e) {
        const d = e.data || {};
        if (d.cmd === 'cv_start') {
          if (cvId) clearInterval(cvId);
          cvId = setInterval(function() { self.postMessage({ type: 'cv_tick' }); }, d.ms || 80);
        } else if (d.cmd === 'cv_stop') {
          if (cvId) { clearInterval(cvId); cvId = null; }
        } else if (d.cmd === 'cv_set_interval') {
          if (cvId) {
            clearInterval(cvId);
            cvId = setInterval(function() { self.postMessage({ type: 'cv_tick' }); }, d.ms || 80);
          }
        }
      };
    `;
    const blob = new Blob([src], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    timerWorker = new Worker(url);
    timerWorker.onmessage = onWorkerMessage;
    return timerWorker;
  }

  function startWorkerTicks() {
    const w = createTimerWorker();
    w.postMessage({ cmd: 'cv_start', ms: cvIntervalMs });
  }

  function stopWorkerTicks() {
    if (timerWorker) {
      timerWorker.postMessage({ cmd: 'cv_stop' });
    }
  }

  function setWorkerInterval(ms) {
    const clamped = Math.max(70, Math.min(200, Math.round(ms)));
    if (clamped === cvIntervalMs) return;
    cvIntervalMs = clamped;
    if (timerWorker) {
      timerWorker.postMessage({ cmd: 'cv_set_interval', ms: cvIntervalMs });
    }
  }

  function startKeepAlive() {
    if (keepAliveCtx) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      keepAliveCtx = new AudioCtx();
      keepAliveGain = keepAliveCtx.createGain();
      keepAliveGain.gain.value = 0.0001;
      keepAliveOsc = keepAliveCtx.createOscillator();
      keepAliveOsc.frequency.value = 1;
      keepAliveOsc.connect(keepAliveGain).connect(keepAliveCtx.destination);
      keepAliveOsc.start();
      if (keepAliveCtx.state === 'suspended') {
        keepAliveCtx.resume().catch(() => {});
      }
    } catch (e) {
      keepAliveCtx = null;
    }
  }

  function stopKeepAlive() {
    try {
      if (keepAliveOsc) { keepAliveOsc.stop(); keepAliveOsc.disconnect(); }
      if (keepAliveGain) keepAliveGain.disconnect();
      if (keepAliveCtx) keepAliveCtx.close();
    } catch (e) {}
    keepAliveCtx = null;
    keepAliveOsc = null;
    keepAliveGain = null;
  }

  async function initLandmarker() {
    if (landmarker) return landmarker;
    if (landmarkerInitPromise) return landmarkerInitPromise;

    landmarkerInitPromise = (async () => {
      let FaceLandmarker = window.FaceLandmarker;
      let FilesetResolver = window.FilesetResolver;

      if (!FaceLandmarker || !FilesetResolver) {
        try {
          const mod = await import('./vendor/mediapipe/vision_bundle.mjs');
          FaceLandmarker = mod.FaceLandmarker || FaceLandmarker;
          FilesetResolver = mod.FilesetResolver || FilesetResolver;
        } catch (e1) {
          try {
            const mod2 = await import('./vendor/mediapipe/vision_bundle.js');
            FaceLandmarker = mod2.FaceLandmarker || FaceLandmarker;
            FilesetResolver = mod2.FilesetResolver || FilesetResolver;
          } catch (e2) {}
        }
      }

      if (!FaceLandmarker || !FilesetResolver) {
        throw new Error('MediaPipe FaceLandmarker не загружен (проверьте vendor/mediapipe)');
      }

      const fileset = await FilesetResolver.forVisionTasks('./vendor/mediapipe/wasm');
      const optsBase = {
        modelAssetPath: './vendor/mediapipe/face_landmarker.task',
        delegate: 'GPU'
      };
      const baseOpts = {
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false
      };

      try {
        landmarker = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: optsBase,
          ...baseOpts
        });
      } catch (gpuErr) {
        landmarker = await FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { ...optsBase, delegate: 'CPU' },
          ...baseOpts
        });
      }

      return landmarker;
    })();

    try {
      return await landmarkerInitPromise;
    } catch (err) {
      landmarkerInitPromise = null;
      throw err;
    }
  }
    async function enumerateCameras() {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return [];
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter(d => d.kind === 'videoinput');
    } catch (e) {
      return [];
    }
  }

  function pickDevice(devices) {
    if (!devices.length) return null;
    if (prefs.deviceId) {
      const found = devices.find(d => d.deviceId === prefs.deviceId);
      if (found) return found;
    }
    return devices[0];
  }

  async function startCamera() {
    if (running || starting) return;
    starting = true;
    currentStatus = 'init';
    currentStatusText = 'Запуск...';
    scheduleUiRender(true);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Браузер не поддерживает getUserMedia');
      }

      const devices = await enumerateCameras();
      lastDeviceList = devices;
      const dev = pickDevice(devices);

      const videoConstraints = {
        width: { ideal: 320 },
        height: { ideal: 240 },
        frameRate: { ideal: 15, max: 15 }
      };
      if (dev && dev.deviceId) {
        videoConstraints.deviceId = { exact: dev.deviceId };
        prefs.deviceId = dev.deviceId;
        savePrefs();
      }

      stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false
      });

      if (!videoEl) throw new Error('Видеоэлемент не создан');

      videoEl.srcObject = stream;
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      try {
        await videoEl.play();
      } catch (e) {}

      if (dom.videoWrap) dom.videoWrap.classList.remove('no-cam');

      await initLandmarker();

      running = true;
      cvActive = true;
      cvBusy = false;
      sessionStartTs = Date.now();
      lastRestAlertTs = Date.now();
      blinkTimes = [];
      closedFrames = 0;
      wasClosed = false;
      fpsTimestamps = [];
      currentEar = null;
      faceDetected = false;

      startKeepAlive();
      startWorkerTicks();

      currentStatus = 'open';
      currentStatusText = 'Глаза открыты';
      if (getCore()?.setTabAlert) getCore().setTabAlert('eyes', false);
    } catch (err) {
      console.error('[eyes] startCamera error:', err);
      currentStatus = 'error';
      currentStatusText = 'Ошибка камеры';
      if (dom.videoWrap) dom.videoWrap.classList.add('no-cam');
      cleanupStream();
    } finally {
      starting = false;
      scheduleUiRender(true);
    }
  }

  function cleanupStream() {
    try {
      if (stream) {
        stream.getTracks().forEach(t => { try { t.stop(); } catch (e) {} });
      }
    } catch (e) {}
    stream = null;
    if (videoEl) {
      try { videoEl.pause(); } catch (e) {}
      try { videoEl.srcObject = null; } catch (e) {}
    }
  }

  function stopCamera() {
    if (!running && !stream) return;
    running = false;
    cvActive = false;
    cvBusy = false;
    stopWorkerTicks();
    stopKeepAlive();
    cleanupStream();

    if (landmarker && typeof landmarker.close === 'function') {
      try { landmarker.close(); } catch (e) {}
    }
    landmarker = null;
    landmarkerInitPromise = null;

    currentStatus = 'idle';
    currentStatusText = 'Камера выключена';
    currentEar = null;
    currentFps = 0;
    faceDetected = false;
    if (dom.videoWrap) dom.videoWrap.classList.add('no-cam');
    scheduleUiRender(true);
  }

  function onWorkerMessage(e) {
    if (!e.data || e.data.type !== 'cv_tick') return;
    if (!running || !cvActive) return;
    if (cvBusy) return;
    cvBusy = true;
    try {
      processFrameOnce();
    } catch (err) {
      console.warn('[eyes] frame error:', err);
    } finally {
      cvBusy = false;
    }
  }

  function processFrameOnce() {
    if (!videoEl || !canvasEl || !ctx || !landmarker) return;
    if (videoEl.readyState < 2 || videoEl.videoWidth === 0) return;

    const now = performance.now();

    ctx.drawImage(videoEl, 0, 0, PROC_W, PROC_H);
    frameCounter++;

    if (frameCounter % 5 === 0) {
      try {
        const img = ctx.getImageData(0, 0, 16, 12).data;
        let sum = 0;
        for (let i = 0; i < img.length; i += 4) {
          sum += 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
        }
        const avg = sum / (img.length / 4);
        const l = classifyLight(avg);
        currentLight = l.key;
        currentLightText = `${l.icon} ${l.text}`;
      } catch (e) {}
    }

    const t0 = performance.now();
    let result = null;
    try {
      result = landmarker.detectForVideo(canvasEl, now);
    } catch (e) {
      console.warn('[eyes] detectForVideo error:', e);
      return;
    }
    const inferMs = performance.now() - t0;

    emaInferMs = emaInferMs * 0.8 + inferMs * 0.2;
    if (now - lastAdaptAt > 2000) {
      lastAdaptAt = now;
      const target = Math.max(75, Math.round(emaInferMs + 25));
      setWorkerInterval(target);
    }

    fpsTimestamps.push(now);
    while (fpsTimestamps.length && fpsTimestamps[0] < now - 3000) {
      fpsTimestamps.shift();
    }
    currentFps = Math.round(fpsTimestamps.length / 3);

    const lm = result?.faceLandmarks?.[0];
    if (!lm || lm.length < 400) {
      faceDetected = false;
      currentEar = null;
      currentStatus = 'no-face';
      currentStatusText = 'Лицо не найдено';
      closedFrames = 0;
      wasClosed = false;
      scheduleUiRender();
      return;
    }

    faceDetected = true;
    const ear = calcEAR(lm);
    if (ear == null) return;
    currentEar = ear;

    if (calibrating) {
      calibSamples.push(ear);
      const elapsed = Date.now() - calibStartTs;
      currentStatus = 'calib';
      currentStatusText = `Калибровка ${Math.max(0, (CALIB_DURATION_MS - elapsed) / 1000).toFixed(1)}с`;
      if (elapsed >= CALIB_DURATION_MS) {
        finishCalibration();
      }
      scheduleUiRender();
      return;
    }

    const closedTh = prefs.thresholdClosed;
    const openTh = prefs.thresholdOpen;

    if (ear < closedTh) {
      closedFrames++;
      if (!wasClosed) wasClosed = true;
      currentStatus = 'closed';
      currentStatusText = 'Глаза закрыты';
    } else {
      if (wasClosed && ear > openTh && closedFrames >= 1) {
        registerBlink();
      }
      if (ear > openTh) {
        wasClosed = false;
        closedFrames = 0;
      }
      currentStatus = 'open';
      currentStatusText = 'Глаза открыты';
    }

    checkAlerts();
    scheduleUiRender();
  }

  function registerBlink() {
    const now = Date.now();
    totalBlinks++;
    blinkTimes.push(now);
    while (blinkTimes.length && blinkTimes[0] < now - 60000) {
      blinkTimes.shift();
    }
    if (getCore()?.setTabAlert) {
      getCore().setTabAlert('eyes', false);
    }
  }

  function getBlinkRatePerMin() {
    const now = Date.now();
    while (blinkTimes.length && blinkTimes[0] < now - 60000) {
      blinkTimes.shift();
    }
    return blinkTimes.length;
  }

  function checkAlerts() {
    const now = Date.now();
    const core = getCore();

    if (now - sessionStartTs > 120000) {
      const rate = getBlinkRatePerMin();
      if (rate < 8 && now - lastLowBlinkAlertTs > LOW_BLINK_COOLDOWN_MS) {
        lastLowBlinkAlertTs = now;
        if (core?.setTabAlert) core.setTabAlert('eyes', true);
        if (core?.notify) {
          core.notify({
            tabId: 'eyes',
            title: 'Пора моргнуть!',
            body: `Частота моргания низкая (${rate}/мин). Сделайте 5 медленных морганий и посмотрите вдаль.`,
            accent: '#68b88e',
            bg: '#10261d',
            tagLabel: 'ЗАБОТА О ЗРЕНИИ'
          });
        }
      }
    }

    if (now - lastRestAlertTs > REST_20_20_20_MS) {
      lastRestAlertTs = now;
      if (core?.setTabAlert) core.setTabAlert('eyes', true);
      if (core?.notify) {
        core.notify({
          tabId: 'eyes',
          title: 'Правило 20-20-20',
          body: 'Посмотрите 20 секунд на объект в 6 метрах от вас, чтобы дать глазам отдых.',
          accent: '#68b88e',
          bg: '#10261d',
          tagLabel: 'ЗАБОТА О ЗРЕНИИ'
        });
      }
    }
  }

  function startCalibration() {
    if (!running) return;
    calibrating = true;
    calibSamples = [];
    calibStartTs = Date.now();
    currentStatus = 'calib';
    currentStatusText = 'Калибровка...';
    scheduleUiRender(true);
  }

  function finishCalibration() {
    calibrating = false;
    if (calibSamples.length >= 5) {
      const sorted = [...calibSamples].sort((a, b) => a - b);
      const cut = Math.max(1, Math.floor(sorted.length * 0.25));
      const trimmed = sorted.slice(cut, sorted.length - Math.floor(sorted.length * 0.1));
      const mean = trimmed.reduce((s, v) => s + v, 0) / Math.max(1, trimmed.length);
      prefs.calibratedOpen = Number(mean.toFixed(3));
      prefs.calibratedClosed = Number(Math.max(0.12, mean * 0.72).toFixed(3));
      prefs.thresholdOpen = Number(Math.max(0.14, mean * 0.86).toFixed(3));
      prefs.thresholdClosed = Number(Math.max(0.1, mean * 0.68).toFixed(3));
      savePrefs();
      currentStatusText = 'Калибровка завершена';
    } else {
      currentStatusText = 'Калибровка: мало данных';
    }
    calibSamples = [];
    scheduleUiRender(true);
  }

  function scheduleUiRender(force) {
    const now = performance.now();
    if (!force && now - lastUiRender < 250) return;
    lastUiRender = now;
    renderUi();
  }

  function renderUi() {
    if (!dom.root) return;

    if (dom.statusPill) {
      dom.statusPill.className = 'fw-e-status ' +
        (currentStatus === 'open' ? '' :
         currentStatus === 'closed' || currentStatus === 'calib' ? 'closed' :
         currentStatus === 'no-face' || currentStatus === 'error' ? 'warn' : 'idle');
      dom.statusPill.textContent = currentStatusText;
    }

    if (dom.metricsMain) {
      const earTxt = currentEar != null ? currentEar.toFixed(2) : '—';
      dom.metricsMain.textContent = `EAR: ${earTxt} · ${currentLightText} · ${currentFps} FPS`;
    }

    if (dom.metricsSub) {
      const rate = getBlinkRatePerMin();
      dom.metricsSub.textContent = `Морганий: ${rate}/мин · Всего: ${totalBlinks}`;
    }

    if (dom.stopBtn) {
      dom.stopBtn.textContent = running ? '■ Остановить' : '▶ Запустить';
      dom.stopBtn.className = 'fw-e-btn ' + (running ? 'stop' : 'run');
    }

    if (dom.hideBtn) {
      dom.hideBtn.textContent = prefs.videoHidden ? '👁 Показать видео' : '👁 Скрыть видео';
    }

    if (dom.calibBtn) {
      dom.calibBtn.disabled = !running || calibrating;
      dom.calibBtn.style.opacity = (!running || calibrating) ? '0.5' : '1';
      dom.calibBtn.textContent = calibrating ? '🎯 Идёт...' : '🎯 Калибровка';
    }

    if (dom.videoWrap) {
      dom.videoWrap.classList.toggle('hidden-video', prefs.videoHidden);
      dom.videoWrap.classList.toggle('no-cam', !running);
    }

    if (dom.autoStartChk) dom.autoStartChk.checked = prefs.autoStart;

    if (dom.rateBar) {
      const rate = getBlinkRatePerMin();
      const pct = Math.min(100, Math.round((rate / 20) * 100));
      dom.rateBar.style.width = pct + '%';
    }

    const core = getCore();
    if (core?.setTabSub) {
      if (running) {
        const rate = getBlinkRatePerMin();
        core.setTabSub('eyes', `${rate} морг/мин`);
      } else {
        core.setTabSub('eyes', 'Выкл');
      }
    }
  }

  async function refreshDeviceSelect() {
    if (!dom.deviceSelect) return;
    const devices = await enumerateCameras();
    lastDeviceList = devices;
    if (!devices.length) {
      dom.deviceSelect.innerHTML = '<option value="">Камера не найдена</option>';
      return;
    }
    dom.deviceSelect.innerHTML = devices.map((d, idx) => {
      const label = d.label || `Камера ${idx + 1}`;
      const sel = d.deviceId === prefs.deviceId ? 'selected' : '';
      return `<option value="${d.deviceId}" ${sel}>${label}</option>`;
    }).join('');
  }

  function mountEyesPane(pane, core) {
    coreApi = core || window.FlowHealthCore || null;
    injectStyles();

    pane.innerHTML = `
      <div class="fw-e-card" data-role="root">
        <div class="fw-e-top">
          <div class="fw-e-video-wrap no-cam" data-role="video-wrap">
            <video class="fw-e-video" data-role="video" playsinline muted autoplay></video>
            <div class="fw-e-video-placeholder">Камера<br>выключена</div>
          </div>
          <div class="fw-e-center">
            <div class="fw-e-status idle" data-role="status">Камера выключена</div>
            <div class="fw-e-btns">
              <button class="fw-e-btn run" data-role="toggle-run">▶ Запустить</button>
              <button class="fw-e-btn" data-role="toggle-hide">👁 Скрыть видео</button>
              <button class="fw-e-btn calib" data-role="calibrate">🎯 Калибровка</button>
            </div>
          </div>
          <div class="fw-e-metrics">
            <div class="fw-e-metrics-main" data-role="metrics-main">EAR: — · — · 0 FPS</div>
            <div class="fw-e-metrics-sub" data-role="metrics-sub">Морганий: 0/мин · Всего: 0</div>
          </div>
        </div>
        <div class="fw-e-bar"><div class="fw-e-bar-fill" data-role="rate-bar" style="width:0%"></div></div>
        <div class="fw-e-footer">
          <select class="fw-e-select" data-role="device-select"></select>
          <label class="fw-e-check">
            <input type="checkbox" data-role="autostart-chk">
            Автозапуск
          </label>
        </div>
      </div>
    `;

    dom = {
      root: pane.querySelector('[data-role="root"]'),
      videoWrap: pane.querySelector('[data-role="video-wrap"]'),
      video: pane.querySelector('[data-role="video"]'),
      statusPill: pane.querySelector('[data-role="status"]'),
      stopBtn: pane.querySelector('[data-role="toggle-run"]'),
      hideBtn: pane.querySelector('[data-role="toggle-hide"]'),
      calibBtn: pane.querySelector('[data-role="calibrate"]'),
      metricsMain: pane.querySelector('[data-role="metrics-main"]'),
      metricsSub: pane.querySelector('[data-role="metrics-sub"]'),
      rateBar: pane.querySelector('[data-role="rate-bar"]'),
      deviceSelect: pane.querySelector('[data-role="device-select"]'),
      autoStartChk: pane.querySelector('[data-role="autostart-chk"]')
    };

    videoEl = dom.video;
    canvasEl = document.createElement('canvas');
    canvasEl.width = PROC_W;
    canvasEl.height = PROC_H;
    ctx = canvasEl.getContext('2d', { willReadFrequently: true });

    dom.stopBtn.onclick = () => {
      if (running) {
        stopCamera();
      } else {
        startCamera();
      }
    };

    dom.hideBtn.onclick = () => {
      prefs.videoHidden = !prefs.videoHidden;
      savePrefs();
      renderUi();
    };

    dom.calibBtn.onclick = () => {
      if (!running) return;
      startCalibration();
    };

    dom.autoStartChk.onchange = () => {
      prefs.autoStart = dom.autoStartChk.checked;
      savePrefs();
    };

    dom.deviceSelect.onchange = async () => {
      const id = dom.deviceSelect.value;
      if (!id) return;
      prefs.deviceId = id;
      savePrefs();
      if (running) {
        stopCamera();
        setTimeout(() => startCamera(), 250);
      }
    };

    refreshDeviceSelect();
    renderUi();

    if (prefs.autoStart) {
      setTimeout(() => {
        if (!running && !starting) startCamera();
      }, 350);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!running) return;
    if (!document.hidden && videoEl) {
      videoEl.play().catch(() => {});
    }
    if (keepAliveCtx && keepAliveCtx.state === 'suspended') {
      keepAliveCtx.resume().catch(() => {});
    }
  });

  function registerWithCore(attempt = 0) {
    const core = window.FlowHealthCore;
    if (core && typeof core.registerTab === 'function') {
      core.registerTab({
        id: 'eyes',
        icon: '👁 ',
        label: 'Глаза',
        defaultSub: prefs.autoStart ? 'Автозапуск' : 'Выкл',
        mount: (pane, api) => mountEyesPane(pane, api),
        onActivate: () => {
          if (dom.root) scheduleUiRender(true);
        }
      });
      return true;
    }
    if (attempt < 30) {
      setTimeout(() => registerWithCore(attempt + 1), 100);
    } else {
      console.warn('[eyes] FlowHealthCore не найден при регистрации вкладки');
    }
    return false;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => registerWithCore(), { once: true });
  } else {
    registerWithCore();
  }

  if (!hiddenCheckTimer) {
    hiddenCheckTimer = setInterval(() => {
      if (running && document.hidden && videoEl && videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }, 5000);
  }

  window.addEventListener('beforeunload', () => {
    stopCamera();
  });

  window.FlowEyes = {
    start: startCamera,
    stop: stopCamera,
    calibrate: startCalibration,
    getStats: () => ({
      running,
      ear: currentEar,
      fps: currentFps,
      blinksPerMin: getBlinkRatePerMin(),
      totalBlinks,
      emaInferMs: Math.round(emaInferMs)
    })
  };
})();
