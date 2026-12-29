/**
 * Модуль заботы о зрении «Глаза 20-20-20 + CV-трекер моргания» (health-eyes.js) — Часть 1/3
 * Стабильный CPU-инференс 192x144 (без сбоев GPU), фоновый захват кадров через ImageCapture.grabFrame(),
 * эскалация уведомлений в Web Worker и мгновенная адаптация при приближении к камере.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_eyes_v2';
  const MODEL_LOCAL_PATH = './models/face_landmarker.task';
  const MEDIAPIPE_ESM_URL = './vendor/mediapipe/vision_bundle.mjs';
  const MEDIAPIPE_WASM_URL = './vendor/mediapipe/wasm';
  const MEDIAPIPE_CDN_WASM = 'https://' + 'cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';

  // 3 вертикальные пары точек века + уголки глаз (MediaPipe 478 landmarks) для точного EAR вблизи
  const LEFT_EYE = {
    v1: [160, 144],
    v2: [159, 145],
    v3: [158, 153],
    left: 33,
    right: 133
  };
  const RIGHT_EYE = {
    v1: [385, 380],
    v2: [386, 374],
    v3: [387, 373],
    left: 362,
    right: 263
  };

  const EXERCISES = [
    {
      id: 'dot',
      title: 'Прослеживание точки',
      durationSec: 20,
      desc: 'Следите взглядом за зелёной точкой по периметру рамки, не поворачивая голову.'
    },
    {
      id: 'eight',
      title: 'Восьмёрка (∞)',
      durationSec: 20,
      desc: 'Плавно описывайте глазами знак бесконечности вслед за маркером для снятия спазма аккомодации.'
    },
    {
      id: 'focus',
      title: 'Вдаль — вблизь',
      durationSec: 20,
      desc: 'Переводите фокус: 5 сек на кончик пальца (30 см) → 5 сек на объект за окном (от 6 метров).'
    },
    {
      id: 'palming',
      title: 'Палминг (отдых в темноте)',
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
      selectedDeviceId: '',      // ID выбранной пользователем веб-камеры
      earThreshold: 0.24,        // Автоматически вычисляемый порог EAR
      minBlinkFrames: 1,         // Автоматически определяемый фильтр по освещению (1 или 2 кадра)
      blinkAlertMode: 'auto',    // 'auto' = отклонение от личной привычной нормы | 'fixed' = фиксированный порог
      targetBlinkBpm: 12,        // Настраиваемый пользователем порог (6..25 морг./мин)
      personalBaselineBpm: 0,    // Накопленная личная норма пользователя (морг./мин)
      personalSamplesCount: 0,   // Сколько минут замерено для расчёта личной нормы
      showPreview: true,         // Показывать ли мини-превью камеры
      autoStartExercise: true,   // Запускать ли анимацию 20-20-20 при старте перерыва
      totalBlinks: 0,
      breaksCompleted: 0,
      minuteHistory: []          // История { label: 'HH:MM', bpm: number } для графика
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

  // --- 2. Web Worker для точных таймеров 20-20-20, эскалации и фонового CV-тикера ---
  const WORK_INTERVAL_SEC = 20 * 60;
  const BREAK_DURATION_SEC = 20;

  let timerWorker = null;
  let workerBlobUrl = '';
  let workRemainingSec = WORK_INTERVAL_SEC;
  let breakRemainingSec = BREAK_DURATION_SEC;
  let timerPhase = 'work'; // 'work' | 'break_due' | 'breaking'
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
          secId = setInterval(() => {
            self.postMessage({ type: 'tick', now: Date.now() });
          }, 1000);
        } else if (cmd === 'cv_start') {
          if (cvId) clearInterval(cvId);
          cvId = setInterval(() => {
            self.postMessage({ type: 'cv_tick' });
          }, 55);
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
          detectBackgroundFrame();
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
      const hasFreshSignal = !document.hidden || (Date.now() - lastBgSuccessTs < 2500);
      if (hasFreshSignal && (faceStatus === 'open' || faceStatus === 'blink')) {
        facePresentSecInMinute += deltaSec;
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
          if (bpm < threshold) {
            triggerLowBlinkAlert(bpm, threshold);
          }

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

    if (window.FlowHealthCore?.isTabEnabled && !window.FlowHealthCore.isTabEnabled('eyes')) {
      return;
    }

    if (timerPhase === 'work') {
      workRemainingSec = Math.max(0, workRemainingSec - deltaSec);
      if (workRemainingSec === 0) {
        triggerBreakDue();
      }
    } else if (timerPhase === 'break_due') {
      // Эскалация 20-20-20 внутри Web Worker — работает без замедления на других вкладках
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
      if (breakRemainingSec === 0) {
        completeBreak();
      }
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

    // Если вкладка сейчас скрыта — отправляем системное уведомление сразу без ожидания 27 сек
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
    if (state.autoStartExercise) {
      startExercise(activeExerciseId || 'dot', BREAK_DURATION_SEC);
    }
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

  // --- 4. Компьютерное зрение: стабильный CPU-инференс 192x144 + ImageCapture для фона ---
  let faceLandmarker = null;
  let landmarkerInitPromise = null;
  let currentDelegate = 'CPU';
  let cvLoading = false;
  let cvActive = false;
  let mediaStream = null;
  let imageCapturer = null;
  let bgGrabBusy = false;
  let lastBgSuccessTs = 0;
  let videoDevices = [];
  let rafId = 0;
  let lastVideoTime = -1;

  let currentEar = 0;
  let prevEar = 0;
  let prevEyeWidthNorm = 0;
  let fastAdaptFrames = 0;
  let faceStatus = 'off'; // 'off' | 'no_face' | 'too_far' | 'open' | 'blink'
  let closedFrameStreak = 0;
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
  let earHistory = [];
  let ambientLuma = 128;
  let frameCounter = 0;

  // Безопасный 2D-буфер 192x144 без desynchronized: true (исключает падение GPU-процесса и чёрный экран)
  const PROC_W = 192;
  const PROC_H = 144;
  const procCanvas = document.createElement('canvas');
  procCanvas.width = PROC_W;
  procCanvas.height = PROC_H;
  const procCtx = procCanvas.getContext('2d', { alpha: false, willReadFrequently: true });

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
        if (count > 0) ambientLuma = ambientLuma * 0.65 + (sum / count) * 0.35;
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
      return 'Доступ к камере запрещён в браузере или в настройках конфиденциальности Windows/macOS. Разрешите доступ к камере и повторите.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'Веб-камера не найдена. Проверьте USB-подключение и наличие камеры в диспетчере устройств.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return `Камера занята другой программой (Zoom, Telegram, OBS, другая вкладка) или драйвер не отвечает${detail}.`;
    }
    if (name === 'OverconstrainedError') {
      return `Камера отклонила параметры видеопотока${detail}. Попробуйте выбрать другое устройство из списка.`;
    }
    if (name === 'AbortError') {
      return `Таймаут запуска камеры${detail}. Переподключите USB-камеру или выберите другую в списке.`;
    }
    if (name === 'SecurityError' || !window.isSecureContext) {
      return 'Доступ к камере возможен только по HTTPS или на localhost.';
    }
    return `Ошибка камеры [${name || 'Error'}]${detail}. Проверьте подключение и разрешения.`;
  }

  function mapEngineError(err) {
    const msg = err?.message || String(err || 'Неизвестная ошибка');
    if (msg.includes('ModuleFactory')) {
      return 'Ошибка загрузки WASM-движка MediaPipe (ModuleFactory not set). Проверьте наличие интернета или обновите файлы в vendor/mediapipe/wasm/.';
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
          label: d.label || `Веб-камера #${idx + 1}`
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

  async function acquireUniversalCameraStream(preferredDeviceId = '') {
    const attempts = [];

    if (preferredDeviceId) {
      attempts.push({
        video: { deviceId: { exact: preferredDeviceId }, width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false
      });
      attempts.push({
        video: { deviceId: { exact: preferredDeviceId } },
        audio: false
      });
    }

    attempts.push({
      video: { width: { ideal: 320 }, height: { ideal: 240 } },
      audio: false
    });
    attempts.push({
      video: true,
      audio: false
    });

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
        return await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: dev.deviceId } },
          audio: false
        });
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('No working video stream');
  }

  function waitForVideoFrameReady(video, timeoutMs = 4500) {
    return new Promise((resolve, reject) => {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        resolve();
        return;
      }
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('canplay', onReady);
        fn(arg);
      };
      const onReady = () => {
        if (video.videoWidth > 0) done(resolve);
      };
      const t = setTimeout(() => done(reject, new Error('Видеопоток не передаёт кадры')), timeoutMs);
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('canplay', onReady);
    });
  }

  async function initFaceLandmarker() {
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

      // Стабильный CPU-делегат для 192x144: исключает сбои WebGL/GPU и работает в фоновых вкладках
      const candidates = [
        {
          fileset: {
            wasmLoaderPath: `${baseDir}/vision_wasm_internal.js`,
            wasmBinaryPath: `${baseDir}/vision_wasm_internal.wasm`
          },
          delegates: ['CPU']
        },
        {
          fileset: {
            wasmLoaderPath: `${baseDir}/vision_wasm_nosimd_internal.js`,
            wasmBinaryPath: `${baseDir}/vision_wasm_nosimd_internal.wasm`
          },
          delegates: ['CPU']
        },
        {
          fileset: async () => FilesetResolver.forVisionTasks(MEDIAPIPE_CDN_WASM),
          delegates: ['CPU']
        }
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

  function startAutoCalibration(silent = false) {
    calibSamples = [];
    calibLumaSum = 0;
    earHistory = [];
    fastAdaptFrames = 10;
    if (!silent) {
      setCvMessage('Мгновенная калибровка (0.1 сек)...', 'info');
    }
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
    const leftEar = calcSingleEyeEAR(landmarks, LEFT_EYE);
    const rightEar = calcSingleEyeEAR(landmarks, RIGHT_EYE);

    const earDiff = Math.abs(leftEar - rightEar);
    currentEar = earDiff > 0.065 ? Math.max(leftEar, rightEar) : (leftEar + rightEar) * 0.5;

    const leftWidthNorm = Math.hypot(
      landmarks[LEFT_EYE.left].x - landmarks[LEFT_EYE.right].x,
      landmarks[LEFT_EYE.left].y - landmarks[LEFT_EYE.right].y
    );
    const rightWidthNorm = Math.hypot(
      landmarks[RIGHT_EYE.left].x - landmarks[RIGHT_EYE.right].x,
      landmarks[RIGHT_EYE.left].y - landmarks[RIGHT_EYE.right].y
    );
    const eyeWidthNorm = Math.max(leftWidthNorm, rightWidthNorm);

    if (eyeWidthNorm < 0.038) {
      faceStatus = 'too_far';
      closedFrameStreak = 0;
      isCurrentlyBlinking = false;
      prevEar = currentEar;
      prevEyeWidthNorm = eyeWidthNorm;
      return;
    }

    frameCounter += 1;
    const isCloseUp = eyeWidthNorm > 0.135;

    // Турбо-адаптация при смене дистанции до монитора
    if (prevEyeWidthNorm > 0 && Math.abs(eyeWidthNorm - prevEyeWidthNorm) > 0.014) {
      fastAdaptFrames = 12;
    }
    prevEyeWidthNorm = eyeWidthNorm;

    // Мгновенный старт с 1-го кадра + уточнение за 4 такта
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

        const isLowLight = ambientLuma < 72;
        state.minBlinkFrames = isLowLight ? 2 : 1;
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
    const isEyeOpeningOrSteady = earDelta >= -0.006 && Math.abs(earDelta) < 0.018;

    if (!isCurrentlyBlinking && isEyeOpeningOrSteady && currentEar > 0.15) {
      const isFast = fastAdaptFrames > 0;
      if (isFast) fastAdaptFrames -= 1;

      const alpha = isFast ? 0.45 : (isCloseUp ? 0.16 : 0.08);
      adaptiveOpenEar = adaptiveOpenEar > 0
        ? adaptiveOpenEar * (1 - alpha) + currentEar * alpha
        : currentEar;

      const ratio = isCloseUp ? 0.84 : 0.81;
      const targetThreshold = Math.min(0.35, Math.max(0.15, adaptiveOpenEar * ratio));
      const threshBlend = isFast ? 0.5 : 0.2;
      state.earThreshold = Number((state.earThreshold * (1 - threshBlend) + targetThreshold * threshBlend).toFixed(3));
    }

    earHistory.push(currentEar);
    if (earHistory.length > 8) earHistory.shift();
    const recentPeakEar = Math.max(...earHistory);

    const isBelowAbsThreshold = currentEar > 0 && currentEar < state.earThreshold;
    const dipRatio = recentPeakEar > 0.16 ? (recentPeakEar - currentEar) / recentPeakEar : 0;
    const isSharpDip = dipRatio >= (isCloseUp ? 0.12 : 0.14);

    const isEyeClosed = isBelowAbsThreshold || isSharpDip;
    const reqFrames = (!isCloseUp && state.minBlinkFrames === 2) ? 2 : 1;

    if (isEyeClosed) {
      closedFrameStreak += 1;
      if (closedFrameStreak >= reqFrames && !isCurrentlyBlinking) {
        isCurrentlyBlinking = true;
        faceStatus = 'blink';
      }
    } else {
      if (isCurrentlyBlinking && closedFrameStreak >= reqFrames && closedFrameStreak <= 28) {
        state.totalBlinks += 1;
        currentMinuteBlinks += 1;
        saveState();
      }
      closedFrameStreak = 0;
      isCurrentlyBlinking = false;
      faceStatus = 'open';
    }

    prevEar = currentEar;
  }
  async function startCameraTracking(overrideDeviceId = null) {
    if (cvLoading) return;
    if (cvActive) {
      stopCameraTracking();
    }
    if (!window.isSecureContext) {
      setCvMessage('Требуется HTTPS или localhost для доступа к веб-камере.', 'err');
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCvMessage('Ваш браузер не поддерживает API захвата веб-камеры (getUserMedia).', 'err');
      return;
    }

    const targetDevId = typeof overrideDeviceId === 'string' ? overrideDeviceId : state.selectedDeviceId;
    cvLoading = true;
    setCvMessage('Подключение веб-камеры...', 'info');
    renderPane();

    // Этап 1: сначала открываем камеру и запускаем видеопоток
    try {
      mediaStream = await acquireUniversalCameraStream(targetDevId);
      await refreshVideoDevices(mediaStream);

      const videoTrack = mediaStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (cvActive) {
            stopCameraTracking();
            setCvMessage('Соединение с веб-камерой было прервано системой.', 'warn');
            renderPane();
          }
        };
        if (typeof window.ImageCapture === 'function') {
          try {
            imageCapturer = new window.ImageCapture(videoTrack);
          } catch (icErr) {
            imageCapturer = null;
          }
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

    // Этап 2: если модель ещё не прогрета в фоне — дожидаемся её готовности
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
    isCurrentlyBlinking = false;
    adaptiveOpenEar = 0;
    prevEar = 0;
    prevEyeWidthNorm = 0;
    fastAdaptFrames = 12;
    earHistory = [];
    facePresentSecInMinute = 0;
    lastBgSuccessTs = Date.now();
    resetUiCache();
    if (!sessionStartTs) sessionStartTs = Date.now();

    startAutoCalibration(true);
    setCvMessage('', '');
    renderPane();
    runDetectionLoop();
    timerWorker?.postMessage({ cmd: 'cv_start' });
  }

  function stopCameraTracks() {
    cancelAnimationFrame(rafId);
    imageCapturer = null;
    bgGrabBusy = false;
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      mediaStream = null;
    }
    const video = paneEl?.querySelector('#fwe-video');
    if (video) video.srcObject = null;
  }

  function stopCameraTracking() {
    cvActive = false;
    cvLoading = false;
    calibSamples = [];
    adaptiveOpenEar = 0;
    prevEar = 0;
    prevEyeWidthNorm = 0;
    fastAdaptFrames = 0;
    earHistory = [];
    facePresentSecInMinute = 0;
    faceStatus = 'off';
    currentEar = 0;
    closedFrameStreak = 0;
    isCurrentlyBlinking = false;
    stopCameraTracks();
    timerWorker?.postMessage({ cmd: 'cv_stop' });
    renderPane();
  }

  function runInferenceOnCanvas(canvasEl) {
    if (!canvasEl || !faceLandmarker) return;
    const res = faceLandmarker.detectForVideo(canvasEl, performance.now());
    if (res?.faceLandmarks?.length > 0) {
      processDetectionResult(res.faceLandmarks[0]);
    } else {
      faceStatus = 'no_face';
      currentEar = 0;
      closedFrameStreak = 0;
      isCurrentlyBlinking = false;
    }
  }

  // Фоновый захват кадров через ImageCapture.grabFrame(), когда вкладка свёрнута или перекрыта
  async function detectBackgroundFrame() {
    if (!cvActive || !faceLandmarker || bgGrabBusy) return;
    const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 60 === 0);

    if (imageCapturer) {
      bgGrabBusy = true;
      try {
        const bitmap = await imageCapturer.grabFrame();
        if (!cvActive) {
          bitmap.close();
          return;
        }
        const prepared = prepareInputSource(bitmap, shouldSampleLuma);
        bitmap.close();
        if (prepared) {
          runInferenceOnCanvas(prepared);
          lastBgSuccessTs = Date.now();
        }
      } catch (e) {
        // Если ImageCapture временно недоступен — пробуем прочитать из <video>
        const video = paneEl?.querySelector('#fwe-video');
        if (video && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
          lastVideoTime = video.currentTime;
          const prepared = prepareInputSource(video, shouldSampleLuma);
          if (prepared) {
            runInferenceOnCanvas(prepared);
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
        runInferenceOnCanvas(prepared);
        lastBgSuccessTs = Date.now();
      }
    }
  }

  function detectSingleFrame() {
    if (!cvActive) return;
    const video = paneEl?.querySelector('#fwe-video');
    if (video && faceLandmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      try {
        const shouldSampleLuma = calibSamples.length < CALIBRATION_TARGET_FRAMES || (frameCounter % 60 === 0);
        const prepared = prepareInputSource(video, shouldSampleLuma);
        if (prepared) {
          runInferenceOnCanvas(prepared);
          lastBgSuccessTs = Date.now();
        }
      } catch (e) {}
      if (!document.hidden) {
        updateLiveCvMetrics(false);
      }
    }
  }

  function runDetectionLoop() {
    if (!cvActive) return;
    if (!document.hidden) {
      detectSingleFrame();
    }
    rafId = requestAnimationFrame(runDetectionLoop);
  }

  // --- 5. Визуализация метрик (с кэшем DOM) и график частоты моргания ---
  let uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' };
  function resetUiCache() {
    uiCache = { ear: '', blinks: '', bpm: '', bpmColor: '', status: '', auto: '' };
  }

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
    const bpmColor = (cvActive || state.minuteHistory.length > 0) && avgBpm > 0 && avgBpm < activeThresh
      ? 'var(--w2)'
      : 'var(--text)';
    if (bpmStr !== uiCache.bpm || bpmColor !== uiCache.bpmColor) {
      uiCache.bpm = bpmStr;
      uiCache.bpmColor = bpmColor;
      const bpmEl = paneEl.querySelector('[data-role="bpm-val"]');
      if (bpmEl) {
        bpmEl.textContent = bpmStr;
        bpmEl.style.color = bpmColor;
      }
    }

    const autoStr = cvActive
      ? `EAR: ${state.earThreshold.toFixed(2)} · ${state.minBlinkFrames === 2 ? '🌙 Темно' : '☀️ Светло'} · ${currentDelegate}`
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
    const h = 64;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const activeThresh = getActiveBlinkThreshold();
    const maxVal = Math.max(28, activeThresh + 8);
    const normY = h - 12 - (activeThresh / maxVal) * (h - 22);
    ctx.strokeStyle = 'rgba(104, 184, 142, 0.4)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, normY);
    ctx.lineTo(w, normY);
    ctx.stroke();
    ctx.setLineDash([]);

    const pts = [...state.minuteHistory];
    if (cvActive) pts.push({ label: 'сейчас', bpm: currentMinuteBlinks });

    if (pts.length < 2) {
      ctx.fillStyle = 'rgba(154, 161, 176, 0.78)';
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        pts.length === 1 ? `Текущая минута: ${pts[0].bpm} морг./мин` : 'Включите камеру для графика частоты моргания',
        w / 2,
        h / 2 + 4
      );
      return;
    }

    const padX = 8;
    const stepX = (w - padX * 2) / (pts.length - 1);

    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = padX + idx * stepX;
      const y = h - 12 - (Math.min(maxVal, Math.max(0, p.bpm)) / maxVal) * (h - 22);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = '#5b9bd5';
    ctx.lineWidth = 2;
    ctx.stroke();

    pts.forEach((p, idx) => {
      const x = padX + idx * stepX;
      const y = h - 12 - (Math.min(maxVal, Math.max(0, p.bpm)) / maxVal) * (h - 22);
      ctx.fillStyle = p.bpm < activeThresh ? '#e09f5a' : '#68b88e';
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  // --- 6. Анимированные упражнения для глаз (4 режима) ---
  let activeExerciseId = 'dot';
  let exerciseRunning = false;
  let exerciseSecLeft = 20;
  let exerciseRaf = 0;
  let exerciseInterval = 0;
  let exerciseStartTs = 0;

  function startExercise(id, customDurationSec = null) {
    stopExercise();
    const ex = EXERCISES.find((x) => x.id === id) || EXERCISES[0];
    activeExerciseId = ex.id;
    exerciseRunning = true;
    exerciseSecLeft = customDurationSec || ex.durationSec;
    exerciseStartTs = performance.now();
    renderPane();

    exerciseInterval = setInterval(() => {
      exerciseSecLeft -= 1;
      const tEl = paneEl?.querySelector('[data-role="ex-timer"]');
      if (tEl) tEl.textContent = `${Math.max(0, exerciseSecLeft)} с`;
      if (exerciseSecLeft <= 0) {
        stopExercise();
        if (timerPhase === 'breaking') completeBreak();
      }
    }, 1000);

    const animateDot = (now) => {
      if (!exerciseRunning) return;
      const dot = paneEl?.querySelector('[data-role="ex-dot"]');
      const focusBadge = paneEl?.querySelector('[data-role="ex-focus-cue"]');
      const t = (now - exerciseStartTs) / 1000;

      if (dot) {
        if (activeExerciseId === 'dot') {
          const phase = (t % 8) / 8;
          let x = 50, y = 50;
          if (phase < 0.25) { x = 14 + (phase / 0.25) * 72; y = 20; }
          else if (phase < 0.5) { x = 86; y = 20 + ((phase - 0.25) / 0.25) * 60; }
          else if (phase < 0.75) { x = 86 - ((phase - 0.5) / 0.25) * 72; y = 80; }
          else { x = 14; y = 80 - ((phase - 0.75) / 0.25) * 60; }
          dot.style.left = `${x}%`;
          dot.style.top = `${y}%`;
          dot.style.transform = 'translate(-50%, -50%) scale(1)';
        } else if (activeExerciseId === 'eight') {
          const angle = t * 1.4;
          const x = 50 + 36 * Math.sin(angle);
          const y = 50 + 26 * Math.sin(angle * 2);
          dot.style.left = `${x}%`;
          dot.style.top = `${y}%`;
          dot.style.transform = 'translate(-50%, -50%) scale(1)';
        } else if (activeExerciseId === 'focus') {
          const isNear = Math.floor(t / 5) % 2 === 0;
          dot.style.left = '50%';
          dot.style.top = '50%';
          dot.style.transform = `translate(-50%, -50%) scale(${isNear ? 1.85 : 0.65})`;
          if (focusBadge) {
            focusBadge.textContent = isNear ? 'Фокус ВБЛИЗЬ (палец, 30 см)' : 'Фокус ВДАЛЬ (окно, 6+ м)';
          }
        }
      }
      exerciseRaf = requestAnimationFrame(animateDot);
    };
    exerciseRaf = requestAnimationFrame(animateDot);
  }

  function stopExercise() {
    exerciseRunning = false;
    clearInterval(exerciseInterval);
    cancelAnimationFrame(exerciseRaf);
    renderPane();
  }

  // --- 7. Стили и рендер интерфейса вкладки «Глаза» ---
  function injectStyles() {
    if (document.getElementById('fw-eyes-cv-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-eyes-cv-styles';
    st.textContent = `
      .fwe-privacy {
        display: flex; align-items: center; gap: 6px; padding: 5px 8px;
        border-radius: 9px; background: rgba(104, 184, 142, .12);
        border: 1px solid rgba(104, 184, 142, .35); color: #bdf0d4;
        font-size: 10.5px; line-height: 1.3; text-align: left; flex-shrink: 0;
      }
      .fwe-alert {
        padding: 6px 8px; border-radius: 9px; font-size: 11px; line-height: 1.35;
        text-align: left; flex-shrink: 0;
      }
      .fwe-alert.info { background: rgba(91, 155, 213, .16); border: 1px solid rgba(91, 155, 213, .45); color: #cde4fa; }
      .fwe-alert.warn { background: rgba(229, 192, 91, .16); border: 1px solid rgba(229, 192, 91, .45); color: #fdf0c2; }
      .fwe-alert.err  { background: rgba(224, 90, 90, .18); border: 1px solid rgba(224, 90, 90, .5); color: #ffd4d4; }
      .fwe-cam-box {
        display: flex; align-items: center; gap: 9px; padding: 7px 9px;
        border-radius: 12px; background: rgba(10, 14, 22, .5); border: 1px solid var(--brd); flex-shrink: 0;
      }
      .fwe-vid-wrap {
        position: relative; width: 84px; height: 62px; border-radius: 9px;
        background: #090c12; border: 1px solid rgba(255, 255, 255, .12);
        overflow: hidden; flex-shrink: 0; display: flex; align-items: center; justify-content: center;
      }
      .fwe-vid-wrap.hidden-prev video { opacity: 0; }
      .fwe-vid-wrap video {
        width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); transition: opacity .2s;
      }
      .fwe-vid-stub {
        position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        font-size: 10px; color: var(--muted); pointer-events: none; text-align: center; padding: 2px;
      }
      .fwe-cam-ctrl { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; text-align: left; }
      .fwe-cam-btns { display: flex; gap: 5px; flex-wrap: wrap; }
      .fwe-cam-sel {
        width: 100%; height: 24px; padding: 0 6px; border-radius: 7px;
        background: rgba(0, 0, 0, .42); border: 1px solid var(--brd);
        color: var(--text); font-size: 10.5px; outline: none; color-scheme: dark;
      }
      .fwe-st-badge {
        display: inline-block; align-self: flex-start; padding: 2px 7px; border-radius: 6px;
        font-size: 10.5px; font-weight: 600;
      }
      .fwe-st-badge.off   { background: rgba(255, 255, 255, .06); color: var(--muted); }
      .fwe-st-badge.warn  { background: rgba(229, 192, 91, .18); color: var(--w1); }
      .fwe-st-badge.ok    { background: rgba(104, 184, 142, .18); color: #8ce0b3; }
      .fwe-st-badge.blink { background: rgba(91, 155, 213, .28); color: #bae0ff; }
      .fwe-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; flex-shrink: 0; }
      .fwe-kpi {
        padding: 5px 4px; border-radius: 10px; background: rgba(10, 14, 22, .44);
        border: 1px solid rgba(255, 255, 255, .06); display: flex; flex-direction: column; align-items: center;
      }
      .fwe-kpi-val { font-size: 13.5px; font-weight: 700; color: var(--text); font-variant-numeric: tabular-nums; }
      .fwe-kpi-lbl { font-size: 9.5px; color: var(--muted); }
      .fwe-norm-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 4px 8px; border-radius: 9px; background: rgba(10, 14, 22, .38);
        border: 1px solid rgba(255, 255, 255, .05); font-size: 10.5px; color: var(--muted); flex-shrink: 0;
      }
      .fwe-step-grp { display: flex; align-items: center; gap: 4px; }
      .fwe-step-btn {
        width: 20px; height: 20px; border-radius: 6px; background: rgba(255, 255, 255, .06);
        border: 1px solid var(--brd); color: var(--text); font-size: 12px; line-height: 1;
        display: inline-flex; align-items: center; justify-content: center;
      }
      .fwe-chart-box {
        padding: 6px 8px; border-radius: 11px; background: rgba(10, 14, 22, .42);
        border: 1px solid rgba(255, 255, 255, .06); display: flex; flex-direction: column; gap: 3px; flex-shrink: 0;
      }
      .fwe-chart-hdr { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); }
      .fwe-chart-box canvas { width: 100%; height: 64px; display: block; }
      .fwe-ex-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; flex-shrink: 0; }
      .fwe-palming {
        position: absolute; inset: 0; background: radial-gradient(circle, rgba(16, 24, 38, .92), rgba(7, 10, 16, .98));
        display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; z-index: 3;
      }
    `;
    document.head.appendChild(st);
  }

  let paneEl = null;

  function fmtMinSec(sec) {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function syncTimerUI() {
    const label = timerPhase === 'breaking'
      ? `${breakRemainingSec}с отдых`
      : timerPhase === 'break_due'
        ? 'Перерыв!'
        : fmtMinSec(workRemainingSec);

    window.FlowHealthCore?.setTabSub?.('eyes', label);

    if (!paneEl) return;
    const tEl = paneEl.querySelector('[data-role="2020-val"]');
    if (tEl) {
      tEl.textContent = timerPhase === 'breaking'
        ? `${breakRemainingSec}с`
        : timerPhase === 'break_due'
          ? 'Пора!'
          : fmtMinSec(workRemainingSec);
    }
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function renderPane() {
    if (!paneEl) return;
    injectStyles();
    resetUiCache();
    const curEx = EXERCISES.find((x) => x.id === activeExerciseId) || EXERCISES[0];
    const notifPerm = 'Notification' in window ? Notification.permission : 'unsupported';
    const isAutoNorm = state.blinkAlertMode === 'auto';
    const activeThresh = getActiveBlinkThreshold();
    const hasPersonal = isAutoNorm && state.personalSamplesCount >= 2 && state.personalBaselineBpm >= 8;

    const camSelectHtml = videoDevices.length > 1 ? `
      <select class="fwe-cam-sel" id="fwe-cam-select" title="Выберите веб-камеру">
        ${videoDevices.map((d) => `<option value="${escHtml(d.deviceId)}" ${d.deviceId === state.selectedDeviceId ? 'selected' : ''}>📷 ${escHtml(d.label)}</option>`).join('')}
      </select>
    ` : '';

    paneEl.innerHTML = `
      <div class="fwe-privacy">
        <span>🔒</span>
        <span>Видео обрабатывается <strong>локально в вашем браузере</strong> и никуда не отправляется.</span>
      </div>

      <div class="fwe-alert ${statusBanner.kind}" data-role="cv-alert" style="display:${statusBanner.text ? 'block' : 'none'}">
        ${escHtml(statusBanner.text)}
      </div>

      <div class="fwe-cam-box">
        <div class="fwe-vid-wrap ${state.showPreview ? '' : 'hidden-prev'}">
          <video id="fwe-video" playsinline muted></video>
          <div class="fwe-vid-stub" style="display:${cvActive && state.showPreview ? 'none' : 'flex'}">
            <span>${cvActive ? '🙈 Превью скрыто' : '📷 Камера выкл.'}</span>
          </div>
        </div>
        <div class="fwe-cam-ctrl">
          <div class="fw-h-row">
            <span class="fwe-st-badge off" data-role="face-status">Камера выкл.</span>
            <span class="fw-h-muted" data-role="auto-info" style="font-size:10px">Автонастройка при запуске</span>
          </div>
          ${camSelectHtml}
          <div class="fwe-cam-btns">
            <button type="button" class="fw-h-pill-btn ${cvActive ? 'on' : ''}" id="fwe-cam-toggle">
              ${cvLoading ? '⏳ Запуск...' : cvActive ? '⏹ Остановить' : '▶ Включить трекер'}
            </button>
            <button type="button" class="fw-h-pill-btn" id="fwe-prev-toggle">
              ${state.showPreview ? '👁 Скрыть видео' : '👁 Показать видео'}
            </button>
            ${cvActive
              ? '<button type="button" class="fw-h-pill-btn" id="fwe-recal-btn" title="Заново откалибровать под текущую позу и освещение">🎯 Калибровка</button>'
              : ''
            }
            ${notifPerm === 'default'
              ? '<button type="button" class="fw-h-pill-btn" id="fwe-notif-btn" title="Разрешить системные уведомления">🔔 Уведомл.</button>'
              : ''
            }
          </div>
        </div>
      </div>

      <div class="fwe-kpis">
        <div class="fwe-kpi">
          <span class="fwe-kpi-val" data-role="ear-val">—</span>
          <span class="fwe-kpi-lbl">Текущий EAR</span>
        </div>
        <div class="fwe-kpi">
          <span class="fwe-kpi-val" data-role="blinks-val">${state.totalBlinks}</span>
          <span class="fwe-kpi-lbl">Морганий</span>
        </div>
        <div class="fwe-kpi">
          <span class="fwe-kpi-val" data-role="bpm-val">${getAverageBpm()}/м</span>
          <span class="fwe-kpi-lbl">Частота</span>
        </div>
        <div class="fwe-kpi">
          <span class="fwe-kpi-val" data-role="2020-val" style="color:#8ce0b3">${fmtMinSec(workRemainingSec)}</span>
          <span class="fwe-kpi-lbl">До 20-20-20</span>
        </div>
      </div>

      <div class="fwe-norm-bar">
        <button type="button" class="fw-h-pill-btn ${isAutoNorm ? 'on' : ''}" id="fwe-norm-mode" title="Переключить: отслеживать падение от вашего обычного темпа или от фиксированного порога">
          ${isAutoNorm ? '🎯 От своей нормы' : '📏 Фикс. порог'}
        </button>
        <div class="fwe-step-grp" title="Минимальная частота моргания в минуту">
          <span>${hasPersonal ? `Своя ~${Math.round(state.personalBaselineBpm)} →` : 'Порог:'}</span>
          <button type="button" class="fwe-step-btn" id="fwe-norm-dec">−</button>
          <strong style="color:var(--text);min-width:32px;text-align:center">${activeThresh}/м</strong>
          <button type="button" class="fwe-step-btn" id="fwe-norm-inc">+</button>
        </div>
      </div>

      <div class="fwe-chart-box">
        <div class="fwe-chart-hdr">
          <span>Частота моргания (порог: ${activeThresh}/мин)</span>
          <span>Перерывов: ${state.breaksCompleted}</span>
        </div>
        <canvas id="fwe-chart"></canvas>
      </div>

      <div class="fwe-ex-tabs">
        ${EXERCISES.map((ex) => `
          <button type="button" class="he-mbtn ${ex.id === activeExerciseId ? 'active' : ''}" data-ex-id="${ex.id}">
            ${ex.title.split(' ')[0]}
          </button>
        `).join('')}
      </div>

      <div class="he-stage">
        <div class="he-grid-lines"></div>
        ${curEx.id === 'palming' && exerciseRunning ? `
          <div class="fwe-palming">
            <div class="he-step-title">Закройте глаза ладонями</div>
            <div class="he-step-timer" data-role="ex-timer">${exerciseSecLeft} с</div>
          </div>
        ` : `
          <div class="he-dot" data-role="ex-dot" style="left:50%;top:50%"></div>
          <div class="he-step-title" data-role="ex-focus-cue">${curEx.title}</div>
          <div class="he-step-timer" data-role="ex-timer">${exerciseSecLeft} с</div>
        `}
      </div>

      <div class="he-desc">${curEx.desc}</div>

      <div class="he-foot-row">
        <button type="button" class="he-act-btn ${exerciseRunning ? 'fw-btn-warn' : 'fw-btn-rest'}" id="fwe-ex-run">
          ${exerciseRunning ? '⏸ Остановить разминку' : `▶ Разминка (${curEx.durationSec}с)`}
        </button>
        <button type="button" class="he-rst-btn fw-btn-sec" id="fwe-2020-rst" title="Сбросить таймер 20-20-20">
          ↺ 20:00
        </button>
      </div>
    `;

    if (cvActive && mediaStream) {
      const vid = paneEl.querySelector('#fwe-video');
      if (vid && vid.srcObject !== mediaStream) {
        vid.srcObject = mediaStream;
        vid.play().catch(() => {});
      }
    }

    const camSel = paneEl.querySelector('#fwe-cam-select');
    if (camSel) {
      camSel.onchange = (e) => {
        state.selectedDeviceId = e.target.value;
        saveState();
        startCameraTracking(state.selectedDeviceId);
      };
    }

    paneEl.querySelector('#fwe-cam-toggle').onclick = () => {
      if (cvLoading) return;
      cvActive ? stopCameraTracking() : startCameraTracking();
    };
    paneEl.querySelector('#fwe-prev-toggle').onclick = () => {
      state.showPreview = !state.showPreview;
      saveState();
      renderPane();
    };
    const recalBtn = paneEl.querySelector('#fwe-recal-btn');
    if (recalBtn) recalBtn.onclick = () => startAutoCalibration(false);

    const notifBtn = paneEl.querySelector('#fwe-notif-btn');
    if (notifBtn) notifBtn.onclick = requestNotificationPermissionByClick;

    paneEl.querySelector('#fwe-norm-mode').onclick = () => {
      state.blinkAlertMode = state.blinkAlertMode === 'auto' ? 'fixed' : 'auto';
      saveState();
      renderPane();
    };
    paneEl.querySelector('#fwe-norm-dec').onclick = () => {
      state.blinkAlertMode = 'fixed';
      state.targetBlinkBpm = Math.max(6, state.targetBlinkBpm - 1);
      saveState();
      renderPane();
    };
    paneEl.querySelector('#fwe-norm-inc').onclick = () => {
      state.blinkAlertMode = 'fixed';
      state.targetBlinkBpm = Math.min(25, state.targetBlinkBpm + 1);
      saveState();
      renderPane();
    };

    paneEl.querySelectorAll('[data-ex-id]').forEach((btn) => {
      btn.onclick = () => {
        stopExercise();
        activeExerciseId = btn.dataset.exId;
        const found = EXERCISES.find((x) => x.id === activeExerciseId);
        exerciseSecLeft = found ? found.durationSec : 20;
        renderPane();
      };
    });

    paneEl.querySelector('#fwe-ex-run').onclick = () => {
      exerciseRunning ? stopExercise() : startExercise(activeExerciseId);
    };
    paneEl.querySelector('#fwe-2020-rst').onclick = () => {
      hideBreakToast();
      window.FlowHealthCore?.setTabAlert?.('eyes', false);
      timerPhase = 'work';
      workRemainingSec = WORK_INTERVAL_SEC;
      syncTimerUI();
    };

    updateLiveCvMetrics(true);
    syncTimerUI();
    requestAnimationFrame(drawBlinkChart);
  }

  // --- 8. Фоновый прогрев модели, Page Visibility API и очистка ресурсов ---
  function scheduleModelPreload() {
    if (faceLandmarker || landmarkerInitPromise) return;
    const warmup = () => {
      if (!document.hidden && !faceLandmarker) {
        initFaceLandmarker().catch(() => {});
      }
    };
    if ('requestIdleCallback' in window) {
      requestIdleCallback(warmup, { timeout: 3500 });
    } else {
      setTimeout(warmup, 2500);
    }
  }

  if (navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      await refreshVideoDevices(mediaStream);
      if (paneEl && !document.hidden) renderPane();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (wasHiddenAtBreak && timerPhase === 'breaking') {
        wasHiddenAtBreak = false;
      }
      updateLiveCvMetrics(true);
      syncTimerUI();
      drawBlinkChart();
    }
  });

  window.addEventListener('beforeunload', () => {
    stopCameraTracks();
    if (timerWorker) {
      timerWorker.postMessage({ cmd: 'stop' });
      timerWorker.terminate();
    }
    if (workerBlobUrl) URL.revokeObjectURL(workerBlobUrl);
  });

  window.FlowEyesDebug = {
    testLowBlinkAlert() {
      lastLowBlinkAlertTs = 0;
      triggerLowBlinkAlert(6, getActiveBlinkThreshold());
    },
    getMetrics() {
      return {
        cvActive,
        delegate: currentDelegate,
        hasImageCapture: Boolean(imageCapturer),
        selectedDeviceId: state.selectedDeviceId,
        availableCameras: videoDevices.length,
        blinkAlertMode: state.blinkAlertMode,
        targetBlinkBpm: state.targetBlinkBpm,
        personalBaselineBpm: state.personalBaselineBpm,
        personalSamplesCount: state.personalSamplesCount,
        activeBlinkThreshold: getActiveBlinkThreshold(),
        currentEar: Number(currentEar.toFixed(3)),
        earThreshold: Number(state.earThreshold.toFixed(3)),
        totalBlinks: state.totalBlinks,
        currentMinuteBlinks
      };
    }
  };

  // --- 9. Регистрация вкладки в FlowHealthCore ---
  window.FlowHealthCore?.registerTab({
    id: 'eyes',
    label: 'Глаза',
    icon: '👁',
    defaultSub: '20:00',
    mount(container) {
      paneEl = container;
      createTimerWorker();
      scheduleModelPreload();
      refreshVideoDevices().then(() => {
        if (paneEl) renderPane();
      });
      renderPane();
    },
    onActivate() {
      syncTimerUI();
      requestAnimationFrame(drawBlinkChart);
    }
  });
})();
