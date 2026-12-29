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
