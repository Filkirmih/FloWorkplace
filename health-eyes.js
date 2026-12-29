/**
 * Модуль заботы о зрении «Глаза 20-20-20 + CV-трекер моргания» (health-eyes.js)
 * Патч стабильности камеры и производительности (~12 FPS инференс, защита Watchdog).
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v2';
  const MODEL_LOCAL_PATH = './models/face_landmarker.task';
  const MEDIAPIPE_ESM_URL = './vendor/mediapipe/vision_bundle.mjs';
  const MEDIAPIPE_WASM_URL = './vendor/mediapipe/wasm';
  const MEDIAPIPE_CDN_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';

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
      earThreshold: 0.23,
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
        earThreshold: Number.isFinite(raw.earThreshold) ? Math.min(0.28, Math.max(0.14, raw.earThreshold)) : 0.23,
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

  // --- 2. Web Worker: таймер 20-20-20 + экономный фоновый CV-тикер (~9 FPS) ---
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
          cvId = setInterval(() => { self.postMessage({ type: 'cv_tick' }); }, 110);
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
      const hasFreshSignal = !document.hidden || (Date.now() - lastBgSuccessTs < 3000);
      if (hasFreshSignal && (faceStatus === 'open' || faceStatus === 'blink')) {
        facePresentSecInMinute += deltaSec;
      }

      const trackLive = mediaStream?.getVideoTracks?.()[0]?.readyState === 'live';
      if (lastFrameArrivalTs > 0 && Date.now() - lastFrameArrivalTs > 14000 && !cvLoading && !watchdogRestarting) {
        if (trackLive && !document.hidden) {
          lastFrameArrivalTs = Date.now();
        } else {
          triggerDriverWatchdogRecovery('Поток кадров с камеры завис — перезапуск...');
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
        const leftData = procCtx.getImageData(4, 12, 36, 120).data;
        const rightData = procCtx.getImageData(152, 12, 36, 120).data;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < leftData.length; i += 16) {
          sum += leftData[i] * 0.299 + leftData[i + 1] * 0.587 + leftData[i + 2] * 0.114;
          sum += rightData[i] * 0.299 + rightData[i + 1] * 0.587 + rightData[i + 2] * 0.114;
          count += 2;
        }
        if (count > 0) {
          const curLuma = sum / count;
          ambientLuma = ambientLuma * 0.65 + curLuma * 0.35;
          if (curLuma < 6) {
            darkFrameStreak += 1;
            if (darkFrameStreak === 6) {
              setCvMessage('Низкая освещённость или закрыта шторка камеры — подсчёт морганий может быть неточным.', 'warn');
            }
          } else {
            if (darkFrameStreak >= 6 && statusBanner.kind === 'warn') setCvMessage('', '');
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

  async function acquireProgressiveCameraStream(preferredDeviceId = '') {
    const attempts = [];
    if (preferredDeviceId) {
      attempts.push({ video: { deviceId: { exact: preferredDeviceId } }, audio: false });
      attempts.push({ video: { deviceId: { ideal: preferredDeviceId } }, audio: false });
    }
    attempts.push({ video: { facingMode: { ideal: 'user' } }, audio: false });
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

    const track = stream.getVideoTracks()[0];
    if (track?.applyConstraints) {
      const upgradeSteps = [
        { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 } },
        { width: { ideal: 320 }, height: { ideal: 240 } },
        { frameRate: { ideal: 15 } }
      ];
      for (const step of upgradeSteps) {
        try {
          await track.applyConstraints(step);
          break;
        } catch (e) {}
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
        adaptiveOpenEar = Math.min(0.34, currentEar);
        state.earThreshold = Math.min(0.28, Math.max(0.15, Number((adaptiveOpenEar * 0.80).toFixed(3))));
        setCvMessage('', '');
      } else if (calibSamples.length >= CALIBRATION_TARGET_FRAMES) {
        const sorted = [...calibSamples].sort((a, b) => a - b);
        const openEarRef = Math.min(0.34, sorted[Math.floor(sorted.length * 0.75)] || sorted[sorted.length - 1]);
        ambientLuma = calibLumaSum / CALIBRATION_TARGET_FRAMES;
        adaptiveOpenEar = openEarRef;
        state.minBlinkFrames = (ambientLuma < 85 || (measuredFps > 0 && measuredFps <= 12)) ? 2 : 1;
        state.earThreshold = Math.min(0.28, Math.max(0.15, Number((openEarRef * 0.80).toFixed(3))));
        saveState();
      }
    }

    const isLowLight = ambientLuma < 85 || (measuredFps > 0 && measuredFps <= 12);
    if (frameCounter % 30 === 0) {
      const nextFrames = isLowLight ? 2 : 1;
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
        adaptiveOpenEar = Math.min(0.34, adaptiveOpenEar * 0.85 + currentEar * 0.15);
        state.earThreshold = Math.min(0.28, Math.max(0.14, Number((adaptiveOpenEar * 0.80).toFixed(3))));
      }
    } else {
      downLookStartTs = 0;
      if (!isCurrentlyBlinking && earDelta >= -0.006 && Math.abs(earDelta) < 0.018 && currentEar > 0.15) {
        const isFast = fastAdaptFrames > 0;
        if (isFast) fastAdaptFrames -= 1;
        const alpha = isFast ? 0.45 : (isCloseUp ? 0.16 : 0.08);
        const clampedEar = Math.min(0.34, currentEar);
        adaptiveOpenEar = adaptiveOpenEar > 0 ? adaptiveOpenEar * (1 - alpha) + clampedEar * alpha : clampedEar;
        const ratio = isCloseUp ? 0.83 : 0.80;
        const targetThreshold = Math.min(0.28, Math.max(0.15, adaptiveOpenEar * ratio));
        const threshBlend = isFast ? 0.5 : 0.2;
        state.earThreshold = Number((state.earThreshold * (1 - threshBlend) + targetThreshold * threshBlend).toFixed(3));
      }
    }

    pushEarRing(currentEar);
    const recentPeakEar = getPeakEarRing();

    const isBelowAbsThreshold = currentEar > 0 && currentEar < state.earThreshold;
    const dipRatio = recentPeakEar > 0.16 ? (recentPeakEar - currentEar) / recentPeakEar : 0;
    const isSharpDip = dipRatio >= (isCloseUp ? 0.13 : 0.15);

    const dropVelocity = prevEar > 0 ? (prevEar - currentEar) : 0;
    const isFastImpulse = dropVelocity >= 0.045 && adaptiveOpenEar > 0 && currentEar < adaptiveOpenEar * 0.86;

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
        if (typeof window.ImageCapture === 'function') {
          try { imageCapturer = new window.ImageCapture(videoTrack); } catch (e) { imageCapturer = null; }
        }
      }

      const video = paneEl?.querySelector('#fwe-video');
      if (video) {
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
            triggerDriverWatchdogRecovery('Соединение с камерой прервано системой — переподключение...');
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
      await waitForVideoFrameReady(video, 6000);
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
    if (!cvActive || !faceLandmarker || bgGrabBusy || watchdogRestarting) return;
    const track = mediaStream?.getVideoTracks?.()[0];
    if (!track || track.readyState !== 'live') return;
    const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 30 === 0);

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
        imageCapturer = null;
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

  function scheduleHardwareFrameLoop() {
    if (!cvActive) return;
    const video = paneEl?.querySelector('#fwe-video');
    let lastInferMs = 0;

    if (video && typeof video.requestVideoFrameCallback === 'function') {
      const onVideoFrame = (nowMs) => {
        if (!cvActive) return;
        const inVoiceCall = Boolean(window.FlowVoiceNet?.getState?.().inCall);
        const minGap = inVoiceCall ? 130 : 85;
        if (!document.hidden && !fsModal && video.readyState >= 2 && (nowMs - lastInferMs >= minGap)) {
          lastInferMs = nowMs;
          try {
            const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 30 === 0);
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
      const inVoiceCall = Boolean(window.FlowVoiceNet?.getState?.().inCall);
      const minGap = inVoiceCall ? 130 : 85;
      if (!document.hidden && !fsModal && video && video.readyState >= 2 && video.currentTime !== lastVideoTime && (nowMs - lastInferMs >= minGap)) {
        lastVideoTime = video.currentTime;
        lastInferMs = nowMs;
        try {
          const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 30 === 0);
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
    const isDarkNow = ambientLuma < 85 || (measuredFps > 0 && measuredFps <= 12);
    const autoStr = cvActive
      ? `EAR: ${state.earThreshold.toFixed(2)} · ${isDarkNow ? '🌙 Темно' : '☀️ Светло'}${fpsTag}`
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
