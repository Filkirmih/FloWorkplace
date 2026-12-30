/**
 * Модуль заботы о зрении «Глаза 20-20-20 + CV-трекер моргания» (health-eyes.js) — Часть 1/4
 * Гибридный детектор: 16 точек контура на глаз + MediaPipe Blendshapes + трекинг по одному видимому глазу
 * + адаптивный регулятор FPS (цель: стабильные 10 FPS на любом железе) + визуальный оверлей точек.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v2';
  const MODEL_LOCAL_PATH = './models/face_landmarker.task';
  const MEDIAPIPE_ESM_URL = './vendor/mediapipe/vision_bundle.mjs';
  const MEDIAPIPE_WASM_URL = './vendor/mediapipe/wasm';
  const MEDIAPIPE_CDN_WASM = 'https://' + 'cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';

  // Все 16 точек контура каждого глаза: 2 уголка + 7 вертикальных пар (верхнее веко — нижнее веко)
  const LEFT_EYE = {
    left: 33,
    right: 133,
    pairs: [
      [246, 7],
      [161, 163],
      [160, 144],
      [159, 145],
      [158, 153],
      [157, 154],
      [173, 155]
    ]
  };

  const RIGHT_EYE = {
    left: 362,
    right: 263,
    pairs: [
      [398, 382],
      [384, 381],
      [385, 380],
      [386, 374],
      [387, 373],
      [388, 390],
      [466, 249]
    ]
  };

  // Профили адаптивного регулятора производительности (уровни 0..4, цель: ~10 FPS)
    const QUALITY_PROFILES = [
    { level: 0, label: 'Макс',    w: 320, h: 240, useBs: true,  gamma: true,  lumaEvery: 25, overlay: true },
    { level: 1, label: 'Высок',   w: 288, h: 216, useBs: true,  gamma: true,  lumaEvery: 40, overlay: true },
    { level: 2, label: 'Баланс',  w: 256, h: 192, useBs: true,  gamma: false, lumaEvery: 60, overlay: true },
    { level: 3, label: 'Лёгкий',  w: 224, h: 168, useBs: true,  gamma: false, lumaEvery: 90, overlay: true },
    { level: 4, label: 'Эконом',  w: 192, h: 144, useBs: true,  gamma: false, lumaEvery: 120, overlay: true }
  ];

  const TARGET_FPS = 10;
  const TARGET_INTERVAL_MS = 100; // 1000 / 10 FPS

  const EXERCISES = [
    {
      id: 'pursuit',
      label: 'Слежение',
      title: 'Плавное слежение (Smooth Pursuit)',
      durationSec: 25,
      desc: 'Не поворачивая голову, плавно ведите взгляд за сферой по непредсказуемой траектории с переменной скоростью.'
    },
    {
      id: 'eight',
      label: 'Восьмёрка ∞',
      title: 'Плавная восьмёрка по всему экрану',
      durationSec: 30,
      desc: 'Не поворачивая голову, плавно ведите взглядом за сферой по траектории бесконечности.'
    },
    {
      id: 'focus',
      label: 'Вдаль — вблизь',
      title: 'Глубокий 3D-фокус (Близко — Далеко)',
      durationSec: 30,
      desc: 'Следите за уходящей вдаль и приближающейся сферой в 3D-перспективе для тренировки аккомодации.'
    },
    {
      id: 'palming',
      label: 'Палминг',
      title: 'Палминг (глубокий отдых в темноте)',
      durationSec: 30,
      desc: 'Разогрейте ладони и мягко прикройте закрытые глаза без давления. Расслабьте веки.'
    }
  ];

  // --- 1. Состояние и персистентность ---
  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const def = {
      date: getTodayKey(),
      selectedDeviceId: '',
      earThreshold: 0.25,
      sensitivity: 0.91, // Новый параметр: 0.80 (строже) ... 0.96 (очень чувствительно)
      minBlinkFrames: 1,
      blinkAlertMode: 'auto',
      targetBlinkBpm: 12,
      personalBaselineBpm: 0,
      personalSamplesCount: 0,
      showPreview: true,
      autoStartExercise: true,
      qualityLevel: 1,
      totalBlinks: 0,
      breaksCompleted: 0,
      minuteHistory: []
    };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return def;
      const isToday = raw.date === getTodayKey();
      return {
        ...def,
        selectedDeviceId: typeof raw.selectedDeviceId === 'string' ? raw.selectedDeviceId : '',
        earThreshold: Number.isFinite(raw.earThreshold) ? Math.min(0.35, Math.max(0.15, raw.earThreshold)) : 0.25,
        sensitivity: Number.isFinite(raw.sensitivity) ? Math.min(0.96, Math.max(0.80, raw.sensitivity)) : 0.91,
        minBlinkFrames: 1,
        blinkAlertMode: raw.blinkAlertMode === 'fixed' ? 'fixed' : 'auto',
        targetBlinkBpm: Number.isFinite(raw.targetBlinkBpm) ? Math.min(25, Math.max(6, Math.round(raw.targetBlinkBpm))) : 12,
        personalBaselineBpm: Number.isFinite(raw.personalBaselineBpm) ? Math.max(0, raw.personalBaselineBpm) : 0,
        personalSamplesCount: Number.isFinite(raw.personalSamplesCount) ? Math.max(0, Math.round(raw.personalSamplesCount)) : 0,
        showPreview: raw.showPreview !== false,
        autoStartExercise: raw.autoStartExercise !== false,
        qualityLevel: Number.isFinite(raw.qualityLevel) ? Math.min(4, Math.max(0, Math.round(raw.qualityLevel))) : 1,
        totalBlinks: isToday ? (Number(raw.totalBlinks) || 0) : 0,
        breaksCompleted: isToday ? (Number(raw.breaksCompleted) || 0) : 0,
        minuteHistory: isToday && Array.isArray(raw.minuteHistory) ? raw.minuteHistory.slice(-45) : []
      };
    } catch (e) {
      return def;
    }
  }

  let state = loadState();
  let saveTimer = 0;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        state.date = getTodayKey();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (e) {}
    }, 300);
  }

  function getActiveBlinkThreshold() {
    if (state.blinkAlertMode === 'auto' && state.personalSamplesCount >= 2 && state.personalBaselineBpm >= 8) {
      return Math.max(5, Math.round(state.personalBaselineBpm * 0.72));
    }
    return state.targetBlinkBpm;
  }

  function getQualityProfile() {
    return QUALITY_PROFILES[state.qualityLevel] || QUALITY_PROFILES[1];
  }

  // --- 2. Web Worker: таймер 20-20-20 + фоновый CV-тикер (строго 10 FPS = 100 мс) ---
  const WORK_INTERVAL_SEC = 20 * 60;
  const BREAK_DURATION_SEC = 20;

  let timerWorker = null;
  let workerBlobUrl = '';
  let workRemainingSec = WORK_INTERVAL_SEC;
  let breakRemainingSec = BREAK_DURATION_SEC;
  let timerPhase = 'work';
  let escalationElapsedSec = 0;
  let escalationStage = 0;
  let wasHiddenAtBreak = false;
  let lastLowBlinkAlertTs = 0;

  function createTimerWorker() {
    if (timerWorker) return;
    const workerCode = `
      let secId = null;
      let cvId = null;
      self.onmessage = function(e) {
        const cmd = e.data && e.data.cmd;
        if (cmd === 'start') {
          if (secId) clearInterval(secId);
          secId = setInterval(() => { self.postMessage({ type: 'tick', now: Date.now() }); }, 1000);
        } else if (cmd === 'cv_start') {
          if (cvId) clearInterval(cvId);
          cvId = setInterval(() => { self.postMessage({ type: 'cv_tick' }); }, 100);
        } else if (cmd === 'cv_stop') {
          if (cvId) { clearInterval(cvId); cvId = null; }
        } else if (cmd === 'stop') {
          if (secId) { clearInterval(secId); secId = null; }
          if (cvId) { clearInterval(cvId); cvId = null; }
        }
      };
    `;
    const blob = new Blob([workerCode], { type: 'application/javascript' });
    workerBlobUrl = URL.createObjectURL(blob);
    timerWorker = new Worker(workerBlobUrl);

    let lastWorkerTs = Date.now();
    timerWorker.onmessage = (e) => {
      if (e.data?.type === 'cv_tick') {
        if (document.hidden && cvActive) {
          const nowTs = performance.now();
          if (nowTs - lastBgCvEndTs < 25) return;
          detectBackgroundFrame();
          lastBgCvEndTs = performance.now();
        }
        return;
      }
      if (e.data?.type !== 'tick') return;
      const now = e.data.now || Date.now();
      const deltaSec = Math.max(1, Math.round((now - lastWorkerTs) / 1000));
      lastWorkerTs = now;
      handleWorkerSecond(deltaSec);
    };
    timerWorker.postMessage({ cmd: 'start' });
    if (cvActive) timerWorker.postMessage({ cmd: 'cv_start' });
  }

  function triggerLowBlinkAlert(bpmValue, thresholdUsed) {
    const now = Date.now();
    if (now - lastLowBlinkAlertTs < 150000) return;
    lastLowBlinkAlertTs = now;

    const isPersonal = state.blinkAlertMode === 'auto' && state.personalSamplesCount >= 2;
    const reasonText = isPersonal
      ? `Вы стали моргать реже своей обычной нормы (${bpmValue}/мин против обычных ~${Math.round(state.personalBaselineBpm)}/мин).`
      : `Частота моргания упала до ${bpmValue}/мин (ниже вашего порога ${thresholdUsed}/мин).`;

    const msg = `${reasonText} Поморгайте 3–5 раз, чтобы увлажнить глаза.`;
    setCvMessage(msg, 'warn');

    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'anc-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.className = 'anc-toast show lvl-1';
    toastEl.innerHTML = `
      <div class="anc-top">
        <span class="anc-badge">👁 Контроль моргания · ${isPersonal ? 'Отклонение от вашей нормы' : 'Ниже порога'}</span>
        <button type="button" class="anc-close" data-low-close="1">✕</button>
      </div>
      <div class="anc-title">Частота моргания: ${bpmValue} в мин</div>
      <div class="anc-desc">${reasonText} Сделайте 3–5 спокойных морганий.</div>
      <div class="anc-bar">
        <button type="button" class="anc-btn prim" data-low-close="1">Понятно, поморгал</button>
      </div>
    `;
    toastEl.querySelectorAll('[data-low-close]').forEach((b) => { b.onclick = hideBreakToast; });

    window.FlowHealthCore?.notify?.({
      tabId: 'eyes',
      title: '👁 Редкое моргание — увлажните глаза',
      body: msg,
      accent: '#e09f5a',
      bg: '#261d10',
      tagLabel: 'КОНТРОЛЬ МОРГАНИЯ'
    });
  }

  function handleWorkerSecond(deltaSec) {
    if (cvActive) {
      cvActiveSeconds += deltaSec;
      const hasFreshSignal = !document.hidden || (Date.now() - lastBgSuccessTs < 3000);
      if (hasFreshSignal && (faceStatus === 'open' || faceStatus === 'blink')) {
        facePresentSecInMinute += deltaSec;
      }

      const trackLive = mediaStream?.getVideoTracks?.()[0]?.readyState === 'live';
      if (lastFrameArrivalTs > 0 && Date.now() - lastFrameArrivalTs > 14000 && !cvLoading && !watchdogRestarting) {
        if (!document.hidden) {
          if (trackLive) {
            lastFrameArrivalTs = Date.now();
          } else {
            triggerDriverWatchdogRecovery('Поток кадров с камеры завис — перезапуск...');
          }
        }
      }

      if (cvActiveSeconds >= 60) {
        cvActiveSeconds %= 60;
        const bpm = currentMinuteBlinks;
        const wasPresent = facePresentSecInMinute >= 30;
        facePresentSecInMinute = 0;

        const d = new Date();
        const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        state.minuteHistory.push({ label, bpm });
        if (state.minuteHistory.length > 45) state.minuteHistory.shift();
        currentMinuteBlinks = 0;

        if (wasPresent) {
          const threshold = getActiveBlinkThreshold();
          if (bpm < threshold) triggerLowBlinkAlert(bpm, threshold);

          if (bpm >= 5) {
            if (state.personalSamplesCount === 0 || state.personalBaselineBpm <= 0) {
              state.personalBaselineBpm = bpm;
            } else {
              state.personalBaselineBpm = Number((state.personalBaselineBpm * 0.8 + bpm * 0.2).toFixed(1));
            }
            state.personalSamplesCount += 1;
          }
        }

        saveState();
        if (!document.hidden) {
          updateLiveCvMetrics(true);
          drawBlinkChart();
        }
      }
    }

    if (window.FlowHealthCore?.isTabEnabled && !window.FlowHealthCore.isTabEnabled('eyes')) return;

    if (timerPhase === 'work') {
      workRemainingSec = Math.max(0, workRemainingSec - deltaSec);
      if (workRemainingSec === 0) triggerBreakDue();
    } else if (timerPhase === 'break_due') {
      escalationElapsedSec += deltaSec;
      if (escalationStage === 1 && escalationElapsedSec >= 12) {
        escalationStage = 2;
        showBreakToast(2);
        window.FlowHealthCore?.playSoftCue?.();
      }
      if (escalationStage === 2 && escalationElapsedSec >= 27) {
        escalationStage = 3;
        showBreakToast(3);
        window.FlowHealthCore?.notify?.({
          tabId: 'eyes',
          title: '👁 Перерыв для глаз (20-20-20)',
          body: 'Посмотрите на объект в 6 метрах от вас в течение 20 секунд и поморгайте.',
          accent: '#68b88e',
          bg: '#10261d',
          tagLabel: 'ЗАБОТА О ЗРЕНИИ · 20-20-20'
        });
      }
    } else if (timerPhase === 'breaking') {
      if (document.hidden) {
        wasHiddenAtBreak = true;
        return;
      }
      breakRemainingSec = Math.max(0, breakRemainingSec - deltaSec);
      if (breakRemainingSec === 0) completeBreak();
    }
    syncTimerUI();
  }
  // --- 3. Эскалация напоминаний 20-20-20 ---
  let toastEl = null;

  function triggerBreakDue() {
    timerPhase = 'break_due';
    escalationElapsedSec = 0;
    escalationStage = 1;
    window.FlowHealthCore?.setTabAlert?.('eyes', true);
    showBreakToast(1);

    if (document.hidden) {
      escalationStage = 3;
      window.FlowHealthCore?.notify?.({
        tabId: 'eyes',
        title: '👁 Перерыв для глаз (20-20-20)',
        body: 'Посмотрите на объект в 6 метрах от вас в течение 20 секунд и поморгайте.',
        accent: '#68b88e',
        bg: '#10261d',
        tagLabel: 'ЗАБОТА О ЗРЕНИИ · 20-20-20'
      });
    }
    syncTimerUI();
  }

  function requestNotificationPermissionByClick() {
    if (!('Notification' in window)) {
      setCvMessage('Браузер не поддерживает системные уведомления. Используются встроенные тосты.', 'warn');
      return;
    }
    if (Notification.permission === 'denied') {
      setCvMessage('Уведомления заблокированы в настройках браузера (нажмите на замок в адресной строке).', 'err');
      renderPane();
      return;
    }
    Notification.requestPermission().then(() => renderPane()).catch(() => {});
  }

  function showBreakToast(level) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'anc-toast';
      document.body.appendChild(toastEl);
    }
    toastEl.className = `anc-toast show lvl-${level}`;
    const badges = {
      1: '👁 Правило 20-20-20 · Мягкое напоминание',
      2: '🔔 Правило 20-20-20 · Пора дать глазам отдых',
      3: '⚠️ Правило 20-20-20 · Нагрузка на зрение > 20 мин'
    };
    toastEl.innerHTML = `
      <div class="anc-top">
        <span class="anc-badge">${badges[level] || badges[1]}</span>
        <button type="button" class="anc-close" data-toast-act="snooze" title="Отложить на 5 мин">✕</button>
      </div>
      <div class="anc-title">Посмотрите вдаль на 20 секунд</div>
      <div class="anc-desc">Переведите взгляд на объект в 6 метрах от экрана и поморгайте, чтобы увлажнить роговицу.</div>
      <div class="anc-bar">
        <button type="button" class="anc-btn prim" data-toast-act="start">▶ Начать 20 сек</button>
        <button type="button" class="anc-btn sec" data-toast-act="snooze">+5 мин</button>
      </div>
    `;
    toastEl.querySelectorAll('[data-toast-act="start"]').forEach((b) => { b.onclick = () => startBreakNow(); });
    toastEl.querySelectorAll('[data-toast-act="snooze"]').forEach((b) => { b.onclick = () => snoozeBreak(5); });
  }

  function hideBreakToast() {
    escalationStage = 0;
    escalationElapsedSec = 0;
    if (toastEl) toastEl.classList.remove('show');
  }

  function startBreakNow() {
    hideBreakToast();
    window.FlowHealthCore?.setTabAlert?.('eyes', false);
    timerPhase = 'breaking';
    breakRemainingSec = BREAK_DURATION_SEC;
    if (state.autoStartExercise) startExercise(activeExerciseId || 'pursuit', BREAK_DURATION_SEC, true);
    syncTimerUI();
  }

  function snoozeBreak(mins = 5) {
    hideBreakToast();
    window.FlowHealthCore?.setTabAlert?.('eyes', false);
    timerPhase = 'work';
    workRemainingSec = mins * 60;
    syncTimerUI();
  }

  function completeBreak() {
    hideBreakToast();
    stopExercise();
    timerPhase = 'work';
    workRemainingSec = WORK_INTERVAL_SEC;
    state.breaksCompleted += 1;
    saveState();
    window.FlowHealthCore?.setTabAlert?.('eyes', false);
    window.FlowHealthCore?.playSoftCue?.();
    syncTimerUI();
  }

  // --- 4. Компьютерное зрение: 16 точек на глаз + Blendshapes + один глаз + регулятор 10 FPS ---
  let faceLandmarker = null;
  let landmarkerInitPromise = null;
  let modelUnloadTimer = 0;
  let currentDelegate = 'CPU';
  let cvLoading = false;
  let cvActive = false;
  let lastBgCvEndTs = 0;
  let keepAliveCtx = null;
  let keepAliveOsc = null;
  let keepAliveGain = null;
  let watchdogRestarting = false;
  let mediaStream = null;
  let lastBgSuccessTs = 0;
  let lastFrameArrivalTs = 0;
  let videoDevices = [];
  let rafId = 0;
  let vfcId = 0;
  let vfcVideo = null;
  let lastVideoTime = -1;

  // Метрики FPS и регулятор качества (цель: 10 FPS)
  let measuredFps = 0;
  let fpsFrameCounter = 0;
  let fpsLastCheckTs = 0;
  let lowFpsStreak = 0;
  let highFpsStreak = 0;
  let avgInferMs = 0;
  let activeEyeMode = 'both'; // 'both' | 'left' | 'right'

  let currentEar = 0;
  let currentBlendBlink = 0;
  let prevEar = 0;
  let prevEyeWidthNorm = 0;
  let prevHeadNoseX = 0;
  let prevHeadNoseY = 0;
  let headTurnCooldownUntil = 0;
  let fastAdaptFrames = 0;
  let faceStatus = 'off';
  let closedFrameStreak = 0;
  let blinkStartTs = 0;
  let downLookStartTs = 0;
  let darkFrameStreak = 0;
  let isCurrentlyBlinking = false;
  let currentMinuteBlinks = 0;
  let cvActiveSeconds = 0;
  let facePresentSecInMinute = 0;
  let sessionStartTs = 0;
  let statusBanner = { text: '', kind: '' };

  const CALIBRATION_TARGET_FRAMES = 4;
  let calibSamples = [];
  let calibLumaSum = 0;
  let adaptiveOpenEar = 0;

  const EAR_RING_LEN = 8;
  const earRing = new Float32Array(EAR_RING_LEN);
  let earRingIdx = 0;
  let earRingCount = 0;

  let ambientLuma = 128;
  let frameCounter = 0;

  const procCanvas = document.createElement('canvas');
  procCanvas.width = 288;
  procCanvas.height = 216;
  const procCtx = procCanvas.getContext('2d', { alpha: false });

  // Микро-канвас 16x12 для быстрой оценки освещённости без тормозов GPU
  const lumaCanvas = document.createElement('canvas');
  lumaCanvas.width = 16;
  lumaCanvas.height = 12;
  const lumaCtx = lumaCanvas.getContext('2d', { alpha: false, willReadFrequently: true });

  function pushEarRing(val) {
    earRing[earRingIdx] = val;
    earRingIdx = (earRingIdx + 1) % EAR_RING_LEN;
    if (earRingCount < EAR_RING_LEN) earRingCount += 1;
  }

  function getPeakEarRing() {
    let maxV = 0;
    for (let i = 0; i < earRingCount; i++) {
      if (earRing[i] > maxV) maxV = earRing[i];
    }
    return maxV;
  }

  function resetEarRing() {
    earRingIdx = 0;
    earRingCount = 0;
  }

  // Адаптивный контроллер для удержания стабильных 10 FPS без перегрузки CPU
  function evaluateAdaptiveQuality(fpsNow, inferDurationMs) {
    const curLvl = state.qualityLevel;
    if (fpsNow < 8.5 || inferDurationMs > 80) {
      lowFpsStreak += 1;
      highFpsStreak = 0;
      if (lowFpsStreak >= 2 && curLvl < QUALITY_PROFILES.length - 1) {
        state.qualityLevel = curLvl + 1;
        lowFpsStreak = 0;
        saveState();
      }
    } else if (fpsNow >= 9 && inferDurationMs < 45) {
      highFpsStreak += 1;
      lowFpsStreak = 0;
      if (highFpsStreak >= 5 && curLvl > 0) {
        state.qualityLevel = curLvl - 1;
        highFpsStreak = 0;
        saveState();
      }
    } else {
      lowFpsStreak = 0;
      highFpsStreak = 0;
    }
  }

  function prepareInputSource(source, sampleBrightness = false) {
    if (!procCtx || !source) return null;
    const prof = getQualityProfile();
    if (procCanvas.width !== prof.w || procCanvas.height !== prof.h) {
      procCanvas.width = prof.w;
      procCanvas.height = prof.h;
    }

    try {
      if (sampleBrightness && lumaCtx) {
        lumaCtx.drawImage(source, 0, 0, 16, 12);
        const data = lumaCtx.getImageData(0, 0, 16, 12).data;
        let sum = 0;
        let count = 0;
        // Сэмплируем только левый и правый края (по 3 столбца), исключая яркий монитор по центру
        for (let y = 1; y < 11; y++) {
          for (let x = 0; x < 16; x++) {
            if (x > 2 && x < 13) continue;
            const idx = (y * 16 + x) * 4;
            sum += data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
            count += 1;
          }
        }
        if (count > 0) {
          const curLuma = sum / count;
          ambientLuma = ambientLuma * 0.65 + curLuma * 0.35;
          if (curLuma < 6) {
            darkFrameStreak += 1;
            if (darkFrameStreak === 4) {
              setCvMessage('Низкая освещённость или закрыта шторка камеры — подсчёт морганий может быть неточным.', 'warn');
            }
          } else {
            if (darkFrameStreak >= 4 && statusBanner.kind === 'warn') setCvMessage('', '');
            darkFrameStreak = 0;
          }
        }
      }

      // Аппаратное осветление через фильтр видеокарты вместо медленного JS-цикла по пикселям
      const useBoost = prof.gamma && ambientLuma < 95;
      if (useBoost) {
        const gain = ambientLuma < 50 ? 1.48 : 1.25;
        procCtx.filter = `brightness(${gain}) contrast(1.08)`;
      } else {
        procCtx.filter = 'none';
      }

      procCtx.drawImage(source, 0, 0, procCanvas.width, procCanvas.height);
      if (useBoost) procCtx.filter = 'none';

      return procCanvas;
    } catch (e) {
      return null;
    }
  }

  function setCvMessage(text, kind = 'info') {
    statusBanner = { text, kind };
    const box = paneEl?.querySelector('[data-role="cv-alert"]');
    if (!box) return;
    if (!text) {
      box.style.display = 'none';
      box.textContent = '';
      return;
    }
    box.style.display = 'block';
    box.className = `fwe-alert ${kind}`;
    box.textContent = text;
  }

  function mapCameraError(err) {
    const name = err?.name || '';
    const detail = err?.message ? ` (${err.message})` : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Доступ к камере запрещён. Разрешите камеру в настройках браузера и повторите.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Камера не найдена. Проверьте подключение или выберите другую камеру.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `Камера занята другим приложением или драйвер не отвечает${detail}.`;
    }
    if (name === 'SecurityError' || !window.isSecureContext) {
      return 'Доступ к камере возможен только по HTTPS или на localhost.';
    }
    return `Ошибка камеры [${name || 'Error'}]${detail}.`;
  }

  function mapEngineError(err) {
    const msg = err?.message || String(err || 'Неизвестная ошибка');
    return msg.includes('ModuleFactory')
      ? 'Ошибка загрузки WASM-движка MediaPipe (vendor/mediapipe/wasm/).'
      : `Ошибка нейросети: ${msg}`;
  }

  async function refreshVideoDevices(activeStream = null) {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      videoDevices = all
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({ deviceId: d.deviceId, label: d.label || `Камера #${idx + 1}` }));

      const trackDeviceId = activeStream?.getVideoTracks?.()[0]?.getSettings?.()?.deviceId;
      if (trackDeviceId && videoDevices.some((d) => d.deviceId === trackDeviceId)) {
        state.selectedDeviceId = trackDeviceId;
        saveState();
      } else if (state.selectedDeviceId && !videoDevices.some((d) => d.deviceId === state.selectedDeviceId)) {
        state.selectedDeviceId = '';
        saveState();
      }
      return videoDevices;
    } catch (e) {
      return [];
    }
  }

  async function acquireProgressiveCameraStream(preferredDeviceId = '') {
    // Запрашиваем 480x360 @ 15 FPS — снижает нагрузку на USB-шину и декодер камеры
    const baseVideo = { width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 24 } };
    const attempts = [];
    if (preferredDeviceId) {
      attempts.push({ video: { ...baseVideo, deviceId: { exact: preferredDeviceId } }, audio: false });
      attempts.push({ video: { deviceId: { ideal: preferredDeviceId } }, audio: false });
    }
    attempts.push({ video: { ...baseVideo, facingMode: { ideal: 'user' } }, audio: false });
    attempts.push({ video: true, audio: false });

    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError' || err?.name === 'SecurityError') {
          throw err;
        }
      }
    }
    const devs = await refreshVideoDevices();
    for (const dev of devs) {
      if (!dev.deviceId || dev.deviceId === preferredDeviceId) continue;
      try {
        return await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: dev.deviceId } }, audio: false });
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('Не удалось открыть видеопоток камеры');
  }

  function waitForVideoFrameReady(video, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      if (video.readyState >= 2 && video.videoWidth > 0) { resolve(); return; }
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        fn(arg);
      };
      const onReady = () => { if (video.videoWidth > 0) done(resolve); };
      const t = setTimeout(() => done(reject, new Error('Видеопоток не передаёт кадры')), timeoutMs);
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
    });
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
      if (keepAliveGain) { keepAliveGain.disconnect(); }
      if (keepAliveCtx) { keepAliveCtx.close(); }
    } catch (e) {}
    keepAliveCtx = null;
    keepAliveOsc = null;
    keepAliveGain = null;
  }

  async function initFaceLandmarker() {
    clearTimeout(modelUnloadTimer);
    if (faceLandmarker) return faceLandmarker;
    if (landmarkerInitPromise) return landmarkerInitPromise;

    landmarkerInitPromise = (async () => {
      let vision = null;
      try {
        vision = await import(/* @vite-ignore */ MEDIAPIPE_ESM_URL);
      } catch (e) {
        vision = await import(/* @vite-ignore */ ('https://' + 'cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs'));
      }

      const { FilesetResolver, FaceLandmarker } = vision;
      const baseDir = new URL(MEDIAPIPE_WASM_URL, window.location.href).href.replace(/\/$/, '');
            const candidates = [
        { fileset: { wasmLoaderPath: `${baseDir}/vision_wasm_internal.js`, wasmBinaryPath: `${baseDir}/vision_wasm_internal.wasm` }, delegates: ['GPU', 'CPU'] },
        { fileset: { wasmLoaderPath: `${baseDir}/vision_wasm_nosimd_internal.js`, wasmBinaryPath: `${baseDir}/vision_wasm_nosimd_internal.wasm` }, delegates: ['GPU', 'CPU'] },
        { fileset: async () => FilesetResolver.forVisionTasks(MEDIAPIPE_CDN_WASM), delegates: ['GPU', 'CPU'] }
      ];

      let lastErr = null;
      for (const cand of candidates) {
        let resolvedFileset = null;
        try {
          resolvedFileset = typeof cand.fileset === 'function' ? await cand.fileset() : cand.fileset;
        } catch (fsErr) {
          lastErr = fsErr;
          continue;
        }
        for (const del of cand.delegates) {
          try {
            faceLandmarker = await FaceLandmarker.createFromOptions(resolvedFileset, {
              baseOptions: { modelAssetPath: MODEL_LOCAL_PATH, delegate: del },
              runningMode: 'VIDEO',
              numFaces: 1,
              outputFaceBlendshapes: true
            });
            currentDelegate = del;
            return faceLandmarker;
          } catch (err) {
            lastErr = err;
          }
        }
      }
      throw lastErr || new Error('ModuleFactory not set.');
    })().catch((err) => {
      landmarkerInitPromise = null;
      throw err;
    });

    return landmarkerInitPromise;
  }

  function scheduleModelMemoryCleanup() {
    clearTimeout(modelUnloadTimer);
    modelUnloadTimer = setTimeout(() => {
      if (!cvActive && faceLandmarker) {
        try { faceLandmarker.close(); } catch (e) {}
        faceLandmarker = null;
        landmarkerInitPromise = null;
      }
    }, 20000);
  }

  function startAutoCalibration(silent = false) {
    calibSamples = [];
    calibLumaSum = 0;
    resetEarRing();
    fastAdaptFrames = 10;
    downLookStartTs = 0;
    darkFrameStreak = 0;
    if (!silent) setCvMessage('Мгновенная калибровка (0.1 сек)...', 'info');
  }

  // Расчёт EAR и горизонтальной ширины глаза по 16 точкам контура
  function calcSingleEyeMetrics16(landmarks, eyeDef) {
    const pLeft = landmarks[eyeDef.left];
    const pRight = landmarks[eyeDef.right];
    if (!pLeft || !pRight) return { ear: 0, width: 0, valid: false };

    const horiz = Math.hypot(pLeft.x - pRight.x, pLeft.y - pRight.y);
    if (horiz <= 1e-5) return { ear: 0, width: 0, valid: false };

    let vertSum = 0;
    let validPairs = 0;
    const pairs = eyeDef.pairs;
    for (let i = 0; i < pairs.length; i++) {
      const pTop = landmarks[pairs[i][0]];
      const pBot = landmarks[pairs[i][1]];
      if (pTop && pBot) {
        const weight = (i >= 2 && i <= 4) ? 1.35 : 0.85;
        vertSum += Math.hypot(pTop.x - pBot.x, pTop.y - pBot.y) * weight;
        validPairs += weight;
      }
    }
    if (validPairs <= 0) return { ear: 0, width: horiz, valid: false };
    return { ear: vertSum / (validPairs * horiz), width: horiz, valid: true };
  }

  function extractBlendshapeBlinkScores(blendshapeCategories) {
    let blinkL = 0;
    let blinkR = 0;
    if (!Array.isArray(blendshapeCategories)) return { blinkL, blinkR, hasBs: false };
    for (let i = 0; i < blendshapeCategories.length; i++) {
      const cat = blendshapeCategories[i];
      if (cat.categoryName === 'eyeBlinkLeft') blinkL = cat.score || 0;
      else if (cat.categoryName === 'eyeBlinkRight') blinkR = cat.score || 0;
    }
    return { blinkL, blinkR, hasBs: true };
  }

  // Отрисовка 16 точек контура каждого глаза на прозрачном оверлее поверх видео
  function clearOverlayCanvas() {
    const ov = paneEl?.querySelector('#fwe-overlay');
    if (!ov) return;
    const octx = ov.getContext('2d');
    if (octx) octx.clearRect(0, 0, ov.width, ov.height);
  }

  function drawEyeLandmarksOverlay(landmarks, leftVis, rightVis, isBlinking) {
    const ov = paneEl?.querySelector('#fwe-overlay');
    if (!ov) return;
    if (!state.showPreview || !getQualityProfile().overlay || document.hidden || fsModal) {
      clearOverlayCanvas();
      return;
    }
    const w = 168;
    const h = 124;
    if (ov.width !== w || ov.height !== h) {
      ov.width = w;
      ov.height = h;
    }
    const octx = ov.getContext('2d');
    if (!octx) return;
    octx.clearRect(0, 0, w, h);

    if (!landmarks) return;

    const drawEyeSet = (eyeDef, visible) => {
      if (!visible) return;
      const dotColor = isBlinking ? '#38bdf8' : '#4ade80';
      octx.fillStyle = dotColor;
      octx.strokeStyle = isBlinking ? 'rgba(56, 189, 248, 0.55)' : 'rgba(74, 222, 128, 0.45)';
      octx.lineWidth = 0.9;

      // Соединяем уголки глаза тонкой осью
      const pL = landmarks[eyeDef.left];
      const pR = landmarks[eyeDef.right];
      if (pL && pR) {
        octx.beginPath();
        octx.moveTo(pL.x * w, pL.y * h);
        octx.lineTo(pR.x * w, pR.y * h);
        octx.stroke();

        octx.beginPath();
        octx.arc(pL.x * w, pL.y * h, 1.35, 0, Math.PI * 2);
        octx.arc(pR.x * w, pR.y * h, 1.35, 0, Math.PI * 2);
        octx.fill();
      }

      // Рисуем все 7 пар верхнего и нижнего века (14 точек + 2 уголка = 16 точек на глаз)
      for (let i = 0; i < eyeDef.pairs.length; i++) {
        const pTop = landmarks[eyeDef.pairs[i][0]];
        const pBot = landmarks[eyeDef.pairs[i][1]];
        if (pTop) {
          octx.beginPath();
          octx.arc(pTop.x * w, pTop.y * h, 1.15, 0, Math.PI * 2);
          octx.fill();
        }
        if (pBot) {
          octx.beginPath();
          octx.arc(pBot.x * w, pBot.y * h, 1.15, 0, Math.PI * 2);
          octx.fill();
        }
      }
    };

    drawEyeSet(LEFT_EYE, leftVis);
    drawEyeSet(RIGHT_EYE, rightVis);
  }

    function processDetectionResult(landmarks, blendshapeCategories = null) {
    const now = performance.now();
    const prof = getQualityProfile();
    const leftM = calcSingleEyeMetrics16(landmarks, LEFT_EYE);
    const rightM = calcSingleEyeMetrics16(landmarks, RIGHT_EYE);
    const { blinkL, blinkR, hasBs } = prof.useBs
      ? extractBlendshapeBlinkScores(blendshapeCategories)
      : { blinkL: 0, blinkR: 0, hasBs: false };

    // 1. Определение видимости каждого глаза (работает даже если виден только один глаз)
    const leftVisible = leftM.valid && leftM.width > 0.022 &&
      landmarks[LEFT_EYE.left].x > 0.005 && landmarks[LEFT_EYE.right].x < 0.995;
    const rightVisible = rightM.valid && rightM.width > 0.022 &&
      landmarks[RIGHT_EYE.left].x > 0.005 && landmarks[RIGHT_EYE.right].x < 0.995;

    if (!leftVisible && !rightVisible) {
      faceStatus = 'no_face';
      activeEyeMode = 'none';
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      drawEyeLandmarksOverlay(null, false, false, false);
      return;
    }

    const pNose = landmarks[1];

    // 2. Защита только от резкого рывка головы между кадрами
    let headVelocity = 0;
    if (pNose && prevHeadNoseX > 0) {
      headVelocity = Math.hypot(pNose.x - prevHeadNoseX, pNose.y - prevHeadNoseY);
    }
    if (pNose) {
      prevHeadNoseX = pNose.x;
      prevHeadNoseY = pNose.y;
    }
    if (headVelocity > 0.032) {
      headTurnCooldownUntil = now + 160;
    }
    if (now < headTurnCooldownUntil) {
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      faceStatus = 'open';
      drawEyeLandmarksOverlay(landmarks, leftVisible, rightVisible, false);
      return;
    }

    // 3. Выбор активного источника: оба глаза или единственный видимый/ближний глаз
    let eyeWidthNorm = 0;
    if (leftVisible && rightVisible && leftM.width >= rightM.width * 0.58 && rightM.width >= leftM.width * 0.58) {
      activeEyeMode = 'both';
      const earDiff = Math.abs(leftM.ear - rightM.ear);
      currentEar = earDiff > 0.065 ? Math.max(leftM.ear, rightM.ear) : (leftM.ear + rightM.ear) * 0.5;
      currentBlendBlink = hasBs ? (blinkL + blinkR) * 0.5 : 0;
      eyeWidthNorm = Math.max(leftM.width, rightM.width);
    } else if (leftVisible && (!rightVisible || leftM.width >= rightM.width)) {
      activeEyeMode = 'left';
      currentEar = leftM.ear;
      currentBlendBlink = hasBs ? blinkL : 0;
      eyeWidthNorm = leftM.width;
    } else {
      activeEyeMode = 'right';
      currentEar = rightM.ear;
      currentBlendBlink = hasBs ? blinkR : 0;
      eyeWidthNorm = rightM.width;
    }

    if (eyeWidthNorm < 0.030) {
      faceStatus = 'too_far';
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      prevEar = currentEar;
      prevEyeWidthNorm = eyeWidthNorm;
      drawEyeLandmarksOverlay(landmarks, leftVisible, rightVisible, false);
      return;
    }

    frameCounter += 1;
    const isCloseUp = eyeWidthNorm > 0.135;
    if (prevEyeWidthNorm > 0 && Math.abs(eyeWidthNorm - prevEyeWidthNorm) > 0.014) fastAdaptFrames = 12;
    prevEyeWidthNorm = eyeWidthNorm;

    const pBridge = landmarks[168], pChin = landmarks[152];
    const noseSpan = (pBridge && pChin) ? Math.max(0.01, pChin.y - pBridge.y) : 0.1;
    const pitchRatio = (pBridge && pNose) ? (pNose.y - pBridge.y) / noseSpan : 0.45;
    const isLookingDown = pitchRatio > 0.55;

    const sens = state.sensitivity || 0.91;

    // 4. Калибровка базового открытия глаза с учётом пользовательской чувствительности
    if (calibSamples.length < CALIBRATION_TARGET_FRAMES && currentEar > 0.13) {
      calibSamples.push(currentEar);
      calibLumaSum += ambientLuma;
      if (calibSamples.length === 1) {
        adaptiveOpenEar = Math.min(0.45, currentEar);
        state.earThreshold = Math.min(0.42, Math.max(0.15, Number((adaptiveOpenEar * sens).toFixed(3))));
        setCvMessage('', '');
      } else if (calibSamples.length >= CALIBRATION_TARGET_FRAMES) {
        const sorted = [...calibSamples].sort((a, b) => a - b);
        const openEarRef = Math.min(0.45, sorted[Math.floor(sorted.length * 0.75)] || sorted[sorted.length - 1]);
        ambientLuma = calibLumaSum / CALIBRATION_TARGET_FRAMES;
        adaptiveOpenEar = openEarRef;
        state.minBlinkFrames = 1;
        state.earThreshold = Math.min(0.42, Math.max(0.15, Number((openEarRef * sens).toFixed(3))));
        saveState();
      }
    }

    const earDelta = prevEar > 0 ? currentEar - prevEar : 0;
    const isSteady = Math.abs(earDelta) < 0.014;

    if (isLookingDown && isSteady && currentEar > 0.12) {
      if (!downLookStartTs) downLookStartTs = now;
      if (now - downLookStartTs > 650) {
        adaptiveOpenEar = Math.min(0.45, adaptiveOpenEar * 0.85 + currentEar * 0.15);
        state.earThreshold = Math.min(0.42, Math.max(0.14, Number((adaptiveOpenEar * sens).toFixed(3))));
      }
    } else {
      downLookStartTs = 0;
      if (!isCurrentlyBlinking && earDelta >= -0.005 && Math.abs(earDelta) < 0.018 && currentEar > 0.14) {
        const isFast = fastAdaptFrames > 0;
        if (isFast) fastAdaptFrames -= 1;
        const alpha = isFast ? 0.45 : (isCloseUp ? 0.16 : 0.08);
        const clampedEar = Math.min(0.45, currentEar);
        adaptiveOpenEar = adaptiveOpenEar > 0 ? adaptiveOpenEar * (1 - alpha) + clampedEar * alpha : clampedEar;
        const targetThreshold = Math.min(0.42, Math.max(0.15, adaptiveOpenEar * sens));
        const threshBlend = isFast ? 0.5 : 0.2;
        state.earThreshold = Number((state.earThreshold * (1 - threshBlend) + targetThreshold * threshBlend).toFixed(3));
      }
    }

    pushEarRing(currentEar);
    const recentPeakEar = getPeakEarRing();

    // 5. Детекция закрытия века (раннее срабатывание по EAR + импульс + Blendshapes)
    const minDip = Math.max(0.035, 1.0 - sens - 0.025);
    const isBelowAbsThreshold = currentEar > 0 && currentEar < state.earThreshold;
    const dipRatio = recentPeakEar > 0.14 ? (recentPeakEar - currentEar) / recentPeakEar : 0;
    const isSharpDip = dipRatio >= minDip;

    const dropVelocity = prevEar > 0 ? (prevEar - currentEar) : 0;
    const isFastImpulse = dropVelocity >= 0.016 && adaptiveOpenEar > 0 && currentEar < adaptiveOpenEar * (sens + 0.02);

    const eyesClosingCond = activeEyeMode === 'both'
      ? (leftM.ear < state.earThreshold * 1.04) || (rightM.ear < state.earThreshold * 1.04)
      : true;

    const geoClosed = (isBelowAbsThreshold || isSharpDip || isFastImpulse) && eyesClosingCond;

    const bsThresh = Math.max(0.20, Number((1.22 - sens).toFixed(2)));
    const bsClosed = hasBs && (
      activeEyeMode === 'both'
        ? ((blinkL > bsThresh || blinkR > bsThresh) && currentEar < adaptiveOpenEar * 0.96)
        : (currentBlendBlink > bsThresh)
    );

    const isEyeClosed = geoClosed || bsClosed;

    if (isEyeClosed) {
      if (closedFrameStreak === 0) blinkStartTs = now;
      closedFrameStreak += 1;
      const closedMs = now - blinkStartTs;
      if (closedMs > 560) {
        isCurrentlyBlinking = false;
        faceStatus = 'open';
      } else if (!isCurrentlyBlinking) {
        isCurrentlyBlinking = true;
        faceStatus = 'blink';
      }
    } else {
      const blinkDurMs = blinkStartTs > 0 ? now - blinkStartTs : 0;
      if (isCurrentlyBlinking && blinkDurMs >= 20 && blinkDurMs <= 560) {
        state.totalBlinks += 1;
        currentMinuteBlinks += 1;
        saveState();
      }
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      faceStatus = 'open';
    }

        prevEar = currentEar;
    scheduleVisualSync(landmarks, leftVisible, rightVisible, isCurrentlyBlinking);
  }
  function flushPartialMinute() {
    if (facePresentSecInMinute >= 25) {
      const scale = 60 / Math.max(25, Math.min(60, cvActiveSeconds));
      const estBpm = Math.round(currentMinuteBlinks * scale);
      const d = new Date();
      const label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      state.minuteHistory.push({ label, bpm: estBpm });
      if (state.minuteHistory.length > 45) state.minuteHistory.shift();
      if (estBpm >= 5) {
        state.personalBaselineBpm = state.personalSamplesCount === 0
          ? estBpm
          : Number((state.personalBaselineBpm * 0.8 + estBpm * 0.2).toFixed(1));
        state.personalSamplesCount += 1;
      }
      saveState();
    }
    currentMinuteBlinks = 0;
    cvActiveSeconds = 0;
    facePresentSecInMinute = 0;
  }

  async function triggerDriverWatchdogRecovery(reasonMsg) {
    if (watchdogRestarting || !cvActive) return;
    watchdogRestarting = true;
    setCvMessage(reasonMsg || 'Восстановление потока камеры...', 'warn');
    const savedDevId = state.selectedDeviceId;
    try {
      stopCameraTracks();
      await new Promise((r) => setTimeout(r, 1200));
      if (!cvActive) return;
      try {
        mediaStream = await acquireProgressiveCameraStream(savedDevId);
      } catch (firstErr) {
        await new Promise((r) => setTimeout(r, 1500));
        if (!cvActive) return;
        mediaStream = await acquireProgressiveCameraStream(savedDevId);
      }

      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cvActive && !watchdogRestarting) {
            triggerDriverWatchdogRecovery('Соединение с камерой прервано — переподключение...');
          }
        };
      }
      const video = paneEl?.querySelector('#fwe-video');
      if (video) {
        video.muted = true;
        video.playsInline = true;
        video.srcObject = mediaStream;
        await video.play();
        await waitForVideoFrameReady(video, 6000);
      }
      lastFrameArrivalTs = Date.now();
      lastBgSuccessTs = Date.now();
      darkFrameStreak = 0;
      setCvMessage('', '');
      scheduleHardwareFrameLoop();
    } catch (e) {
      stopCameraTracking();
      setCvMessage('Не удалось восстановить поток камеры автоматически. Нажмите «Включить трекер».', 'err');
    } finally {
      watchdogRestarting = false;
    }
  }

  async function tryBoostExposure(stream) {
    try {
      const track = stream?.getVideoTracks?.()[0];
      if (!track || typeof track.getCapabilities !== 'function') return;
      const caps = track.getCapabilities();
      const advanced = [];
      if (caps.exposureCompensation) {
        const maxEv = caps.exposureCompensation.max ?? 1;
        const target = Math.min(maxEv, 0.75);
        if (target > 0) advanced.push({ exposureCompensation: target });
      }
      if (advanced.length) {
        await track.applyConstraints({ advanced }).catch(() => {});
      }
    } catch (e) {}
  }

  async function startCameraTracking(overrideDeviceId = null) {
    if (cvLoading) return;
    if (cvActive) stopCameraTracking();
    if (!window.isSecureContext) {
      setCvMessage('Требуется HTTPS или localhost для доступа к камере.', 'err');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCvMessage('Браузер не поддерживает getUserMedia.', 'err');
      return;
    }

    const targetDevId = typeof overrideDeviceId === 'string' ? overrideDeviceId : state.selectedDeviceId;
    cvLoading = true;
    setCvMessage('Загрузка модели и подключение камеры...', 'info');
    renderPane();

    try {
      await initFaceLandmarker();
    } catch (engineErr) {
      cvLoading = false;
      setCvMessage(mapEngineError(engineErr), 'err');
      renderPane();
      return;
    }

    try {
      mediaStream = await acquireProgressiveCameraStream(targetDevId);
      await refreshVideoDevices(mediaStream);
      await tryBoostExposure(mediaStream);

      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cvActive && !watchdogRestarting) {
            stopCameraTracking();
            setCvMessage('Камера отключена системой или другим приложением.', 'warn');
          }
        };
      }

      cvActive = true;
      cvLoading = false;
      lastBgCvEndTs = 0;
      lastVideoTime = -1;
      closedFrameStreak = 0;
      blinkStartTs = 0;
      downLookStartTs = 0;
      darkFrameStreak = 0;
      isCurrentlyBlinking = false;
      adaptiveOpenEar = 0;
      currentBlendBlink = 0;
      prevEar = 0;
      prevEyeWidthNorm = 0;
      prevHeadNoseX = 0;
      prevHeadNoseY = 0;
      headTurnCooldownUntil = 0;
      fastAdaptFrames = 12;
      lowFpsStreak = 0;
      highFpsStreak = 0;
      avgInferMs = 0;
      activeEyeMode = 'both';
      resetEarRing();
      facePresentSecInMinute = 0;
      lastBgSuccessTs = Date.now();
      lastFrameArrivalTs = Date.now();
      fpsLastCheckTs = performance.now();
      fpsFrameCounter = 0;
      measuredFps = 0;
      resetUiCache();
      if (!sessionStartTs) sessionStartTs = Date.now();
      startKeepAlive();

      renderPane();
      const video = paneEl?.querySelector('#fwe-video');
      if (!video) throw new Error('Video element not mounted');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = mediaStream;
      await video.play();
      await waitForVideoFrameReady(video, 6000);

      startAutoCalibration(true);
      setCvMessage('', '');
      scheduleHardwareFrameLoop();
      if (document.hidden) timerWorker?.postMessage({ cmd: 'cv_start' });
    } catch (camErr) {
      cvLoading = false;
      cvActive = false;
      stopCameraTracks();
      await refreshVideoDevices();
      setCvMessage(mapCameraError(camErr), 'err');
      renderPane();
    }
  }

  function stopCameraTracks() {
    stopHardwareFrameLoop();
    clearOverlayCanvas();
    const video = paneEl?.querySelector('#fwe-video');
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
      mediaStream = null;
    }
    if (video) video.srcObject = null;
  }

  function stopCameraTracking() {
    flushPartialMinute();
    cvActive = false;
    cvLoading = false;
    watchdogRestarting = false;
    calibSamples = [];
    adaptiveOpenEar = 0;
    currentBlendBlink = 0;
    prevEar = 0;
    prevEyeWidthNorm = 0;
    prevHeadNoseX = 0;
    prevHeadNoseY = 0;
    headTurnCooldownUntil = 0;
    fastAdaptFrames = 0;
    resetEarRing();
    faceStatus = 'off';
    activeEyeMode = 'none';
    currentEar = 0;
    measuredFps = 0;
    closedFrameStreak = 0;
    blinkStartTs = 0;
    downLookStartTs = 0;
    darkFrameStreak = 0;
    lastFrameArrivalTs = 0;
    lastBgCvEndTs = 0;
    isCurrentlyBlinking = false;
    stopKeepAlive();
    stopCameraTracks();
    timerWorker?.postMessage({ cmd: 'cv_stop' });
    scheduleModelMemoryCleanup();
    renderPane();
  }

  function trackFpsTick(nowMs, inferMs) {
    fpsFrameCounter += 1;
    avgInferMs = avgInferMs > 0 ? (avgInferMs * 0.8 + inferMs * 0.2) : inferMs;
    if (nowMs - fpsLastCheckTs >= 1000) {
      measuredFps = Math.round((fpsFrameCounter * 1000) / (nowMs - fpsLastCheckTs));
      fpsFrameCounter = 0;
      fpsLastCheckTs = nowMs;
      evaluateAdaptiveQuality(measuredFps, avgInferMs);
    }
  }

  function runInferenceOnCanvas(canvasEl, tsNow = performance.now()) {
    if (!canvasEl || !faceLandmarker) return;
    lastFrameArrivalTs = Date.now();
    const t0 = performance.now();
    const res = faceLandmarker.detectForVideo(canvasEl, tsNow);
    const inferMs = performance.now() - t0;
    trackFpsTick(tsNow, inferMs);

    if (res?.faceLandmarks?.length > 0) {
      const bsCats = res.faceBlendshapes?.[0]?.categories || null;
      processDetectionResult(res.faceLandmarks[0], bsCats);
    } else {
      faceStatus = 'no_face';
      activeEyeMode = 'none';
      currentEar = 0;
      currentBlendBlink = 0;
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      scheduleVisualSync(null, false, false, false);
    }
  }

  function detectBackgroundFrame() {
    if (!cvActive || !faceLandmarker || watchdogRestarting) return;
    const track = mediaStream?.getVideoTracks?.()[0];
    if (!track || track.readyState !== 'live') return;
    const lumaStep = getQualityProfile().lumaEvery;
    const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % lumaStep === 0);
    const video = paneEl?.querySelector('#fwe-video');
    if (video && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const prepared = prepareInputSource(video, shouldSampleLuma);
      if (prepared) {
        runInferenceOnCanvas(prepared, performance.now());
        lastBgSuccessTs = Date.now();
      }
    }
  }

  let cvLoopTimer = 0;

    let cvLoopTimer = 0;
  let visualSyncRaf = 0;
  let pendingOverlayData = null;

  function scheduleVisualSync(landmarks, leftVis, rightVis, isBlinking) {
    pendingOverlayData = { landmarks, leftVis, rightVis, isBlinking };
    if (visualSyncRaf) return;
    visualSyncRaf = requestAnimationFrame(() => {
      visualSyncRaf = 0;
      if (!cvActive || document.hidden) return;
      if (pendingOverlayData) {
        const d = pendingOverlayData;
        pendingOverlayData = null;
        drawEyeLandmarksOverlay(d.landmarks, d.leftVis, d.rightVis, d.isBlinking);
      }
      updateLiveCvMetrics(false);
    });
  }

  function stopHardwareFrameLoop() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (visualSyncRaf) { cancelAnimationFrame(visualSyncRaf); visualSyncRaf = 0; }
    pendingOverlayData = null;
    if (cvLoopTimer) { clearInterval(cvLoopTimer); cvLoopTimer = 0; }
    if (vfcVideo && vfcId && typeof vfcVideo.cancelVideoFrameCallback === 'function') {
      try { vfcVideo.cancelVideoFrameCallback(vfcId); } catch (e) {}
    }
    vfcId = 0;
    vfcVideo = null;
  }

  function scheduleHardwareFrameLoop() {
    if (!cvActive) return;
    stopHardwareFrameLoop();
    const video = paneEl?.querySelector('#fwe-video');
    let busy = false;

    const step = () => {
      if (!cvActive || busy) return;
      if (document.hidden || fsModal || !video || video.readyState < 2) return;

      busy = true;
      const nowMs = performance.now();
      try {
        const prof = getQualityProfile();
        const lumaStep = Math.max(80, prof.lumaEvery * 2);
        const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % lumaStep === 0);
        const needCanvas = shouldSampleLuma || (prof.gamma && ambientLuma < 95);
        const inputSrc = needCanvas ? prepareInputSource(video, shouldSampleLuma) : video;

        if (inputSrc) {
          runInferenceOnCanvas(inputSrc, nowMs);
          lastBgSuccessTs = Date.now();
        }
      } catch (e) {}
      busy = false;
    };

    cvLoopTimer = setInterval(step, TARGET_INTERVAL_MS);
  }

  function scheduleHardwareFrameLoop() {
    if (!cvActive) return;
    stopHardwareFrameLoop();
    const video = paneEl?.querySelector('#fwe-video');
    let busy = false;

    const step = () => {
      if (!cvActive || busy) return;
      if (document.hidden || fsModal || !video || video.readyState < 2) return;

      busy = true;
      const nowMs = performance.now();
      try {
        const prof = getQualityProfile();
        const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % prof.lumaEvery === 0);
        // Если освещение в норме и гамма не нужна — отдаём сам <video> напрямую в GPU без копирования через Canvas
        const needCanvas = shouldSampleLuma || (prof.gamma && ambientLuma < 95);
        const inputSrc = needCanvas ? prepareInputSource(video, shouldSampleLuma) : video;

        if (inputSrc) {
          runInferenceOnCanvas(inputSrc, nowMs);
          lastBgSuccessTs = Date.now();
        }
      } catch (e) {}
      updateLiveCvMetrics(false);
      busy = false;
    };

    cvLoopTimer = setInterval(step, TARGET_INTERVAL_MS);
  }
  
  // --- 5. Визуализация метрик и график частоты моргания ---
  let uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' };
  function resetUiCache() { uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' }; }

  function getAverageBpm() {
    if (state.minuteHistory.length > 0) {
      return Math.round(state.minuteHistory.reduce((acc, p) => acc + p.bpm, 0) / state.minuteHistory.length);
    }
    if (cvActive && sessionStartTs) {
      return Math.round(currentMinuteBlinks / Math.max(1 / 6, (Date.now() - sessionStartTs) / 60000));
    }
    return 0;
  }

  function updateLiveCvMetrics(force = false) {
    if (!paneEl) return;
    if (force) resetUiCache();

    const earStr = cvActive && currentEar > 0 ? currentEar.toFixed(2) : '—';
    if (earStr !== uiCache.ear) {
      uiCache.ear = earStr;
      const el = paneEl.querySelector('[data-role="ear-val"]');
      if (el) el.textContent = earStr;
    }

    const blinksStr = String(state.totalBlinks);
    if (blinksStr !== uiCache.blinks) {
      uiCache.blinks = blinksStr;
      const el = paneEl.querySelector('[data-role="blinks-val"]');
      if (el) el.textContent = blinksStr;
    }

    const avgBpm = getAverageBpm();
    const activeThresh = getActiveBlinkThreshold();
    const bpmStr = `${avgBpm}/м`;
    const bpmColor = (cvActive || state.minuteHistory.length > 0) && avgBpm > 0 && avgBpm < activeThresh ? 'var(--w2)' : 'var(--text)';
    if (bpmStr !== uiCache.bpm || bpmColor !== uiCache.bpmColor) {
      uiCache.bpm = bpmStr;
      uiCache.bpmColor = bpmColor;
      const el = paneEl.querySelector('[data-role="bpm-val"]');
      if (el) { el.textContent = bpmStr; el.style.color = bpmColor; }
    }

    const prof = getQualityProfile();
    const fpsTag = measuredFps > 0 ? `${measuredFps} FPS` : 'старт...';
    const eyeTag = activeEyeMode === 'left' ? ' · 👁 Левый' : activeEyeMode === 'right' ? ' · 👁 Правый' : '';
    const autoStr = cvActive
      ? `${fpsTag} (${prof.label}) · EAR ${state.earThreshold.toFixed(2)}${eyeTag}`
      : 'Цель: стабильные 10 FPS (авто)';
    if (autoStr !== uiCache.auto) {
      uiCache.auto = autoStr;
      const el = paneEl.querySelector('[data-role="auto-info"]');
      if (el) el.textContent = autoStr;
    }

    if (faceStatus !== uiCache.status) {
      uiCache.status = faceStatus;
      const stEl = paneEl.querySelector('[data-role="face-status"]');
      if (stEl) {
        const map = {
          off: { text: 'Камера выкл.', cls: 'off' },
          no_face: { text: 'Лицо не обнаружено', cls: 'warn' },
          too_far: { text: 'Слишком далеко', cls: 'warn' },
          open: { text: 'Глаза открыты', cls: 'ok' },
          blink: { text: 'Моргание', cls: 'blink' }
        };
        const cur = map[faceStatus] || map.off;
        stEl.textContent = cur.text;
        stEl.className = `fwe-st-badge ${cur.cls}`;
      }
    }
  }

  function drawBlinkChart() {
    const canvas = paneEl?.querySelector('#fwe-chart');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width || 280));
    const h = 58;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const activeThresh = getActiveBlinkThreshold();
    const maxVal = Math.max(28, activeThresh + 8);
    const normY = h - 10 - (activeThresh / maxVal) * (h - 20);
    ctx.strokeStyle = 'rgba(104, 184, 142, 0.4)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(0, normY); ctx.lineTo(w, normY); ctx.stroke();
    ctx.setLineDash([]);

    const pts = [...state.minuteHistory];
    if (cvActive) pts.push({ label: 'сейчас', bpm: currentMinuteBlinks });
    if (pts.length < 2) {
      ctx.fillStyle = 'rgba(154, 161, 176, 0.78)';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        pts.length === 1 ? `Текущая минута: ${pts[0].bpm} морг./мин` : 'Включите камеру для графика частоты моргания',
        w / 2, h / 2 + 4
      );
      return;
    }

    const padX = 8;
    const stepX = (w - padX * 2) / (pts.length - 1);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = padX + idx * stepX;
      const y = h - 10 - (Math.min(maxVal, Math.max(0, p.bpm)) / maxVal) * (h - 20);
      idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#5b9bd5';
    ctx.lineWidth = 2;
    ctx.stroke();

    pts.forEach((p, idx) => {
      const x = padX + idx * stepX;
      const y = h - 10 - (Math.min(maxVal, Math.max(0, p.bpm)) / maxVal) * (h - 20);
      ctx.fillStyle = p.bpm < activeThresh ? '#e09f5a' : '#68b88e';
      ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.fill();
    });
  }

  // --- 6. Полноэкранный canvas-тренажёр для глаз ---
  let activeExerciseId = 'pursuit', exerciseRunning = false, exerciseStartMs = 0;
  let exerciseElapsedSec = 0, exerciseTotalSec = 25, exerciseRaf = 0, exerciseLastFrameMs = 0;
  let miniCanvas = null, miniCtx = null, fsModal = null, fsCanvas = null, fsCtx = null;
  const pursuitState = { waypoints: [], segIdx: 0, segProgress: 0, trail: [] };

  function makeNextWaypoint(prevPt) {
    let nx = 0.15 + Math.random() * 0.70, ny = 0.16 + Math.random() * 0.68;
    if (prevPt) {
      let tries = 0;
      while (Math.hypot(nx - prevPt.x, ny - prevPt.y) < 0.36 && tries < 8) {
        nx = 0.14 + Math.random() * 0.72;
        ny = 0.15 + Math.random() * 0.70;
        tries += 1;
      }
    }
    return { x: nx, y: ny, dur: 2.0 + Math.random() * 0.8 };
  }

  function resetPursuitTrack() {
    pursuitState.waypoints = [];
    let last = { x: 0.5, y: 0.5, dur: 2.0 };
    pursuitState.waypoints.push(last);
    for (let i = 0; i < 6; i++) { last = makeNextWaypoint(last); pursuitState.waypoints.push(last); }
    pursuitState.segIdx = 0;
    pursuitState.segProgress = 0;
    pursuitState.trail = [];
  }

  function evalCatmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }

  function stepPursuitSpline(dt) {
    if (pursuitState.waypoints.length < 5) resetPursuitTrack();
    const wp = pursuitState.waypoints;
    const curSeg = wp[pursuitState.segIdx + 1] || wp[1];
    pursuitState.segProgress += (dt / Math.max(1.4, curSeg.dur)) * (0.88 + 0.22 * Math.sin(pursuitState.segProgress * Math.PI));
    while (pursuitState.segProgress >= 1) {
      pursuitState.segProgress -= 1;
      pursuitState.segIdx += 1;
      if (pursuitState.segIdx + 3 >= wp.length) wp.push(makeNextWaypoint(wp[wp.length - 1]));
      if (pursuitState.segIdx > 8) { wp.splice(0, 4); pursuitState.segIdx -= 4; }
    }
    const i = pursuitState.segIdx, u = pursuitState.segProgress;
    return {
      nx: Math.max(0.08, Math.min(0.92, evalCatmullRom(wp[i].x, wp[i + 1].x, wp[i + 2].x, wp[i + 3].x, u))),
      ny: Math.max(0.10, Math.min(0.90, evalCatmullRom(wp[i].y, wp[i + 1].y, wp[i + 2].y, wp[i + 3].y, u)))
    };
  }

  function closeFullscreenOverlay() {
    if (fsModal) { fsModal.remove(); fsModal = null; fsCanvas = null; fsCtx = null; }
  }

  function openFullscreenOverlay() {
    closeFullscreenOverlay();
    const ex = EXERCISES.find((x) => x.id === activeExerciseId) || EXERCISES[0];
    fsModal = document.createElement('div');
    fsModal.className = 'he-fs-bg';
    fsModal.innerHTML = `
      <div class="he-fs-top">
        <div class="he-fs-pill"><span>👁 ${escHtml(ex.title)}</span><span id="he-fs-tmr" style="color:#8ce0b3">${Math.max(0, Math.ceil(exerciseTotalSec - exerciseElapsedSec))} сек</span></div>
        <button type="button" class="he-fs-close" id="he-fs-stop">✕ Завершить (Esc)</button>
      </div>
      <canvas class="he-fs-canvas" id="he-fs-cv"></canvas>
      <div class="he-fs-bottom"><div class="he-fs-cue" id="he-fs-cue"></div><div class="he-fs-sub">${escHtml(ex.desc)}</div></div>
    `;
    fsModal.querySelector('#he-fs-stop').onclick = () => stopExercise(false);
    document.body.appendChild(fsModal);
    fsCanvas = fsModal.querySelector('#he-fs-cv');
    fsCtx = fsCanvas ? fsCanvas.getContext('2d', { alpha: false }) : null;
    updateExerciseOverlayText();
    drawSceneInto(fsCanvas, fsCtx, performance.now(), true, null);
  }

  function drawSceneInto(targetCanvas, targetCtx, nowMs, isFullscreen, normPt = null) {
    if (!targetCanvas || !targetCtx) return;
    const rect = targetCanvas.getBoundingClientRect();
    const w = Math.max(220, Math.floor(rect.width || (isFullscreen ? window.innerWidth : 280)));
    const h = Math.max(60, Math.floor(rect.height || (isFullscreen ? window.innerHeight : 112)));
    if (targetCanvas.width !== w || targetCanvas.height !== h) { targetCanvas.width = w; targetCanvas.height = h; }
    const cx = w * 0.5, cy = h * 0.5;
    if (isFullscreen) {
      const bgGrad = targetCtx.createRadialGradient(cx, cy, 20, cx, cy, Math.max(w, h) * 0.65);
      bgGrad.addColorStop(0, '#0e1924'); bgGrad.addColorStop(1, '#06090f');
      targetCtx.fillStyle = bgGrad; targetCtx.fillRect(0, 0, w, h);
    } else {
      targetCtx.clearRect(0, 0, w, h);
    }

    const t = exerciseRunning ? exerciseElapsedSec : (nowMs * 0.001);
    targetCtx.strokeStyle = isFullscreen ? 'rgba(104, 184, 142, 0.12)' : 'rgba(104, 184, 142, 0.08)';
    targetCtx.lineWidth = 1;
    targetCtx.beginPath(); targetCtx.moveTo(20, cy); targetCtx.lineTo(w - 20, cy); targetCtx.moveTo(cx, 10); targetCtx.lineTo(cx, h - 10); targetCtx.stroke();

    const drawOrb = (x, y, r, color1, color2, coreAlpha = 1) => {
      const glowR = Math.max(6, r * 2.5);
      const g = targetCtx.createRadialGradient(x, y, Math.max(0.5, r * 0.15), x, y, glowR);
      g.addColorStop(0, color1); g.addColorStop(0.45, color2); g.addColorStop(1, 'rgba(0,0,0,0)');
      targetCtx.fillStyle = g; targetCtx.beginPath(); targetCtx.arc(x, y, glowR, 0, Math.PI * 2); targetCtx.fill();
      if (coreAlpha > 0) {
        targetCtx.fillStyle = `rgba(234, 248, 240, ${coreAlpha})`;
        targetCtx.beginPath(); targetCtx.arc(x, y, Math.max(1.5, r * 0.52), 0, Math.PI * 2); targetCtx.fill();
      }
    };

    if (activeExerciseId === 'pursuit') {
      const pt = normPt || { nx: 0.5 + 0.28 * Math.sin(t * 0.8), ny: 0.5 + 0.24 * Math.sin(t * 1.25) };
      const ox = pt.nx * w, oy = pt.ny * h, tr = pursuitState.trail;
      if (exerciseRunning && tr.length > 1) {
        targetCtx.lineCap = 'round'; targetCtx.lineJoin = 'round';
        for (let i = 1; i < tr.length; i++) {
          const k = i / tr.length;
          targetCtx.strokeStyle = `rgba(56, 189, 248, ${(k * k * 0.34).toFixed(3)})`;
          targetCtx.lineWidth = (isFullscreen ? 14 : 6) * k;
          targetCtx.beginPath(); targetCtx.moveTo(tr[i - 1].nx * w, tr[i - 1].ny * h); targetCtx.lineTo(tr[i].nx * w, tr[i].ny * h); targetCtx.stroke();
        }
      }
      drawOrb(ox, oy, isFullscreen ? 20 : 10.5, 'rgba(104, 184, 142, 0.98)', 'rgba(56, 189, 248, 0.45)');
    } else if (activeExerciseId === 'eight') {
      pursuitState.trail = [];
      const rx = isFullscreen ? w * 0.40 : w * 0.36, ry = isFullscreen ? h * 0.33 : h * 0.32;
      targetCtx.strokeStyle = isFullscreen ? 'rgba(104, 184, 142, 0.22)' : 'rgba(104, 184, 142, 0.16)';
      targetCtx.lineWidth = isFullscreen ? 2.2 : 1.5;
      targetCtx.beginPath();
      for (let i = 0; i <= 100; i++) {
        const a = (i / 100) * Math.PI * 2, px = cx + Math.sin(a) * rx, py = cy + Math.sin(a * 2) * ry * 0.68;
        i === 0 ? targetCtx.moveTo(px, py) : targetCtx.lineTo(px, py);
      }
      targetCtx.stroke();
      const ang = t * (isFullscreen ? 0.78 : 1.05);
      drawOrb(cx + Math.sin(ang) * rx, cy + Math.sin(ang * 2) * ry * 0.68, isFullscreen ? 20 : 11, 'rgba(56, 189, 248, 0.98)', 'rgba(104, 184, 142, 0.45)');
    } else if (activeExerciseId === 'focus') {
      pursuitState.trail = [];
      const depthCurve = Math.pow((Math.sin(t * 0.72) + 1) * 0.5, 1.85);
      if (isFullscreen) {
        const maxRing = Math.min(w, h) * 0.44;
        [1, 0.65, 0.40, 0.22, 0.11, 0.045].forEach((scale, idx) => {
          targetCtx.strokeStyle = `rgba(91, 155, 213, ${0.08 + idx * 0.035})`;
          targetCtx.lineWidth = 1.2;
          targetCtx.beginPath(); targetCtx.arc(cx, cy, maxRing * scale, 0, Math.PI * 2); targetCtx.stroke();
        });
      }
      const minR = isFullscreen ? 2.4 : 3.2, maxR = isFullscreen ? 68 : 19;
      drawOrb(cx, cy, minR + depthCurve * (maxR - minR), 'rgba(104, 184, 142, 0.95)', 'rgba(56, 189, 248, 0.35)');
    } else {
      pursuitState.trail = [];
      targetCtx.fillStyle = 'rgba(4, 7, 13, 0.84)';
      targetCtx.fillRect(0, 0, w, h);
      drawOrb(cx, cy, (isFullscreen ? 36 : 15) + Math.sin(t * 1.6) * 4, 'rgba(167, 139, 250, 0.48)', 'rgba(91, 155, 213, 0.16)', 0.5);
    }
  }
  function getExerciseCueText() {
    const ex = EXERCISES.find((x) => x.id === activeExerciseId) || EXERCISES[0];
    if (!exerciseRunning) return ex.title;
    if (activeExerciseId === 'pursuit') return 'Плавно ведите взглядом за сферой, не поворачивая голову 👁';
    if (activeExerciseId === 'eight') return 'Плавно ведите взглядом за сферой по всему экрану ∞';
    if (activeExerciseId === 'focus') {
      const wave = (Math.sin(exerciseElapsedSec * 0.72) + 1) * 0.5;
      if (wave > 0.65) return 'Фокус БЛИЗКО — сфокусируйтесь на крупной сфере';
      if (wave < 0.35) return 'Фокус ВДАЛЬ — всматривайтесь в далёкую точку в глубине';
      return 'Плавный переход фокусировки...';
    }
    return 'Палминг: закройте глаза тёплыми ладонями и расслабьтесь 🤲';
  }

  function updateExerciseOverlayText() {
    const left = Math.max(0, Math.ceil(exerciseTotalSec - exerciseElapsedSec));
    const cueStr = getExerciseCueText();
    if (paneEl && !fsModal) {
      const cueEl = paneEl.querySelector('#he-cue'), tmrEl = paneEl.querySelector('#he-tmr');
      if (cueEl) cueEl.textContent = cueStr;
      if (tmrEl) tmrEl.textContent = exerciseRunning ? `Идёт на весь экран: ${left} сек` : `⛶ Кликните для старта на весь экран (${exerciseTotalSec} сек)`;
    }
    if (fsModal) {
      const fsCue = fsModal.querySelector('#he-fs-cue'), fsTmr = fsModal.querySelector('#he-fs-tmr');
      if (fsCue) fsCue.textContent = cueStr;
      if (fsTmr) fsTmr.textContent = `Осталось: ${left} сек`;
    }
  }

  function exerciseAnimLoop(nowMs) {
    if (!exerciseRunning) { exerciseRaf = 0; return; }
    exerciseRaf = requestAnimationFrame(exerciseAnimLoop);
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - (exerciseLastFrameMs || nowMs)) / 1000));
    exerciseLastFrameMs = nowMs;
    exerciseElapsedSec = Math.max(0, (nowMs - exerciseStartMs) / 1000);
    updateExerciseOverlayText();
    if (exerciseElapsedSec >= exerciseTotalSec) { stopExercise(true); return; }

    let pursuitPt = null;
    if (activeExerciseId === 'pursuit') {
      pursuitPt = stepPursuitSpline(dt);
      pursuitState.trail.push(pursuitPt);
      if (pursuitState.trail.length > 26) pursuitState.trail.shift();
    }
    if (fsCanvas && fsCtx) drawSceneInto(fsCanvas, fsCtx, nowMs, true, pursuitPt);
    else if (paneEl && paneEl.offsetParent !== null && miniCanvas && miniCtx) drawSceneInto(miniCanvas, miniCtx, nowMs, false, pursuitPt);
  }

  function startExercise(id, customDurationSec = null, openFs = true) {
    stopExercise(false);
    const ex = EXERCISES.find((x) => x.id === id) || EXERCISES[0];
    activeExerciseId = ex.id;
    exerciseTotalSec = customDurationSec || ex.durationSec;
    exerciseElapsedSec = 0;
    resetPursuitTrack();
    exerciseRunning = true;
    exerciseStartMs = performance.now();
    exerciseLastFrameMs = exerciseStartMs;
    if (openFs) openFullscreenOverlay();
    renderPane();
    if (!exerciseRaf) exerciseRaf = requestAnimationFrame(exerciseAnimLoop);
  }

  function stopExercise(completed = false) {
    const wasBreaking = timerPhase === 'breaking';
    exerciseRunning = false;
    exerciseElapsedSec = 0;
    pursuitState.trail = [];
    cancelAnimationFrame(exerciseRaf);
    exerciseRaf = 0;
    closeFullscreenOverlay();
    if (completed) {
      if (wasBreaking) { completeBreak(); return; }
      state.breaksCompleted += 1;
      saveState();
      window.FlowHealthCore?.playSoftCue?.();
    }
    renderPane();
  }

  function redrawMiniCanvas() {
    if (!paneEl || paneEl.offsetParent === null || !miniCanvas || !miniCtx) return;
    drawSceneInto(miniCanvas, miniCtx, performance.now(), false, null);
  }

  // --- 7. Стили и рендер интерфейса ---
  function injectStyles() {
    if (document.getElementById('fw-eyes-cv-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-eyes-cv-styles';
    st.textContent = `
      .fwe-privacy { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-radius: 9px; background: rgba(104, 184, 142, .12); border: 1px solid rgba(104, 184, 142, .35); color: #bdf0d4; font-size: 10.5px; line-height: 1.3; text-align: left; flex-shrink: 0; }
      .fwe-alert { padding: 6px 8px; border-radius: 9px; font-size: 11px; line-height: 1.35; text-align: left; flex-shrink: 0; }
      .fwe-alert.info { background: rgba(91, 155, 213, .16); border: 1px solid rgba(91, 155, 213, .45); color: #cde4fa; }
      .fwe-alert.warn { background: rgba(229, 192, 91, .16); border: 1px solid rgba(229, 192, 91, .45); color: #fdf0c2; }
      .fwe-alert.err  { background: rgba(224, 90, 90, .18); border: 1px solid rgba(224, 90, 90, .5); color: #ffd4d4; }
      .fwe-cam-box { display: flex; align-items: center; gap: 9px; padding: 7px 9px; border-radius: 12px; background: rgba(10, 14, 22, .5); border: 1px solid var(--brd); flex-shrink: 0; }
      .fwe-vid-wrap { position: relative; width: 84px; height: 62px; border-radius: 9px; background: #090c12; border: 1px solid rgba(255, 255, 255, .12); overflow: hidden; flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
      .fwe-vid-wrap.hidden-prev video, .fwe-vid-wrap.hidden-prev canvas { opacity: 0; }
      .fwe-vid-wrap video { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); transition: opacity .2s; display: block; }
      .fwe-vid-overlay { position: absolute; inset: 0; width: 100%; height: 100%; transform: scaleX(-1); pointer-events: none; transition: opacity .2s; }
      .fwe-vid-stub { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 10px; color: var(--muted); pointer-events: none; text-align: center; padding: 2px; }
      .fwe-cam-ctrl { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; text-align: left; }
      .fwe-cam-btns { display: flex; gap: 5px; flex-wrap: wrap; }
      .fwe-cam-sel { width: 100%; height: 24px; padding: 0 6px; border-radius: 7px; background: rgba(0, 0, 0, .42); border: 1px solid var(--brd); color: var(--text); font-size: 10.5px; outline: none; color-scheme: dark; }
      .fwe-st-badge { display: inline-block; align-self: flex-start; padding: 2px 7px; border-radius: 6px; font-size: 10.5px; font-weight: 600; }
      .fwe-st-badge.off { background: rgba(255, 255, 255, .06); color: var(--muted); }
      .fwe-st-badge.warn { background: rgba(229, 192, 91, .18); color: var(--w1); }
      .fwe-st-badge.ok { background: rgba(104, 184, 142, .18); color: #8ce0b3; }
      .fwe-st-badge.blink { background: rgba(91, 155, 213, .28); color: #bae0ff; }
      .fwe-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; flex-shrink: 0; }
      .fwe-kpi { padding: 5px 4px; border-radius: 10px; background: rgba(10, 14, 22, .44); border: 1px solid rgba(255, 255, 255, .06); display: flex; flex-direction: column; align-items: center; }
      .fwe-kpi-val { font-size: 13.5px; font-weight: 700; color: var(--text); font-variant-numeric: tabular-nums; }
      .fwe-kpi-lbl { font-size: 9.5px; color: var(--muted); }
      .fwe-norm-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 8px; border-radius: 9px; background: rgba(10, 14, 22, .38); border: 1px solid rgba(255, 255, 255, .05); font-size: 10.5px; color: var(--muted); flex-shrink: 0; }
      .fwe-step-grp { display: flex; align-items: center; gap: 4px; }
      .fwe-step-btn { width: 20px; height: 20px; border-radius: 6px; background: rgba(255, 255, 255, .06); border: 1px solid var(--brd); color: var(--text); font-size: 12px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; }
      .fwe-chart-box { padding: 6px 8px; border-radius: 11px; background: rgba(10, 14, 22, .42); border: 1px solid rgba(255, 255, 255, .06); display: flex; flex-direction: column; gap: 3px; flex-shrink: 0; }
      .fwe-chart-hdr { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); }
      .fwe-chart-box canvas { width: 100%; height: 58px; display: block; }
      .fwe-ex-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; flex-shrink: 0; }
      .he-mbtn { height: 26px; padding: 0 6px; border-radius: 8px; background: rgba(255, 255, 255, .04); border: 1px solid var(--brd); color: var(--muted); font-size: 10.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .he-mbtn.active { background: rgba(104, 184, 142, .22); border-color: rgba(104, 184, 142, .62); color: #eaf8f0; font-weight: 600; }
      .he-stage-cv { position: relative; width: 100%; height: 112px; flex-shrink: 0; border-radius: 14px; background: radial-gradient(circle at 50% 50%, rgba(16, 38, 29, .85) 0%, rgba(9, 13, 22, .94) 100%); border: 1px solid rgba(104, 184, 142, .32); overflow: hidden; cursor: pointer; }
      .he-stage-cv canvas { width: 100%; height: 100%; display: block; }
      .he-overlay { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 10px; text-align: center; pointer-events: none; }
      .he-cue { font-size: 12px; font-weight: 600; color: #eaf8f0; text-shadow: 0 2px 10px rgba(0, 0, 0, .9); }
      .he-timer { font-size: 10.5px; font-weight: 600; color: #8ce0b3; font-variant-numeric: tabular-nums; background: rgba(0, 0, 0, .55); padding: 2px 9px; border-radius: 8px; border: 1px solid rgba(104, 184, 142, .38); }
      .he-desc { font-size: 10.5px; color: var(--muted); line-height: 1.35; text-align: left; flex-shrink: 0; }
      .he-foot-row { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
      .he-act-btn { flex: 1; height: 30px; padding: 0 10px; border-radius: 10px; font-size: 11.5px; font-weight: 600; }
      .he-rst-btn { height: 30px; padding: 0 10px; border-radius: 10px; font-size: 11.5px; font-weight: 500; }
      .he-fs-bg { position: fixed; inset: 0; z-index: 98500; background: radial-gradient(circle at 50% 50%, #0e1924 0%, #06090f 100%); display: flex; flex-direction: column; overflow: hidden; user-select: none; }
      .he-fs-top { position: absolute; top: 18px; left: 22px; right: 22px; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
      .he-fs-pill { padding: 6px 14px; border-radius: 12px; background: rgba(15, 23, 42, .78); backdrop-filter: blur(10px); border: 1px solid rgba(104, 184, 142, .42); font-size: 13px; font-weight: 600; color: #eaf8f0; display: flex; align-items: center; gap: 10px; font-variant-numeric: tabular-nums; }
      .he-fs-close { height: 36px; padding: 0 16px; border-radius: 12px; background: rgba(255, 255, 255, .08); border: 1px solid rgba(255, 255, 255, .18); color: var(--text); font-size: 13px; font-weight: 600; }
      .he-fs-canvas { width: 100%; height: 100%; display: block; }
      .he-fs-bottom { position: absolute; bottom: 28px; left: 50%; transform: translateX(-50%); z-index: 10; width: min(640px, 92vw); padding: 12px 20px; border-radius: 16px; background: rgba(13, 18, 28, .82); backdrop-filter: blur(12px); border: 1px solid rgba(104, 184, 142, .38); text-align: center; pointer-events: none; }
      .he-fs-cue { font-size: 18px; font-weight: 600; color: #f4f7fb; line-height: 1.35; }
      .he-fs-sub { font-size: 12.5px; color: var(--muted); margin-top: 4px; }
    `;
    document.head.appendChild(st);
  }
  let paneEl = null, resizeObs = null;
  function fmtMinSec(sec) { const s = Math.max(0, Math.floor(sec)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; }
  function escHtml(str) { return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

  function syncTimerUI() {
    const label = timerPhase === 'breaking' ? `${breakRemainingSec}с отдых` : timerPhase === 'break_due' ? 'Перерыв!' : fmtMinSec(workRemainingSec);
    window.FlowHealthCore?.setTabSub?.('eyes', label);
    if (!paneEl) return;
    const tEl = paneEl.querySelector('[data-role="2020-val"]');
    if (tEl) tEl.textContent = timerPhase === 'breaking' ? `${breakRemainingSec}с` : timerPhase === 'break_due' ? 'Пора!' : fmtMinSec(workRemainingSec);
  }

  function renderPane() {
    if (!paneEl) return;
    injectStyles(); resetUiCache();
    const curEx = EXERCISES.find((x) => x.id === activeExerciseId) || EXERCISES[0];
    exerciseTotalSec = curEx.durationSec;
    const notifPerm = 'Notification' in window ? Notification.permission : 'unsupported';
    const isAutoNorm = state.blinkAlertMode === 'auto';
    const activeThresh = getActiveBlinkThreshold();
    const hasPersonal = isAutoNorm && state.personalSamplesCount >= 2 && state.personalBaselineBpm >= 8;

    // Сохраняем живой <video> ДО того, как innerHTML его уничтожит
    const oldVideo = (cvActive && mediaStream) ? paneEl.querySelector('#fwe-video') : null;

    const camSelectHtml = videoDevices.length > 1
      ? `<select class="fwe-cam-sel" id="fwe-cam-select">${videoDevices.map((d) => `<option value="${escHtml(d.deviceId)}" ${d.deviceId === state.selectedDeviceId ? 'selected' : ''}>📷 ${escHtml(d.label)}</option>`).join('')}</select>`
      : '';

    paneEl.innerHTML = `
      <div class="fwe-privacy"><span>🔒</span><span>Видео обрабатывается <strong>локально в вашем браузере</strong> и никуда не отправляется.</span></div>
      <div class="fwe-alert ${statusBanner.kind}" data-role="cv-alert" style="display:${statusBanner.text ? 'block' : 'none'}">${escHtml(statusBanner.text)}</div>
      <div class="fwe-cam-box">
        <div class="fwe-vid-wrap ${state.showPreview ? '' : 'hidden-prev'}">
          <video id="fwe-video" playsinline muted></video>
          <canvas id="fwe-overlay" class="fwe-vid-overlay" width="168" height="124"></canvas>
          <div class="fwe-vid-stub" style="display:${cvActive && state.showPreview ? 'none' : 'flex'}"><span>${cvActive ? '🙈 Превью скрыто' : '📷 Камера выкл.'}</span></div>
        </div>
        <div class="fwe-cam-ctrl">
          <div class="fw-h-row"><span class="fwe-st-badge off" data-role="face-status">Камера выкл.</span><span class="fw-h-muted" data-role="auto-info" style="font-size:10px">Цель: стабильные 10 FPS (авто)</span></div>
          ${camSelectHtml}
          <div class="fwe-cam-btns">
            <button type="button" class="fw-h-pill-btn ${cvActive ? 'on' : ''}" id="fwe-cam-toggle">${cvLoading ? '⏳ Запуск...' : cvActive ? '⏹ Остановить' : '▶ Включить трекер'}</button>
            <button type="button" class="fw-h-pill-btn" id="fwe-prev-toggle">${state.showPreview ? '👁 Скрыть видео' : '👁 Показать видео'}</button>
            ${cvActive ? '<button type="button" class="fw-h-pill-btn" id="fwe-recal-btn">🎯 Калибровка</button>' : ''}
            ${notifPerm === 'default' ? '<button type="button" class="fw-h-pill-btn" id="fwe-notif-btn">🔔 Уведомл.</button>' : ''}
          </div>
        </div>
      </div>
      <div class="fwe-kpis">
        <div class="fwe-kpi"><span class="fwe-kpi-val" data-role="ear-val">—</span><span class="fwe-kpi-lbl">Текущий EAR</span></div>
        <div class="fwe-kpi"><span class="fwe-kpi-val" data-role="blinks-val">${state.totalBlinks}</span><span class="fwe-kpi-lbl">Морганий</span></div>
        <div class="fwe-kpi"><span class="fwe-kpi-val" data-role="bpm-val">${getAverageBpm()}/м</span><span class="fwe-kpi-lbl">Частота</span></div>
        <div class="fwe-kpi"><span class="fwe-kpi-val" data-role="2020-val" style="color:#8ce0b3">${fmtMinSec(workRemainingSec)}</span><span class="fwe-kpi-lbl">До 20-20-20</span></div>
      </div>
            <div class="fwe-norm-bar">
        <button type="button" class="fw-h-pill-btn ${isAutoNorm ? 'on' : ''}" id="fwe-norm-mode">${isAutoNorm ? '🎯 От своей нормы' : '📏 Фикс. порог'}</button>
        <div class="fwe-step-grp">
          <span>${hasPersonal ? `Норма ~${Math.round(state.personalBaselineBpm)} →` : isAutoNorm ? `Сбор (${state.personalSamplesCount}/2м) ·` : 'Порог:'}</span>
          <button type="button" class="fwe-step-btn" id="fwe-norm-dec">−</button>
          <strong style="color:var(--text);min-width:32px;text-align:center">${activeThresh}/м</strong>
          <button type="button" class="fwe-step-btn" id="fwe-norm-inc">+</button>
        </div>
      </div>
            <div class="fwe-norm-bar">
        <button type="button" class="fw-h-pill-btn ${isAutoNorm ? 'on' : ''}" id="fwe-norm-mode">${isAutoNorm ? '🎯 От своей нормы' : '📏 Фикс. порог'}</button>
        <div class="fwe-step-grp">
          <span>${hasPersonal ? `Норма ~${Math.round(state.personalBaselineBpm)} →` : isAutoNorm ? `Сбор (${state.personalSamplesCount}/2м) ·` : 'Порог:'}</span>
          <button type="button" class="fwe-step-btn" id="fwe-norm-dec">−</button>
          <strong style="color:var(--text);min-width:32px;text-align:center">${activeThresh}/м</strong>
          <button type="button" class="fwe-step-btn" id="fwe-norm-inc">+</button>
        </div>
      </div>
      <div class="fwe-norm-bar">
        <span>Чувствительность век (EAR):</span>
        <div class="fwe-step-grp">
          <button type="button" class="fwe-step-btn" id="fwe-sens-dec" title="Менее чувствительно (меньше ложных срабатываний)">−</button>
          <strong style="color:var(--text);min-width:40px;text-align:center">${Math.round((state.sensitivity || 0.91) * 100)}%</strong>
          <button type="button" class="fwe-step-btn" id="fwe-sens-inc" title="Более чувствительно (ловит даже быстрые/неполные моргания)">+</button>
        </div>
      </div>
      <div class="fwe-chart-box"><div class="fwe-chart-hdr"><span>Частота моргания (порог: ${activeThresh}/мин)</span><span>Перерывов: ${state.breaksCompleted}</span></div><canvas id="fwe-chart"></canvas></div>
      <div class="fwe-ex-tabs">${EXERCISES.map((ex) => `<button type="button" class="he-mbtn ${ex.id === activeExerciseId ? 'active' : ''}" data-ex-id="${ex.id}">${ex.label}</button>`).join('')}</div>
      <div class="he-stage-cv" id="he-stage-box"><canvas id="he-canvas"></canvas><div class="he-overlay"><div class="he-cue" id="he-cue"></div><div class="he-timer" id="he-tmr"></div></div></div>
      <div class="he-desc">${curEx.desc}</div>
      <div class="he-foot-row">
        <button type="button" class="he-act-btn ${exerciseRunning ? 'fw-btn-warn' : 'fw-btn-rest'}" id="fwe-ex-run">${exerciseRunning ? '⏹ Остановить' : `⛶ На весь экран (${curEx.durationSec} сек)`}</button>
        <button type="button" class="he-rst-btn fw-btn-sec" id="fwe-2020-rst">↺ 20:00</button>
      </div>
    `;

    miniCanvas = paneEl.querySelector('#he-canvas');
    miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
    updateExerciseOverlayText();
    requestAnimationFrame(redrawMiniCanvas);

    if (cvActive && mediaStream) {
      const newVideo = paneEl.querySelector('#fwe-video');
      if (oldVideo && newVideo && oldVideo !== newVideo && newVideo.parentNode) {
        try { newVideo.parentNode.replaceChild(oldVideo, newVideo); } catch (e) {}
      }
      const vid = paneEl.querySelector('#fwe-video');
      if (vid) {
        if (vid.srcObject !== mediaStream) vid.srcObject = mediaStream;
        if (vid.paused) vid.play().catch(() => {});
        lastVideoTime = -1;
        scheduleHardwareFrameLoop();
      }
    }

    const camSel = paneEl.querySelector('#fwe-cam-select');
    if (camSel) camSel.onchange = (e) => { state.selectedDeviceId = e.target.value; saveState(); startCameraTracking(state.selectedDeviceId); };
    paneEl.querySelector('#fwe-cam-toggle').onclick = () => { if (!cvLoading) cvActive ? stopCameraTracking() : startCameraTracking(); };
    paneEl.querySelector('#fwe-prev-toggle').onclick = () => { state.showPreview = !state.showPreview; saveState(); if (!state.showPreview) clearOverlayCanvas(); renderPane(); };
    paneEl.querySelector('#fwe-recal-btn')?.addEventListener('click', () => startAutoCalibration(false));
    paneEl.querySelector('#fwe-notif-btn')?.addEventListener('click', requestNotificationPermissionByClick);
    paneEl.querySelector('#fwe-norm-mode').onclick = () => { state.blinkAlertMode = state.blinkAlertMode === 'auto' ? 'fixed' : 'auto'; saveState(); renderPane(); };
    paneEl.querySelector('#fwe-norm-dec').onclick = () => { state.blinkAlertMode = 'fixed'; state.targetBlinkBpm = Math.max(6, state.targetBlinkBpm - 1); saveState(); renderPane(); };
    paneEl.querySelector('#fwe-norm-inc').onclick = () => { state.blinkAlertMode = 'fixed'; state.targetBlinkBpm = Math.min(25, state.targetBlinkBpm + 1); saveState(); renderPane(); };
        paneEl.querySelector('#fwe-sens-dec').onclick = () => {
      state.sensitivity = Math.max(0.80, Number(((state.sensitivity || 0.91) - 0.01).toFixed(2)));
      if (adaptiveOpenEar > 0) {
        state.earThreshold = Number((adaptiveOpenEar * state.sensitivity).toFixed(3));
      }
      saveState();
      renderPane();
    };
    paneEl.querySelector('#fwe-sens-inc').onclick = () => {
      state.sensitivity = Math.min(0.96, Number(((state.sensitivity || 0.91) + 0.01).toFixed(2)));
      if (adaptiveOpenEar > 0) {
        state.earThreshold = Number((adaptiveOpenEar * state.sensitivity).toFixed(3));
      }
      saveState();
      renderPane();
    };
    paneEl.querySelectorAll('[data-ex-id]').forEach((btn) => { btn.onclick = () => { if (exerciseRunning) stopExercise(false); activeExerciseId = btn.dataset.exId; resetPursuitTrack(); renderPane(); }; });
    const stageBox = paneEl.querySelector('#he-stage-box');
    if (stageBox) stageBox.onclick = stageBox.ondblclick = () => { if (!exerciseRunning) startExercise(activeExerciseId, null, true); else if (!fsModal) openFullscreenOverlay(); };
    paneEl.querySelector('#fwe-ex-run').onclick = () => { exerciseRunning ? stopExercise(false) : startExercise(activeExerciseId, null, true); };
    paneEl.querySelector('#fwe-2020-rst').onclick = () => { hideBreakToast(); window.FlowHealthCore?.setTabAlert?.('eyes', false); timerPhase = 'work'; workRemainingSec = WORK_INTERVAL_SEC; syncTimerUI(); };

    updateLiveCvMetrics(true);
    syncTimerUI();
    requestAnimationFrame(drawBlinkChart);
  }

  navigator.mediaDevices?.addEventListener?.('devicechange', async () => { await refreshVideoDevices(mediaStream); if (paneEl && !document.hidden) renderPane(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (exerciseRunning || fsModal)) stopExercise(false); });
  document.addEventListener('click', () => {
    if (keepAliveCtx && keepAliveCtx.state === 'suspended') keepAliveCtx.resume().catch(() => {});
  });
  document.addEventListener('visibilitychange', () => {
    if (cvActive) {
      if (document.hidden) {
        startKeepAlive();
        timerWorker?.postMessage({ cmd: 'cv_start' });
      } else {
        timerWorker?.postMessage({ cmd: 'cv_stop' });
        if (keepAliveCtx && keepAliveCtx.state === 'suspended') keepAliveCtx.resume().catch(() => {});
        const vid = paneEl?.querySelector('#fwe-video');
        if (vid && vid.paused) vid.play().catch(() => {});
      }
    }
    if (!document.hidden) {
      if (wasHiddenAtBreak && timerPhase === 'breaking') wasHiddenAtBreak = false;
      updateLiveCvMetrics(true); syncTimerUI(); drawBlinkChart(); redrawMiniCanvas();
    }
  });
  window.addEventListener('beforeunload', () => {
    flushPartialMinute();
    stopKeepAlive();
    stopCameraTracks();
    if (faceLandmarker) { try { faceLandmarker.close(); } catch (e) {} }
    if (timerWorker) { timerWorker.postMessage({ cmd: 'stop' }); timerWorker.terminate(); }
    if (workerBlobUrl) URL.revokeObjectURL(workerBlobUrl);
  });

  window.FlowEyesDebug = {
    testLowBlinkAlert() { lastLowBlinkAlertTs = 0; triggerLowBlinkAlert(6, getActiveBlinkThreshold()); },
    getMetrics() {
      const prof = getQualityProfile();
      return {
        cvActive, delegate: currentDelegate, measuredFps, targetFps: TARGET_FPS,
        qualityLevel: prof.level, qualityLabel: prof.label, inputSize: `${prof.w}x${prof.h}`,
        avgInferMs: Number(avgInferMs.toFixed(1)), activeEyeMode, pointsPerEye: 16,
        selectedDeviceId: state.selectedDeviceId, availableCameras: videoDevices.length,
        blinkAlertMode: state.blinkAlertMode, activeBlinkThreshold: getActiveBlinkThreshold(),
        currentEar: Number(currentEar.toFixed(3)), earThreshold: Number(state.earThreshold.toFixed(3)),
        blendBlinkScore: Number(currentBlendBlink.toFixed(3)),
        totalBlinks: state.totalBlinks, currentMinuteBlinks
      };
    }
  };

  window.FlowHealthCore?.registerTab({
    id: 'eyes', label: 'Глаза', icon: '👁', defaultSub: '20:00',
    mount(container) {
      paneEl = container;
      createTimerWorker();
      refreshVideoDevices().then(() => { if (paneEl) renderPane(); });
      renderPane();
      if (!resizeObs && 'ResizeObserver' in window) {
        resizeObs = new ResizeObserver(() => requestAnimationFrame(redrawMiniCanvas));
        resizeObs.observe(container);
      }
      window.addEventListener('resize', redrawMiniCanvas);
    },
    onActivate() {
      syncTimerUI();
      requestAnimationFrame(drawBlinkChart);
      requestAnimationFrame(redrawMiniCanvas);
    }
  });
})();
