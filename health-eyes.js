/**
 * Модуль заботы о зрении «Глаза 20-20-20 + CV-трекер моргания» (health-eyes.js) — Часть 1/3
 * Оптимизировано: requestVideoFrameCallback (hardware sync), 60 FPS захват, 30 FPS фоновый Worker,
 * детектор скорости смыкания век (Velocity Impulse), Watchdog драйвера камеры и Zero-GC буферы.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v2';
  const MODEL_LOCAL_PATH = './models/face_landmarker.task';
  const MEDIAPIPE_ESM_URL = './vendor/mediapipe/vision_bundle.mjs';
  const MEDIAPIPE_WASM_URL = './vendor/mediapipe/wasm';
  const MEDIAPIPE_CDN_WASM = 'https://' + 'cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';

  const LEFT_EYE = { v1: [160, 144], v2: [159, 145], v3: [158, 153], left: 33, right: 133 };
  const RIGHT_EYE = { v1: [385, 380], v2: [386, 374], v3: [387, 373], left: 362, right: 263 };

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

  // --- 1. Состояние и персистентность (localStorage) ---
  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const def = {
      date: getTodayKey(),
      selectedDeviceId: '',
      earThreshold: 0.24,
      minBlinkFrames: 1,
      blinkAlertMode: 'auto',
      targetBlinkBpm: 12,
      personalBaselineBpm: 0,
      personalSamplesCount: 0,
      showPreview: true,
      autoStartExercise: true,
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
        earThreshold: Number.isFinite(raw.earThreshold) ? Math.min(0.35, Math.max(0.14, raw.earThreshold)) : 0.24,
        minBlinkFrames: raw.minBlinkFrames === 2 ? 2 : 1,
        blinkAlertMode: raw.blinkAlertMode === 'fixed' ? 'fixed' : 'auto',
        targetBlinkBpm: Number.isFinite(raw.targetBlinkBpm) ? Math.min(25, Math.max(6, Math.round(raw.targetBlinkBpm))) : 12,
        personalBaselineBpm: Number.isFinite(raw.personalBaselineBpm) ? Math.max(0, raw.personalBaselineBpm) : 0,
        personalSamplesCount: Number.isFinite(raw.personalSamplesCount) ? Math.max(0, Math.round(raw.personalSamplesCount)) : 0,
        showPreview: raw.showPreview !== false,
        autoStartExercise: raw.autoStartExercise !== false,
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

  // --- 2. Web Worker: таймер 20-20-20 + 30 FPS фоновый CV-тикер (33 мс) ---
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
          cvId = setInterval(() => { self.postMessage({ type: 'cv_tick' }); }, 33);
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
        if (document.hidden && cvActive) detectBackgroundFrame();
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
      const hasFreshSignal = !document.hidden || (Date.now() - lastBgSuccessTs < 2500);
      if (hasFreshSignal && (faceStatus === 'open' || faceStatus === 'blink')) {
        facePresentSecInMinute += deltaSec;
      }

      // Watchdog: если камера активна, но 4 секунды нет новых кадров -> автоперезапуск драйвера
      if (lastFrameArrivalTs > 0 && Date.now() - lastFrameArrivalTs > 4000 && !cvLoading && !watchdogRestarting) {
        triggerDriverWatchdogRecovery('Поток кадров с камеры завис — перезапуск...');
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
  // --- 4. Компьютерное зрение: Progressive Camera Probing + Hardware Frame Sync + Zero-GC ---
  let faceLandmarker = null;
  let landmarkerInitPromise = null;
  let modelUnloadTimer = 0;
  let currentDelegate = 'CPU';
  let cvLoading = false;
  let cvActive = false;
  let watchdogRestarting = false;
  let mediaStream = null;
  let imageCapturer = null;
  let bgGrabBusy = false;
  let lastBgSuccessTs = 0;
  let lastFrameArrivalTs = 0;
  let videoDevices = [];
  let rafId = 0;
  let vfcId = 0;
  let lastVideoTime = -1;
  let measuredFps = 0;
  let fpsFrameCounter = 0;
  let fpsLastCheckTs = 0;

  let currentEar = 0;
  let prevEar = 0;
  let prevEyeWidthNorm = 0;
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

  // Zero-GC кольцевой буфер последних 8 значений EAR (без создания массивов 60 раз в секунду)
  const EAR_RING_LEN = 8;
  const earRing = new Float32Array(EAR_RING_LEN);
  let earRingIdx = 0;
  let earRingCount = 0;

  let ambientLuma = 128;
  let frameCounter = 0;

  const PROC_W = 192;
  const PROC_H = 144;
  const procCanvas = document.createElement('canvas');
  procCanvas.width = PROC_W;
  procCanvas.height = PROC_H;
  const procCtx = procCanvas.getContext('2d', { alpha: false, willReadFrequently: true });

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

  function prepareInputSource(source, sampleBrightness = false) {
    if (!procCtx || !source) return null;
    try {
      procCtx.drawImage(source, 0, 0, PROC_W, PROC_H);
      if (sampleBrightness) {
        const data = procCtx.getImageData(32, 16, 128, 112).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 32) {
          sum += data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
          count += 1;
        }
        if (count > 0) {
          const curLuma = sum / count;
          ambientLuma = ambientLuma * 0.65 + curLuma * 0.35;
          if (curLuma < 7) {
            darkFrameStreak += 1;
            if (darkFrameStreak === 4) {
              setCvMessage('Камера передаёт чёрный кадр (проверьте шторку, освещение или переподключите камеру).', 'warn');
            } else if (darkFrameStreak === 8 && !watchdogRestarting) {
              triggerDriverWatchdogRecovery('Сбой автоэкспозиции камеры — мягкий перезапуск...');
            }
          } else {
            if (darkFrameStreak >= 4 && statusBanner.kind === 'warn') setCvMessage('', '');
            darkFrameStreak = 0;
          }
        }
      }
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
      return 'Доступ к камере запрещён в браузере или в настройках устройства. Разрешите камеру и повторите.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Камера не найдена. Проверьте подключение или выберите другую камеру из списка.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `Камера занята другим приложением (Zoom, Telegram, OBS, другая вкладка) или драйвер не отвечает${detail}.`;
    }
    if (name === 'OverconstrainedError') {
      return `Камера отклонила параметры потока${detail}. Попробуйте выбрать другую камеру.`;
    }
    if (name === 'AbortError') {
      return `Таймаут запуска камеры${detail}. Переподключите камеру или повторите попытку.`;
    }
    if (name === 'SecurityError' || !window.isSecureContext) {
      return 'Доступ к камере возможен только по HTTPS или на localhost.';
    }
    return `Ошибка камеры [${name || 'Error'}]${detail}.`;
  }

  function mapEngineError(err) {
    const msg = err?.message || String(err || 'Неизвестная ошибка');
    if (msg.includes('ModuleFactory')) {
      return 'Ошибка загрузки WASM-движка MediaPipe. Проверьте наличие интернета или файлы в vendor/mediapipe/wasm/.';
    }
    return `Ошибка запуска нейросети зрения: ${msg}`;
  }

  async function refreshVideoDevices(activeStream = null) {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      videoDevices = all
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Камера #${idx + 1}`
        }));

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

  // Прогрессивный захват: от суперпростого (гарантированный запуск на любом телефоне/вебке) к максимальному FPS
  async function acquireProgressiveCameraStream(preferredDeviceId = '') {
    const attempts = [];

    // 1. Если выбрана конкретная камера — пробуем её без жёстких ограничений, чтобы не словить OverconstrainedError
    if (preferredDeviceId) {
      attempts.push({ video: { deviceId: { exact: preferredDeviceId } }, audio: false });
      attempts.push({ video: { deviceId: { ideal: preferredDeviceId } }, audio: false });
    }

    // 2. Фронтальная камера для смартфонов/планшетов без жёстких рамок
    attempts.push({ video: { facingMode: { ideal: 'user' } }, audio: false });

    // 3. Самый базовый запрос — работает на 100% старых USB-камер и мобильных браузеров
    attempts.push({ video: true, audio: false });

    let stream = null;
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        break;
      } catch (err) {
        lastErr = err;
        if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError' || err?.name === 'SecurityError') {
          throw err;
        }
      }
    }

    // 4. Перебор всех доступных камер, если дефолтная занята
    if (!stream) {
      const devs = await refreshVideoDevices();
      for (const dev of devs) {
        if (!dev.deviceId || dev.deviceId === preferredDeviceId) continue;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: dev.deviceId } }, audio: false });
          break;
        } catch (err) {
          lastErr = err;
        }
      }
    }

    if (!stream) throw lastErr || new Error('No working video stream');

    // 5. Мягкий апгрейд уже работающего трека до максимального FPS и оптимального разрешения (если драйвер умеет)
    const track = stream.getVideoTracks()[0];
    if (track?.applyConstraints) {
      const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
      const maxFps = caps.frameRate?.max ? Math.min(60, Math.max(24, caps.frameRate.max)) : 30;
      const upgradeSteps = [
        { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: maxFps } },
        { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: maxFps } },
        { frameRate: { ideal: maxFps } }
      ];
      for (const step of upgradeSteps) {
        try {
          await track.applyConstraints(step);
          break;
        } catch (e) {
          // Если слабая вебка или телефон отклонили — тихо остаёмся на рабочем потоке
        }
      }
    }

    return stream;
  }

  function waitForVideoFrameReady(video, timeoutMs = 4500) {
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
        { fileset: { wasmLoaderPath: `${baseDir}/vision_wasm_internal.js`, wasmBinaryPath: `${baseDir}/vision_wasm_internal.wasm` }, delegates: ['CPU'] },
        { fileset: { wasmLoaderPath: `${baseDir}/vision_wasm_nosimd_internal.js`, wasmBinaryPath: `${baseDir}/vision_wasm_nosimd_internal.wasm` }, delegates: ['CPU'] },
        { fileset: async () => FilesetResolver.forVisionTasks(MEDIAPIPE_CDN_WASM), delegates: ['CPU'] }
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
              outputFaceBlendshapes: false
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

  function calcSingleEyeEAR(landmarks, idx) {
    const pLeft = landmarks[idx.left];
    const pRight = landmarks[idx.right];
    const p1a = landmarks[idx.v1[0]], p1b = landmarks[idx.v1[1]];
    const p2a = landmarks[idx.v2[0]], p2b = landmarks[idx.v2[1]];
    const p3a = landmarks[idx.v3[0]], p3b = landmarks[idx.v3[1]];
    if (!pLeft || !pRight || !p1a || !p1b || !p2a || !p2b || !p3a || !p3b) return 0;

    const horiz = Math.hypot(pLeft.x - pRight.x, pLeft.y - pRight.y);
    if (horiz <= 1e-5) return 0;

    const v1 = Math.hypot(p1a.x - p1b.x, p1a.y - p1b.y);
    const v2 = Math.hypot(p2a.x - p2b.x, p2a.y - p2b.y);
    const v3 = Math.hypot(p3a.x - p3b.x, p3a.y - p3b.y);
    return (v1 + v2 + v3) / (3 * horiz);
  }

  function processDetectionResult(landmarks) {
    const now = performance.now();
    const leftEar = calcSingleEyeEAR(landmarks, LEFT_EYE);
    const rightEar = calcSingleEyeEAR(landmarks, RIGHT_EYE);

    const earDiff = Math.abs(leftEar - rightEar);
    currentEar = earDiff > 0.065 ? Math.max(leftEar, rightEar) : (leftEar + rightEar) * 0.5;

    const leftWidthNorm = Math.hypot(landmarks[LEFT_EYE.left].x - landmarks[LEFT_EYE.right].x, landmarks[LEFT_EYE.left].y - landmarks[LEFT_EYE.right].y);
    const rightWidthNorm = Math.hypot(landmarks[RIGHT_EYE.left].x - landmarks[RIGHT_EYE.right].x, landmarks[RIGHT_EYE.left].y - landmarks[RIGHT_EYE.right].y);
    const eyeWidthNorm = Math.max(leftWidthNorm, rightWidthNorm);

    if (eyeWidthNorm < 0.036) {
      faceStatus = 'too_far';
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
      prevEar = currentEar;
      prevEyeWidthNorm = eyeWidthNorm;
      return;
    }

    frameCounter += 1;
    const isCloseUp = eyeWidthNorm > 0.135;

    if (prevEyeWidthNorm > 0 && Math.abs(eyeWidthNorm - prevEyeWidthNorm) > 0.014) {
      fastAdaptFrames = 12;
    }
    prevEyeWidthNorm = eyeWidthNorm;

    const pBridge = landmarks[168], pNose = landmarks[1], pChin = landmarks[152];
    const noseSpan = (pBridge && pChin) ? Math.max(0.01, pChin.y - pBridge.y) : 0.1;
    const pitchRatio = (pBridge && pNose) ? (pNose.y - pBridge.y) / noseSpan : 0.45;
    const isLookingDown = pitchRatio > 0.55;

    if (calibSamples.length < CALIBRATION_TARGET_FRAMES && currentEar > 0.14) {
      calibSamples.push(currentEar);
      calibLumaSum += ambientLuma;
      if (calibSamples.length === 1) {
        adaptiveOpenEar = currentEar;
        state.earThreshold = Math.min(0.35, Math.max(0.15, Number((currentEar * 0.81).toFixed(3))));
        setCvMessage('', '');
      } else if (calibSamples.length >= CALIBRATION_TARGET_FRAMES) {
        const sorted = [...calibSamples].sort((a, b) => a - b);
        const openEarRef = sorted[Math.floor(sorted.length * 0.75)] || sorted[sorted.length - 1];
        ambientLuma = calibLumaSum / CALIBRATION_TARGET_FRAMES;
        adaptiveOpenEar = openEarRef;
        state.minBlinkFrames = ambientLuma < 72 ? 2 : 1;
        state.earThreshold = Math.min(0.35, Math.max(0.15, Number((openEarRef * 0.81).toFixed(3))));
        saveState();
      }
    }

    if (frameCounter % 60 === 0) {
      const nextFrames = ambientLuma < 70 ? 2 : 1;
      if (nextFrames !== state.minBlinkFrames) {
        state.minBlinkFrames = nextFrames;
        saveState();
      }
    }

    const earDelta = prevEar > 0 ? currentEar - prevEar : 0;
    const isSteady = Math.abs(earDelta) < 0.014;

    if (isLookingDown && isSteady && currentEar > 0.13) {
      if (!downLookStartTs) downLookStartTs = now;
      if (now - downLookStartTs > 650) {
        adaptiveOpenEar = adaptiveOpenEar * 0.85 + currentEar * 0.15;
        state.earThreshold = Math.min(0.35, Math.max(0.14, Number((adaptiveOpenEar * 0.81).toFixed(3))));
      }
    } else {
      downLookStartTs = 0;
      if (!isCurrentlyBlinking && earDelta >= -0.006 && Math.abs(earDelta) < 0.018 && currentEar > 0.15) {
        const isFast = fastAdaptFrames > 0;
        if (isFast) fastAdaptFrames -= 1;
        const alpha = isFast ? 0.45 : (isCloseUp ? 0.16 : 0.08);
        adaptiveOpenEar = adaptiveOpenEar > 0 ? adaptiveOpenEar * (1 - alpha) + currentEar * alpha : currentEar;
        const ratio = isCloseUp ? 0.84 : 0.81;
        const targetThreshold = Math.min(0.35, Math.max(0.15, adaptiveOpenEar * ratio));
        const threshBlend = isFast ? 0.5 : 0.2;
        state.earThreshold = Number((state.earThreshold * (1 - threshBlend) + targetThreshold * threshBlend).toFixed(3));
      }
    }

    pushEarRing(currentEar);
    const recentPeakEar = getPeakEarRing();

    const isBelowAbsThreshold = currentEar > 0 && currentEar < state.earThreshold;
    const dipRatio = recentPeakEar > 0.16 ? (recentPeakEar - currentEar) / recentPeakEar : 0;
    const isSharpDip = dipRatio >= (isCloseUp ? 0.12 : 0.14);

    // Детектор сверхбыстрого импульса смыкания век (ловит 1-кадровые моргания даже в полумраке)
    const dropVelocity = prevEar > 0 ? (prevEar - currentEar) : 0;
    const isFastImpulse = dropVelocity >= 0.042 && adaptiveOpenEar > 0 && currentEar < adaptiveOpenEar * 0.87;

    const isEyeClosed = isBelowAbsThreshold || isSharpDip || isFastImpulse;
    const reqFrames = (isFastImpulse || isCloseUp || state.minBlinkFrames !== 2) ? 1 : 2;

    if (isEyeClosed) {
      if (closedFrameStreak === 0) blinkStartTs = now;
      closedFrameStreak += 1;
      const closedMs = now - blinkStartTs;
      if (closedMs > 480) {
        isCurrentlyBlinking = false;
        faceStatus = 'open';
      } else if (closedFrameStreak >= reqFrames && !isCurrentlyBlinking) {
        isCurrentlyBlinking = true;
        faceStatus = 'blink';
      }
    } else {
      const blinkDurMs = blinkStartTs > 0 ? now - blinkStartTs : 0;
      if (isCurrentlyBlinking && closedFrameStreak >= reqFrames && blinkDurMs >= 25 && blinkDurMs <= 480) {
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
    setCvMessage(reasonMsg || 'Перезапуск потока камеры...', 'warn');
    const savedDevId = state.selectedDeviceId;
    try {
      stopCameraTracks();
      await new Promise((r) => setTimeout(r, 350));
      if (!cvActive) return;
      mediaStream = await acquireProgressiveCameraStream(savedDevId);
      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack && typeof window.ImageCapture === 'function') {
        try { imageCapturer = new window.ImageCapture(videoTrack); } catch (e) { imageCapturer = null; }
      }
      const video = paneEl?.querySelector('#fwe-video');
      if (video) {
        video.srcObject = mediaStream;
        await video.play();
        await waitForVideoFrameReady(video, 4000);
      }
      lastFrameArrivalTs = Date.now();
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

  async function startCameraTracking(overrideDeviceId = null) {
    if (cvLoading) return;
    if (cvActive) stopCameraTracking();
    if (!window.isSecureContext) {
      setCvMessage('Требуется HTTPS или localhost для доступа к камере.', 'err');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCvMessage('Ваш браузер не поддерживает API захвата камеры (getUserMedia).', 'err');
      return;
    }

    const targetDevId = typeof overrideDeviceId === 'string' ? overrideDeviceId : state.selectedDeviceId;
    cvLoading = true;
    setCvMessage('Подключение камеры...', 'info');
    renderPane();

    try {
      mediaStream = await acquireProgressiveCameraStream(targetDevId);
      await refreshVideoDevices(mediaStream);

      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cvActive && !watchdogRestarting) {
            stopCameraTracking();
            setCvMessage('Соединение с камерой было прервано системой.', 'warn');
            renderPane();
          }
        };
        if (typeof window.ImageCapture === 'function') {
          try { imageCapturer = new window.ImageCapture(videoTrack); } catch (icErr) { imageCapturer = null; }
        }
      }

      const video = paneEl?.querySelector('#fwe-video');
      if (!video) throw new Error('Video element not mounted');
      video.srcObject = mediaStream;
      await video.play();
      await waitForVideoFrameReady(video, 4500);
    } catch (camErr) {
      cvLoading = false;
      cvActive = false;
      stopCameraTracks();
      await refreshVideoDevices();
      setCvMessage(mapCameraError(camErr), 'err');
      renderPane();
      return;
    }

    if (!faceLandmarker) {
      setCvMessage('Загрузка локальной модели зрения...', 'info');
      renderPane();
    }

    try {
      await initFaceLandmarker();
    } catch (engineErr) {
      cvLoading = false;
      cvActive = false;
      stopCameraTracks();
      setCvMessage(mapEngineError(engineErr), 'err');
      renderPane();
      return;
    }

    cvActive = true;
    cvLoading = false;
    lastVideoTime = -1;
    closedFrameStreak = 0;
    blinkStartTs = 0;
    downLookStartTs = 0;
    darkFrameStreak = 0;
    isCurrentlyBlinking = false;
    adaptiveOpenEar = 0;
    prevEar = 0;
    prevEyeWidthNorm = 0;
    fastAdaptFrames = 12;
    resetEarRing();
    facePresentSecInMinute = 0;
    lastBgSuccessTs = Date.now();
    lastFrameArrivalTs = Date.now();
    fpsLastCheckTs = performance.now();
    fpsFrameCounter = 0;
    measuredFps = 0;
    resetUiCache();
    if (!sessionStartTs) sessionStartTs = Date.now();

    startAutoCalibration(true);
    setCvMessage('', '');
    renderPane();
    scheduleHardwareFrameLoop();
    timerWorker?.postMessage({ cmd: 'cv_start' });
  }

  function stopCameraTracks() {
    cancelAnimationFrame(rafId);
    rafId = 0;
    const video = paneEl?.querySelector('#fwe-video');
    if (video && vfcId && typeof video.cancelVideoFrameCallback === 'function') {
      try { video.cancelVideoFrameCallback(vfcId); } catch (e) {}
    }
    vfcId = 0;
    imageCapturer = null;
    bgGrabBusy = false;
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
    prevEar = 0;
    prevEyeWidthNorm = 0;
    fastAdaptFrames = 0;
    resetEarRing();
    faceStatus = 'off';
    currentEar = 0;
    measuredFps = 0;
    closedFrameStreak = 0;
    blinkStartTs = 0;
    downLookStartTs = 0;
    darkFrameStreak = 0;
    lastFrameArrivalTs = 0;
    isCurrentlyBlinking = false;
    stopCameraTracks();
    timerWorker?.postMessage({ cmd: 'cv_stop' });
    scheduleModelMemoryCleanup();
    renderPane();
  }

  function trackFpsTick(nowMs) {
    fpsFrameCounter += 1;
    if (nowMs - fpsLastCheckTs >= 1000) {
      measuredFps = Math.round((fpsFrameCounter * 1000) / (nowMs - fpsLastCheckTs));
      fpsFrameCounter = 0;
      fpsLastCheckTs = nowMs;
    }
  }

  function runInferenceOnCanvas(canvasEl, tsNow = performance.now()) {
    if (!canvasEl || !faceLandmarker) return;
    lastFrameArrivalTs = Date.now();
    trackFpsTick(tsNow);
    const res = faceLandmarker.detectForVideo(canvasEl, tsNow);
    if (res?.faceLandmarks?.length > 0) {
      processDetectionResult(res.faceLandmarks[0]);
    } else {
      faceStatus = 'no_face';
      currentEar = 0;
      closedFrameStreak = 0;
      blinkStartTs = 0;
      isCurrentlyBlinking = false;
    }
  }

  async function detectBackgroundFrame() {
    if (!cvActive || !faceLandmarker || bgGrabBusy) return;
    const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 60 === 0);

    if (imageCapturer) {
      bgGrabBusy = true;
      try {
        const bitmap = await imageCapturer.grabFrame();
        if (!cvActive) { bitmap.close(); return; }
        const prepared = prepareInputSource(bitmap, shouldSampleLuma);
        bitmap.close();
        if (prepared) {
          runInferenceOnCanvas(prepared, performance.now());
          lastBgSuccessTs = Date.now();
        }
      } catch (e) {
        const video = paneEl?.querySelector('#fwe-video');
        if (video && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          const prepared = prepareInputSource(video, shouldSampleLuma);
          if (prepared) {
            runInferenceOnCanvas(prepared, performance.now());
            lastBgSuccessTs = Date.now();
          }
        }
      } finally {
        bgGrabBusy = false;
      }
      return;
    }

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

  // Аппаратная синхронизация кадров (requestVideoFrameCallback) с fallback на requestAnimationFrame
  function scheduleHardwareFrameLoop() {
    if (!cvActive) return;
    const video = paneEl?.querySelector('#fwe-video');
    if (video && typeof video.requestVideoFrameCallback === 'function') {
      const onVideoFrame = (nowMs) => {
        if (!cvActive) return;
        if (!document.hidden && !fsModal && video.readyState >= 2) {
          try {
            const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 60 === 0);
            const prepared = prepareInputSource(video, shouldSampleLuma);
            if (prepared) {
              runInferenceOnCanvas(prepared, nowMs);
              lastBgSuccessTs = Date.now();
            }
          } catch (e) {}
          updateLiveCvMetrics(false);
        }
        vfcId = video.requestVideoFrameCallback(onVideoFrame);
      };
      vfcId = video.requestVideoFrameCallback(onVideoFrame);
      return;
    }

    const onAnimFrame = (nowMs) => {
      if (!cvActive) return;
      if (!document.hidden && !fsModal && video && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        try {
          const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 60 === 0);
          const prepared = prepareInputSource(video, shouldSampleLuma);
          if (prepared) {
            runInferenceOnCanvas(prepared, nowMs);
            lastBgSuccessTs = Date.now();
          }
        } catch (e) {}
        updateLiveCvMetrics(false);
      }
      rafId = requestAnimationFrame(onAnimFrame);
    };
    rafId = requestAnimationFrame(onAnimFrame);
  }

  // --- 5. Визуализация метрик и график частоты моргания ---
  let uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' };
  function resetUiCache() { uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' }; }

  function getAverageBpm() {
    if (state.minuteHistory.length > 0) {
      const sum = state.minuteHistory.reduce((acc, p) => acc + p.bpm, 0);
      return Math.round(sum / state.minuteHistory.length);
    }
    if (cvActive && sessionStartTs) {
      const elapsedMin = Math.max(1 / 6, (Date.now() - sessionStartTs) / 60000);
      return Math.round(currentMinuteBlinks / elapsedMin);
    }
    return 0;
  }

  function updateLiveCvMetrics(force = false) {
    if (!paneEl) return;
    if (force) resetUiCache();

    const earStr = cvActive && currentEar > 0 ? currentEar.toFixed(2) : '—';
    if (earStr !== uiCache.ear) {
      uiCache.ear = earStr;
      const earEl = paneEl.querySelector('[data-role="ear-val"]');
      if (earEl) earEl.textContent = earStr;
    }

    const blinksStr = String(state.totalBlinks);
    if (blinksStr !== uiCache.blinks) {
      uiCache.blinks = blinksStr;
      const blinksEl = paneEl.querySelector('[data-role="blinks-val"]');
      if (blinksEl) blinksEl.textContent = blinksStr;
    }

    const avgBpm = getAverageBpm();
    const activeThresh = getActiveBlinkThreshold();
    const bpmStr = `${avgBpm}/м`;
    const bpmColor = (cvActive || state.minuteHistory.length > 0) && avgBpm > 0 && avgBpm < activeThresh ? 'var(--w2)' : 'var(--text)';
    if (bpmStr !== uiCache.bpm || bpmColor !== uiCache.bpmColor) {
      uiCache.bpm = bpmStr;
      uiCache.bpmColor = bpmColor;
      const bpmEl = paneEl.querySelector('[data-role="bpm-val"]');
      if (bpmEl) { bpmEl.textContent = bpmStr; bpmEl.style.color = bpmColor; }
    }

    const fpsTag = measuredFps > 0 ? ` · ${measuredFps} FPS` : '';
    const autoStr = cvActive
      ? `EAR: ${state.earThreshold.toFixed(2)} · ${state.minBlinkFrames === 2 ? '🌙 Темно' : '☀️ Светло'}${fpsTag}`
      : 'Автонастройка при запуске';
    if (autoStr !== uiCache.auto) {
      uiCache.auto = autoStr;
      const autoInfoEl = paneEl.querySelector('[data-role="auto-info"]');
      if (autoInfoEl) autoInfoEl.textContent = autoStr;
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
      ctx.fillText(pts.length === 1 ? `Текущая минута: ${pts[0].bpm} морг./мин` : 'Включите камеру для графика частоты моргания', w / 2, h / 2 + 4);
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

  // --- 6. Полноэкранный canvas-тренажёр для глаз (4 режима) ---
  let activeExerciseId = 'pursuit';
  let exerciseRunning = false;
  let exerciseStartMs = 0;
  let exerciseElapsedSec = 0;
  let exerciseTotalSec = 25;
  let exerciseRaf = 0;
  let exerciseLastFrameMs = 0;

  let miniCanvas = null, miniCtx = null, fsModal = null, fsCanvas = null, fsCtx = null;
  const pursuitState = { waypoints: [], segIdx: 0, segProgress: 0, trail: [] };

  function makeNextWaypoint(prevPt) {
    let nx = 0.15 + Math.random() * 0.70, ny = 0.16 + Math.random() * 0.68;
    if (prevPt) {
      let tries = 0;
      while (Math.hypot(nx - prevPt.x, ny - prevPt.y) < 0.36 && tries < 8) {
        nx = 0.14 + Math.random() * 0.72; ny = 0.15 + Math.random() * 0.70; tries += 1;
      }
    }
    return { x: nx, y: ny, dur: 2.0 + Math.random() * 0.8 };
  }

  function resetPursuitTrack() {
    pursuitState.waypoints = [];
    let last = { x: 0.5, y: 0.5, dur: 2.0 };
    pursuitState.waypoints.push(last);
    for (let i = 0; i < 6; i++) { last = makeNextWaypoint(last); pursuitState.waypoints.push(last); }
    pursuitState.segIdx = 0; pursuitState.segProgress = 0; pursuitState.trail = [];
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
          targetCtx.lineWidth = 1.2; targetCtx.beginPath(); targetCtx.arc(cx, cy, maxRing * scale, 0, Math.PI * 2); targetCtx.stroke();
        });
      }
      const minR = isFullscreen ? 2.4 : 3.2, maxR = isFullscreen ? 68 : 19;
      drawOrb(cx, cy, minR + depthCurve * (maxR - minR), 'rgba(104, 184, 142, 0.95)', 'rgba(56, 189, 248, 0.35)');
    } else {
      pursuitState.trail = [];
      targetCtx.fillStyle = 'rgba(4, 7, 13, 0.84)'; targetCtx.fillRect(0, 0, w, h);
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
    return 'Пальминг: закройте глаза тёплыми ладонями и расслабьтесь 🤲';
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
    activeExerciseId = ex.id; exerciseTotalSec = customDurationSec || ex.durationSec; exerciseElapsedSec = 0;
    resetPursuitTrack(); exerciseRunning = true; exerciseStartMs = performance.now(); exerciseLastFrameMs = exerciseStartMs;
    if (openFs) openFullscreenOverlay();
    renderPane();
    if (!exerciseRaf) exerciseRaf = requestAnimationFrame(exerciseAnimLoop);
  }

  function stopExercise(completed = false) {
    const wasBreaking = timerPhase === 'breaking';
    exerciseRunning = false; exerciseElapsedSec = 0; pursuitState.trail = [];
    cancelAnimationFrame(exerciseRaf); exerciseRaf = 0; closeFullscreenOverlay();
    if (completed) {
      if (wasBreaking) { completeBreak(); return; }
      state.breaksCompleted += 1; saveState(); window.FlowHealthCore?.playSoftCue?.();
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
      .fwe-vid-wrap.hidden-prev video { opacity: 0; }
      .fwe-vid-wrap video { width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); transition: opacity .2s; }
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
      .he-stage-cv { position: relative; width: 100%; height: 112px; flex-shrink: 0; border-radius: 14px; background: radial-gradient(circle at 50% 50%, rgba(16, 38, 29, .85) 0%, rgba(9, 13, 22, .94) 100%); border: 1px solid rgba(104, 184, 142, .32); overflow: hidden; cursor: pointer; }
      .he-stage-cv canvas { width: 100%; height: 100%; display: block; }
      .he-overlay { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 10px; text-align: center; pointer-events: none; }
      .he-cue { font-size: 12px; font-weight: 600; color: #eaf8f0; text-shadow: 0 2px 10px rgba(0, 0, 0, .9); }
      .he-timer { font-size: 10.5px; font-weight: 600; color: #8ce0b3; font-variant-numeric: tabular-nums; background: rgba(0, 0, 0, .55); padding: 2px 9px; border-radius: 8px; border: 1px solid rgba(104, 184, 142, .38); }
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

    const camSelectHtml = videoDevices.length > 1
      ? `<select class="fwe-cam-sel" id="fwe-cam-select">${videoDevices.map((d) => `<option value="${escHtml(d.deviceId)}" ${d.deviceId === state.selectedDeviceId ? 'selected' : ''}>📷 ${escHtml(d.label)}</option>`).join('')}</select>`
      : '';

    paneEl.innerHTML = `
      <div class="fwe-privacy"><span>🔒</span><span>Видео обрабатывается <strong>локально в вашем браузере</strong> и никуда не отправляется.</span></div>
      <div class="fwe-alert ${statusBanner.kind}" data-role="cv-alert" style="display:${statusBanner.text ? 'block' : 'none'}">${escHtml(statusBanner.text)}</div>
      <div class="fwe-cam-box">
        <div class="fwe-vid-wrap ${state.showPreview ? '' : 'hidden-prev'}">
          <video id="fwe-video" playsinline muted></video>
          <div class="fwe-vid-stub" style="display:${cvActive && state.showPreview ? 'none' : 'flex'}"><span>${cvActive ? '🙈 Превью скрыто' : '📷 Камера выкл.'}</span></div>
        </div>
        <div class="fwe-cam-ctrl">
          <div class="fw-h-row"><span class="fwe-st-badge off" data-role="face-status">Камера выкл.</span><span class="fw-h-muted" data-role="auto-info" style="font-size:10px">Автонастройка при запуске</span></div>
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
      <div class="fwe-chart-box"><div class="fwe-chart-hdr"><span>Частота моргания (порог: ${activeThresh}/мин)</span><span>Перерывов: ${state.breaksCompleted}</span></div><canvas id="fwe-chart"></canvas></div>
      <div class="fwe-ex-tabs">${EXERCISES.map((ex) => `<button type="button" class="he-mbtn ${ex.id === activeExerciseId ? 'active' : ''}" data-ex-id="${ex.id}">${ex.label}</button>`).join('')}</div>
      <div class="he-stage-cv" id="he-stage-box"><canvas id="he-canvas"></canvas><div class="he-overlay"><div class="he-cue" id="he-cue"></div><div class="he-timer" id="he-tmr"></div></div></div>
      <div class="he-desc">${curEx.desc}</div>
      <div class="he-foot-row">
        <button type="button" class="he-act-btn ${exerciseRunning ? 'fw-btn-warn' : 'fw-btn-rest'}" id="fwe-ex-run">${exerciseRunning ? '⏹ Остановить' : `⛶ На весь экран (${curEx.durationSec} сек)`}</button>
        <button type="button" class="he-rst-btn fw-btn-sec" id="fwe-2020-rst">↺ 20:00</button>
      </div>
    `;

    miniCanvas = paneEl.querySelector('#he-canvas'); miniCtx = miniCanvas ? miniCanvas.getContext('2d') : null;
    updateExerciseOverlayText(); requestAnimationFrame(redrawMiniCanvas);
    if (cvActive && mediaStream) {
      const vid = paneEl.querySelector('#fwe-video');
      if (vid && vid.srcObject !== mediaStream) { vid.srcObject = mediaStream; vid.play().catch(() => {}); }
    }
    const camSel = paneEl.querySelector('#fwe-cam-select');
    if (camSel) camSel.onchange = (e) => { state.selectedDeviceId = e.target.value; saveState(); startCameraTracking(state.selectedDeviceId); };
    paneEl.querySelector('#fwe-cam-toggle').onclick = () => { if (!cvLoading) cvActive ? stopCameraTracking() : startCameraTracking(); };
    paneEl.querySelector('#fwe-prev-toggle').onclick = () => { state.showPreview = !state.showPreview; saveState(); renderPane(); };
    paneEl.querySelector('#fwe-recal-btn')?.addEventListener('click', () => startAutoCalibration(false));
    paneEl.querySelector('#fwe-notif-btn')?.addEventListener('click', requestNotificationPermissionByClick);
    paneEl.querySelector('#fwe-norm-mode').onclick = () => { state.blinkAlertMode = state.blinkAlertMode === 'auto' ? 'fixed' : 'auto'; saveState(); renderPane(); };
    paneEl.querySelector('#fwe-norm-dec').onclick = () => { state.blinkAlertMode = 'fixed'; state.targetBlinkBpm = Math.max(6, state.targetBlinkBpm - 1); saveState(); renderPane(); };
    paneEl.querySelector('#fwe-norm-inc').onclick = () => { state.blinkAlertMode = 'fixed'; state.targetBlinkBpm = Math.min(25, state.targetBlinkBpm + 1); saveState(); renderPane(); };
    paneEl.querySelectorAll('[data-ex-id]').forEach((btn) => { btn.onclick = () => { if (exerciseRunning) stopExercise(false); activeExerciseId = btn.dataset.exId; resetPursuitTrack(); renderPane(); }; });
    const stageBox = paneEl.querySelector('#he-stage-box');
    if (stageBox) stageBox.onclick = stageBox.ondblclick = () => { if (!exerciseRunning) startExercise(activeExerciseId, null, true); else if (!fsModal) openFullscreenOverlay(); };
    paneEl.querySelector('#fwe-ex-run').onclick = () => { exerciseRunning ? stopExercise(false) : startExercise(activeExerciseId, null, true); };
    paneEl.querySelector('#fwe-2020-rst').onclick = () => { hideBreakToast(); window.FlowHealthCore?.setTabAlert?.('eyes', false); timerPhase = 'work'; workRemainingSec = WORK_INTERVAL_SEC; syncTimerUI(); };

    updateLiveCvMetrics(true); syncTimerUI(); requestAnimationFrame(drawBlinkChart);
  }

  function scheduleModelPreload() {
    if (faceLandmarker || landmarkerInitPromise) return;
    const warmup = () => { if (!document.hidden && !faceLandmarker) initFaceLandmarker().catch(() => {}); };
    'requestIdleCallback' in window ? requestIdleCallback(warmup, { timeout: 3500 }) : setTimeout(warmup, 2500);
  }

  navigator.mediaDevices?.addEventListener?.('devicechange', async () => { await refreshVideoDevices(mediaStream); if (paneEl && !document.hidden) renderPane(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (exerciseRunning || fsModal)) stopExercise(false); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (wasHiddenAtBreak && timerPhase === 'breaking') wasHiddenAtBreak = false;
      updateLiveCvMetrics(true); syncTimerUI(); drawBlinkChart(); redrawMiniCanvas();
    }
  });
  window.addEventListener('beforeunload', () => {
    flushPartialMinute();
    stopCameraTracks();
    if (faceLandmarker) { try { faceLandmarker.close(); } catch (e) {} }
    if (timerWorker) { timerWorker.postMessage({ cmd: 'stop' }); timerWorker.terminate(); }
    if (workerBlobUrl) URL.revokeObjectURL(workerBlobUrl);
  });

  window.FlowEyesDebug = {
    testLowBlinkAlert() { lastLowBlinkAlertTs = 0; triggerLowBlinkAlert(6, getActiveBlinkThreshold()); },
    getMetrics() {
      return {
        cvActive, delegate: currentDelegate, measuredFps, hasImageCapture: Boolean(imageCapturer),
        selectedDeviceId: state.selectedDeviceId, availableCameras: videoDevices.length,
        blinkAlertMode: state.blinkAlertMode, activeBlinkThreshold: getActiveBlinkThreshold(),
        currentEar: Number(currentEar.toFixed(3)), earThreshold: Number(state.earThreshold.toFixed(3)),
        totalBlinks: state.totalBlinks, currentMinuteBlinks
      };
    }
  };

  window.FlowHealthCore?.registerTab({
    id: 'eyes', label: 'Глаза', icon: '👁', defaultSub: '20:00',
    mount(container) {
      paneEl = container; createTimerWorker(); scheduleModelPreload();
      refreshVideoDevices().then(() => { if (paneEl) renderPane(); });
      renderPane();
      if (!resizeObs && 'ResizeObserver' in window) { resizeObs = new ResizeObserver(() => requestAnimationFrame(redrawMiniCanvas)); resizeObs.observe(container); }
      window.addEventListener('resize', redrawMiniCanvas);
    },
    onActivate() { syncTimerUI(); requestAnimationFrame(drawBlinkChart); requestAnimationFrame(redrawMiniCanvas); }
  });
})();
