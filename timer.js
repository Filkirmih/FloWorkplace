/**
 * Модуль таймера, Стоп-крана, звука и динамического Favicon (timer.js)
 * Регистрируется как виджет 'timer' в FlowWorkspace
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'flow_timer_state_v2';
  const AUDIO_STORAGE_KEY = 'flow_audio_unlocked';

  // Состояние таймера
  let state = {
    mode: 'down',          // 'down' (обратный) | 'up' (прямой)
    durationSec: 25 * 60,  // целевое время для обратного отсчёта
    remainingSec: 25 * 60, // оставшееся время (для down)
    elapsedSec: 0,         // прошедшее время (для up)
    isRunning: false,
    endTimeMs: null,       // метка времени окончания (для точности в фоне)
    startTimeMs: null,     // метка времени старта (для режима up)
    stopKranEnabled: true, // включен ли Стоп-кран
    stopKranBaseMin: 15,   // базовый интервал Стоп-крана (в минутах)
    stopKranStep: 0,       // текущий шаг удвоения (0 -> base, 1 -> base*2, 2 -> base*4...)
    stopKranNextMs: null   // когда сработает следующий Стоп-кран
  };

  let tickInterval = null;
  let audioCtx = null;
  let activeToastEl = null;
  let toastRepeatInterval = null;
  let dom = {};

  // --- 1. Звуковой движок (Web Audio API) ---
  function getAudioContext() {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockAudio() {
    getAudioContext();
    try {
      localStorage.setItem(AUDIO_STORAGE_KEY, '1');
    } catch (e) {}
  }

  // Мягкий гармонический колокольчик (не режет слух, слышно поверх музыки/радио)
  function playChime(type = 'timer') {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const notes = type === 'stopkran'
      ? [523.25, 659.25, 783.99] // C5, E5, G5 (мягкий аккорд внимания)
      : [587.33, 880.00];        // D5, A5 (чистый сигнал завершения)

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);

      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 1.1);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 1.15);
    });
  }

  // --- 2. Динамический Favicon и заголовок вкладки ---
  function formatTime(totalSec) {
    const sec = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function updateFaviconAndTitle(displaySec) {
    const timeStr = formatTime(displaySec);
    document.title = state.isRunning ? `${timeStr} — Flow Workplace` : 'Flow Workplace';

    let link = document.querySelector("link[rel~='icon']");
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');

    // Фон круга
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, Math.PI * 2);
    ctx.fillStyle = state.isRunning ? '#0f172a' : '#1e293b';
    ctx.fill();

    // Кольцо прогресса
    let progress = 1;
    if (state.mode === 'down' && state.durationSec > 0) {
      progress = Math.max(0, Math.min(1, displaySec / state.durationSec));
    }

    ctx.beginPath();
    ctx.arc(32, 32, 26, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    ctx.lineWidth = 6;
    ctx.strokeStyle = state.isRunning ? '#38bdf8' : '#64748b';
    ctx.stroke();

    // Индикатор в центре (точка или пауза)
    ctx.fillStyle = state.isRunning ? '#38bdf8' : '#94a3b8';
    if (state.isRunning) {
      ctx.beginPath();
      ctx.arc(32, 32, 8, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillRect(24, 22, 6, 20);
      ctx.fillRect(34, 22, 6, 20);
    }

    link.href = canvas.toDataURL('image/png');
  }

  // --- 3. Сохранение и загрузка состояния ---
  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      state = { ...state, ...parsed };

      // Восстановление активного отсчёта после перезагрузки страницы
      if (state.isRunning) {
        const now = Date.now();
        if (state.mode === 'down' && state.endTimeMs) {
          const left = Math.ceil((state.endTimeMs - now) / 1000);
          if (left > 0) {
            state.remainingSec = left;
          } else {
            state.remainingSec = 0;
            state.isRunning = false;
            state.endTimeMs = null;
          }
        } else if (state.mode === 'up' && state.startTimeMs) {
          state.elapsedSec = Math.floor((now - state.startTimeMs) / 1000);
        }
      }
    } catch (e) {}
  }

  // --- 4. Логика Стоп-крана (удваивающиеся интервалы + постоянный тост в правом верхнем углу) ---
  function getCurrentStopKranMinutes() {
    return state.stopKranBaseMin * Math.pow(2, state.stopKranStep);
  }

  function scheduleNextStopKran(resetStep = false) {
    if (resetStep) {
      state.stopKranStep = 0;
    }
    if (!state.stopKranEnabled || !state.isRunning) {
      state.stopKranNextMs = null;
      return;
    }
    const mins = getCurrentStopKranMinutes();
    state.stopKranNextMs = Date.now() + mins * 60 * 1000;
    saveState();
  }

  function clearStopKranToast() {
    if (toastRepeatInterval) {
      clearInterval(toastRepeatInterval);
      toastRepeatInterval = null;
    }
    if (activeToastEl) {
      activeToastEl.remove();
      activeToastEl = null;
    }
  }

  function triggerStopKran() {
    // Ставим на паузу до решения пользователя и приостанавливаем планирование до ручного действия
    state.stopKranNextMs = null;
    saveState();

    playChime('stopkran');

    // Повтор сигнала каждые 30 секунд, пока уведомление не закрыто вручную
    if (toastRepeatInterval) clearInterval(toastRepeatInterval);
    toastRepeatInterval = setInterval(() => {
      playChime('stopkran');
    }, 30000);

    showStopKranToast();
  }

  function showStopKranToast() {
    clearStopKranToast();
    // Перезапускаем повтор звука, так как clearStopKranToast очистил интервал
    toastRepeatInterval = setInterval(() => {
      playChime('stopkran');
    }, 30000);

    const currentMins = getCurrentStopKranMinutes();
    const nextMins = state.stopKranBaseMin * Math.pow(2, state.stopKranStep + 1);

    const toast = document.createElement('div');
    toast.className = 'fw-stopkran-toast';
    toast.innerHTML = `
      <div class="fw-sk-header">
        <span class="fw-sk-badge">🛑 Стоп-кран (${currentMins} мин)</span>
      </div>
      <div class="fw-sk-body">
        Проверь фокус: ты всё ещё делаешь главную задачу или отвлёкся?
      </div>
      <div class="fw-sk-actions">
        <button type="button" class="fw-btn fw-btn-primary" data-sk-action="continue">
          В потоке (след. через ${nextMins}м)
        </button>
        <button type="button" class="fw-btn fw-btn-secondary" data-sk-action="pause">
          Пауза
        </button>
      </div>
    `;

    // Позиционирование строго в правом верхнем углу поверх всех окон
    Object.assign(toast.style, {
      position: 'fixed',
      top: '18px',
      right: '18px',
      zIndex: '99999',
      width: '320px',
      padding: '16px',
      borderRadius: '16px',
      background: 'rgba(15, 23, 42, 0.92)',
      backdropFilter: 'blur(16px)',
      WebkitBackdropFilter: 'blur(16px)',
      border: '1px solid rgba(56, 189, 248, 0.45)',
      boxShadow: '0 12px 32px rgba(0, 0, 0, 0.55)',
      color: '#f8fafc',
      fontFamily: 'inherit',
      display: 'flex',
      flexDirection: 'column',
      gap: '10px'
    });

    toast.querySelector('[data-sk-action="continue"]').addEventListener('click', () => {
      unlockAudio();
      clearStopKranToast();
      state.stopKranStep += 1;
      if (!state.isRunning) {
        startTimer(false);
      } else {
        scheduleNextStopKran(false);
      }
      render();
    });

    toast.querySelector('[data-sk-action="pause"]').addEventListener('click', () => {
      unlockAudio();
      clearStopKranToast();
      pauseTimer();
      render();
    });

    document.body.appendChild(toast);
    activeToastEl = toast;
  }

  // --- 5. Управление таймером ---
  function startTimer(resetStopKran = false) {
    unlockAudio();
    if (state.isRunning) return;

    const now = Date.now();
    if (state.mode === 'down') {
      if (state.remainingSec <= 0) {
        state.remainingSec = state.durationSec || 25 * 60;
      }
      state.endTimeMs = now + state.remainingSec * 1000;
    } else {
      state.startTimeMs = now - state.elapsedSec * 1000;
    }

    state.isRunning = true;

    // Планируем Стоп-кран, только если нет активного ручного тоста
    if (!activeToastEl) {
      if (resetStopKran || !state.stopKranNextMs) {
        scheduleNextStopKran(resetStopKran);
      }
    }

    startTickLoop();
    saveState();
    render();
  }

  function pauseTimer() {
    if (!state.isRunning) return;
    syncTimeFromClock();
    state.isRunning = false;
    state.endTimeMs = null;
    state.startTimeMs = null;
    state.stopKranNextMs = null;
    stopTickLoop();
    saveState();
    render();
  }

  function toggleTimer() {
    if (state.isRunning) {
      pauseTimer();
    } else {
      startTimer(false);
    }
  }

  function resetTimer() {
    pauseTimer();
    clearStopKranToast();
    state.stopKranStep = 0;
    if (state.mode === 'down') {
      state.remainingSec = state.durationSec;
    } else {
      state.elapsedSec = 0;
    }
    saveState();
    render();
  }

  function addMinutes(mins) {
    unlockAudio();
    const deltaSec = mins * 60;
    if (state.mode === 'down') {
      state.durationSec = Math.max(60, state.durationSec + deltaSec);
      state.remainingSec = Math.max(0, state.remainingSec + deltaSec);
      if (state.isRunning) {
        state.endTimeMs = Date.now() + state.remainingSec * 1000;
      }
    } else {
      state.elapsedSec = Math.max(0, state.elapsedSec + deltaSec);
      if (state.isRunning) {
        state.startTimeMs = Date.now() - state.elapsedSec * 1000;
      }
    }
    saveState();
    render();
  }

  function setPresetMinutes(mins) {
    pauseTimer();
    clearStopKranToast();
    state.mode = 'down';
    state.durationSec = mins * 60;
    state.remainingSec = mins * 60;
    state.stopKranStep = 0;
    saveState();
    render();
  }

  function switchMode(newMode) {
    if (state.mode === newMode) return;
    pauseTimer();
    clearStopKranToast();
    state.mode = newMode;
    state.stopKranStep = 0;
    if (newMode === 'down') {
      state.remainingSec = state.durationSec;
    } else {
      state.elapsedSec = 0;
    }
    saveState();
    render();
  }

  function syncTimeFromClock() {
    if (!state.isRunning) return;
    const now = Date.now();

    if (state.mode === 'down' && state.endTimeMs) {
      const left = Math.ceil((state.endTimeMs - now) / 1000);
      if (left <= 0) {
        state.remainingSec = 0;
        state.isRunning = false;
        state.endTimeMs = null;
        state.stopKranNextMs = null;
        stopTickLoop();
        playChime('timer');
        if (window.FlowWorkspace && typeof window.FlowWorkspace.emit === 'function') {
          window.FlowWorkspace.emit('timer:finished', { mode: 'down' });
        }
      } else {
        state.remainingSec = left;
      }
    } else if (state.mode === 'up' && state.startTimeMs) {
      state.elapsedSec = Math.floor((now - state.startTimeMs) / 1000);
    }

    // Проверка срабатывания Стоп-крана
    if (state.isRunning && state.stopKranEnabled && state.stopKranNextMs && !activeToastEl) {
      if (now >= state.stopKranNextMs) {
        triggerStopKran();
      }
    }
  }

  function startTickLoop() {
    stopTickLoop();
    tickInterval = setInterval(() => {
      syncTimeFromClock();
      renderDisplayOnly();
    }, 250);
  }

  function stopTickLoop() {
    if (tickInterval) {
      clearInterval(tickInterval);
      tickInterval = null;
    }
  }

  // --- 6. Отрисовка интерфейса ---
  function renderDisplayOnly() {
    const displaySec = state.mode === 'down' ? state.remainingSec : state.elapsedSec;
    if (dom.timeDisplay) {
      dom.timeDisplay.textContent = formatTime(displaySec);
    }
    if (dom.skStatus) {
      if (!state.stopKranEnabled) {
        dom.skStatus.textContent = 'Стоп-кран выкл';
      } else if (activeToastEl) {
        dom.skStatus.textContent = 'Ждёт подтверждения!';
      } else if (state.isRunning && state.stopKranNextMs) {
        const secLeft = Math.max(0, Math.ceil((state.stopKranNextMs - Date.now()) / 1000));
        dom.skStatus.textContent = `Через ${formatTime(secLeft)} (шаг ${getCurrentStopKranMinutes()}м)`;
      } else {
        dom.skStatus.textContent = `Интервал: ${getCurrentStopKranMinutes()} мин (×2)`;
      }
    }
    updateFaviconAndTitle(displaySec);
  }

  function render() {
    if (!dom.container) return;

    dom.modeDownBtn.classList.toggle('active', state.mode === 'down');
    dom.modeUpBtn.classList.toggle('active', state.mode === 'up');

    dom.toggleBtn.textContent = state.isRunning ? 'Пауза' : 'Старт';
    dom.toggleBtn.classList.toggle('is-running', state.isRunning);

    dom.skToggle.checked = state.stopKranEnabled;
    dom.skBaseSelect.value = String(state.stopKranBaseMin);

    renderDisplayOnly();
  }

  function mount(container) {
    dom.container = container;
    loadState();

    container.innerHTML = `
      <div class="fw-timer-widget">
        <div class="fw-timer-top">
          <div class="fw-mode-switch">
            <button type="button" class="fw-pill-btn" data-mode="down">Таймер</button>
            <button type="button" class="fw-pill-btn" data-mode="up">Секундомер</button>
          </div>
          <div class="fw-presets">
            <button type="button" class="fw-chip-btn" data-preset="15">15м</button>
            <button type="button" class="fw-chip-btn" data-preset="25">25м</button>
            <button type="button" class="fw-chip-btn" data-preset="45">45м</button>
            <button type="button" class="fw-chip-btn" data-preset="60">60м</button>
          </div>
        </div>

        <div class="fw-timer-display-wrap">
          <div class="fw-timer-digits" data-role="display">25:00</div>
          <div class="fw-timer-adjust">
            <button type="button" class="fw-chip-btn" data-add="1">+1м</button>
            <button type="button" class="fw-chip-btn" data-add="5">+5м</button>
            <button type="button" class="fw-chip-btn" data-add="10">+10м</button>
          </div>
        </div>

        <div class="fw-timer-controls">
          <button type="button" class="fw-btn fw-btn-primary fw-btn-lg" data-action="toggle">Старт</button>
          <button type="button" class="fw-btn fw-btn-secondary" data-action="reset">Сброс</button>
          <button type="button" class="fw-btn fw-btn-ghost" data-action="test-sound" title="Проверить звук">🔔</button>
        </div>

        <div class="fw-stopkran-bar">
          <label class="fw-sk-label">
            <input type="checkbox" data-role="sk-toggle" />
            <span>Стоп-кран</span>
          </label>
          <select class="fw-sk-select" data-role="sk-base" title="Стартовый интервал">
            <option value="5">5 мин</option>
            <option value="10">10 мин</option>
            <option value="15">15 мин</option>
            <option value="20">20 мин</option>
            <option value="30">30 мин</option>
          </select>
          <span class="fw-sk-status" data-role="sk-status">Интервал: 15 мин</span>
        </div>
      </div>
    `;

    dom.timeDisplay = container.querySelector('[data-role="display"]');
    dom.modeDownBtn = container.querySelector('[data-mode="down"]');
    dom.modeUpBtn = container.querySelector('[data-mode="up"]');
    dom.toggleBtn = container.querySelector('[data-action="toggle"]');
    dom.resetBtn = container.querySelector('[data-action="reset"]');
    dom.testSoundBtn = container.querySelector('[data-action="test-sound"]');
    dom.skToggle = container.querySelector('[data-role="sk-toggle"]');
    dom.skBaseSelect = container.querySelector('[data-role="sk-base"]');
    dom.skStatus = container.querySelector('[data-role="sk-status"]');

    // События режимов
    dom.modeDownBtn.addEventListener('click', () => switchMode('down'));
    dom.modeUpBtn.addEventListener('click', () => switchMode('up'));

    // Пресеты
    container.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setPresetMinutes(Number(btn.dataset.preset));
      });
    });

    // Добавление минут
    container.querySelectorAll('[data-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        addMinutes(Number(btn.dataset.add));
      });
    });

    // Основные кнопки
    dom.toggleBtn.addEventListener('click', toggleTimer);
    dom.resetBtn.addEventListener('click', resetTimer);
    dom.testSoundBtn.addEventListener('click', () => {
      unlockAudio();
      playChime('stopkran');
    });

    // Настройки Стоп-крана
    dom.skToggle.addEventListener('change', (e) => {
      state.stopKranEnabled = e.target.checked;
      if (!state.stopKranEnabled) {
        clearStopKranToast();
        state.stopKranNextMs = null;
      } else if (state.isRunning) {
        scheduleNextStopKran(true);
      }
      saveState();
      render();
    });

    dom.skBaseSelect.addEventListener('change', (e) => {
      state.stopKranBaseMin = Number(e.target.value);
      state.stopKranStep = 0;
      if (state.isRunning && state.stopKranEnabled) {
        scheduleNextStopKran(true);
      }
      saveState();
      render();
    });

    // Разблокировка звука при первом клике/нажатии клавиши на странице
    const unlockOnce = () => {
      unlockAudio();
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    // Горячая клавиша Space (только если фокус не в поле ввода и не на кнопке)
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') {
        const tag = document.activeElement ? document.activeElement.tagName : '';
        if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) return;
        e.preventDefault();
        toggleTimer();
      }
    });

    if (state.isRunning) {
      startTickLoop();
    }
    render();
  }

  // Регистрация в ядре FlowWorkspace (или автономный запуск)
  if (window.FlowWorkspace && typeof window.FlowWorkspace.registerWidget === 'function') {
    window.FlowWorkspace.registerWidget({
      id: 'timer',
      title: 'Таймер и Стоп-кран',
      defaultVisible: true,
      mount
    });
  } else {
    window.FlowTimerModule = { mount, startTimer, pauseTimer, resetTimer };
  }
})();
