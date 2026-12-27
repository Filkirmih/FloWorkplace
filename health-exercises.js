/**
 * Вкладка «Каталог офисных упражнений и разминка» (health-exercises.js) — Часть 1/2
 * Стили вынесены в style.css. Поддерживает таймер подхода и добавление своих упражнений.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_exercises_v1';

  const BUILTIN_EXERCISES = [
    {
      id: 'neck_tilt',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: 'Мягкие наклоны головы к плечам',
      durationSec: 30,
      reps: 'по 3 раза в каждую сторону',
      pose: 'neck',
      steps: [
        'Сядьте ровно, опустите плечи вниз и расслабьте челюсть.',
        'Медленно наклоните правое ухо к правому плечу без подъёма плеча.',
        'Задержитесь на 5 секунд, вернитесь в центр и повторите влево.'
      ]
    },
    {
      id: 'neck_chin',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: 'Вытяжение шеи (подбородок назад)',
      durationSec: 25,
      reps: '6 плавных повторений',
      pose: 'chin',
      steps: [
        'Смотрите прямо перед собой, не запрокидывая голову назад.',
        'Мягко задвиньте подбородок горизонтально назад, вытягивая заднюю поверхность шеи.',
        'Удерживайте положение 3 секунды и расслабьтесь.'
      ]
    },
    {
      id: 'shoulder_rolls',
      zone: 'back',
      zoneLabel: 'Спина',
      title: 'Круговые вращения плечами назад',
      durationSec: 30,
      reps: '10 кругов назад + 5 вперёд',
      pose: 'shoulders',
      steps: [
        'Руки свободно опущены вдоль корпуса или лежат на коленях.',
        'Поднимите плечи вверх, сведите лопатки назад и опустите вниз.',
        'Выполняйте с максимальной амплитудой в спокойном темпе.'
      ]
    },
    {
      id: 'chest_opener',
      zone: 'back',
      zoneLabel: 'Спина',
      title: 'Раскрытие грудного отдела (замок за спиной)',
      durationSec: 30,
      reps: '2 подхода по 15 секунд',
      pose: 'chest',
      steps: [
        'Сцепите ладони в замок за спинкой стула или за поясницей.',
        'Сведите лопатки вместе, раскройте грудную клетку и сделайте глубокий вдох.',
        'Не прогибайтесь чрезмерно в пояснице — тянитесь грудью вперёд.'
      ]
    },
    {
      id: 'seated_twist',
      zone: 'back',
      zoneLabel: 'Спина',
      title: 'Мягкая скрутка позвоночника сидя',
      durationSec: 30,
      reps: 'по 15 сек на каждую сторону',
      pose: 'twist',
      steps: [
        'Поставьте стопы плотно на пол, вытяните спину вверх.',
        'Положите левую ладонь на внешнюю сторону правого бедра, правой рукой возьмитесь за спинку кресла.',
        'На выдохе плавно поверните корпус вправо без рывков.'
      ]
    },
    {
      id: 'wrist_stretch',
      zone: 'hands',
      zoneLabel: 'Кисти',
      title: 'Растяжка запястий и предплечий',
      durationSec: 30,
      reps: 'по 15 сек на каждую руку',
      pose: 'wrists',
      steps: [
        'Вытяните правую руку вперёд ладонью от себя, пальцы направлены вверх.',
        'Левой рукой мягко потяните пальцы правой руки на себя до лёгкого натяжения.',
        'Затем опустите кисть пальцами вниз и повторите на другую руку.'
      ]
    },
    {
      id: 'finger_fan',
      zone: 'hands',
      zoneLabel: 'Кисти',
      title: 'Веер пальцев и сброс напряжения',
      durationSec: 20,
      reps: '8 сжатий + встряхивание',
      pose: 'wrists',
      steps: [
        'Сожмите кисти в плотный кулак на 2 секунды.',
        'С усилием широко растопырьте все пальцы веером на 2 секунды.',
        'В конце расслабленно встряхните кистями внизу.'
      ]
    },
    {
      id: 'calf_raise',
      zone: 'legs',
      zoneLabel: 'Ноги',
      title: 'Перекаты с пятки на носок сидя или стоя',
      durationSec: 35,
      reps: '15–20 перекатов',
      pose: 'legs',
      steps: [
        'Поставьте стопы на ширине плеч.',
        'Плавно поднимитесь на носки, напрягая икроножные мышцы, затем опуститесь на пятки и потяните носки вверх.',
        'Отлично разгоняет кровообращение в ногах при долгой работе.'
      ]
    }
  ];

  function getTodayTag() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  function loadState() {
    const today = getTodayTag();
    const fallback = {
      date: today,
      remindMin: 60,
      doneToday: 0,
      lastDoneAt: Date.now(),
      lastRemindAt: 0,
      customExercises: []
    };
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return fallback;
      const remindMin = [45, 60, 90, 120].includes(Number(raw.remindMin)) ? Number(raw.remindMin) : 60;
      const customExercises = Array.isArray(raw.customExercises)
        ? raw.customExercises.filter((x) => x && typeof x.title === 'string').slice(0, 30)
        : [];
      if (raw.date !== today) return { ...fallback, remindMin, customExercises };
      return {
        date: today,
        remindMin,
        doneToday: Math.max(0, Number(raw.doneToday) || 0),
        lastDoneAt: Number(raw.lastDoneAt) || Date.now(),
        lastRemindAt: Number(raw.lastRemindAt) || 0,
        customExercises
      };
    } catch (e) {
      return fallback;
    }
  }

  let state = loadState();
  let paneEl = null;
  let zoneFilter = 'all';
  let activeExId = null;
  let addFormOpen = false;
  let timerRunning = false;
  let timerRemSec = 0;
  let timerInterval = null;

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureFreshDay() {
    const today = getTodayTag();
    if (state.date !== today) {
      state.date = today;
      state.doneToday = 0;
      state.lastDoneAt = Date.now();
      state.lastRemindAt = 0;
      saveState();
    }
  }

  function getAllExercises() {
    return [...state.customExercises, ...BUILTIN_EXERCISES];
  }

  function updateTabBadge() {
    ensureFreshDay();
    window.FlowHealthCore?.setTabSub('exercises', `${state.doneToday} вып.`);
  }

  function stopExerciseTimer() {
    timerRunning = false;
    clearInterval(timerInterval);
    timerInterval = null;
  }

  function completeExercise(ex) {
    stopExerciseTimer();
    ensureFreshDay();
    state.doneToday++;
    state.lastDoneAt = Date.now();
    saveState();
    window.FlowHealthCore?.setTabAlert('exercises', false);
    window.FlowHealthCore?.playSoftCue?.();
    updateTabBadge();
    activeExId = null;
    render();
    window.FlowHealthCore?.refreshFooter?.();
  }

  function startExerciseTimer(ex) {
    if (timerRunning) {
      stopExerciseTimer();
      render();
      window.FlowHealthCore?.refreshFooter?.();
      return;
    }
    if (timerRemSec <= 0) {
      timerRemSec = Math.max(10, Number(ex.durationSec) || 30);
    }
    timerRunning = true;
    render();
    window.FlowHealthCore?.refreshFooter?.();
    timerInterval = setInterval(() => {
      timerRemSec--;
      if (timerRemSec <= 0) {
        completeExercise(ex);
      } else {
        const badge = paneEl?.querySelector('#he-ex-countdown');
        if (badge) badge.textContent = `${timerRemSec} сек`;
        const fBadge = document.querySelector('#he-foot-countdown');
        if (fBadge) fBadge.textContent = `${timerRemSec} сек`;
      }
    }, 1000);
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function renderPoseSvg(pose) {
    const stroke = '#a78bfa';
    const accent = '#68b88e';
    const head = `<circle cx="32" cy="14" r="6" fill="none" stroke="${stroke}" stroke-width="2.2"/>`;
    const torso = `<path d="M32 20 L32 39 M22 52 L32 39 L42 52" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round"/>`;

    if (pose === 'neck' || pose === 'chin') {
      return `<svg viewBox="0 0 64 64" width="54" height="54">
        <circle cx="32" cy="14" r="6" fill="none" stroke="${accent}" stroke-width="2.2"/>
        <path d="M16 14 L22 14 M42 14 L48 14" stroke="${accent}" stroke-width="2" stroke-linecap="round"/>
        ${torso}
        <path d="M21 26 L43 26" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    }
    if (pose === 'shoulders' || pose === 'chest') {
      return `<svg viewBox="0 0 64 64" width="54" height="54">
        ${head}${torso}
        <path d="M18 27 Q32 21 46 27" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M15 22 A6 6 0 1 1 21 28 M49 22 A6 6 0 1 0 43 28" fill="none" stroke="${accent}" stroke-width="1.6"/>
      </svg>`;
    }
    if (pose === 'wrists') {
      return `<svg viewBox="0 0 64 64" width="54" height="54">
        ${head}${torso}
        <path d="M32 25 L16 25 L13 18 M32 25 L48 25 L51 18" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    }
    if (pose === 'legs') {
      return `<svg viewBox="0 0 64 64" width="54" height="54">
        ${head}
        <path d="M32 20 L32 36 L22 48 L22 57 L16 57 M32 36 L42 48 L42 57 L48 57" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M22 26 L42 26" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 64 64" width="54" height="54">
      ${head}${torso}
      <path d="M19 25 Q32 31 45 23" fill="none" stroke="${accent}" stroke-width="2.2" stroke-linecap="round"/>
    </svg>`;
  }
  function renderFooter(footEl) {
    if (!footEl) return;
    const all = getAllExercises();
    const activeEx = activeExId ? all.find((x) => x.id === activeExId) : null;

    if (activeEx) {
      const rem = timerRunning ? timerRemSec : activeEx.durationSec;
      footEl.innerHTML = `
        <button type="button" class="fw-btn-violet hx-foot-btn" id="hx-foot-start">
          ${timerRunning ? '⏸ Пауза' : '▶ Таймер'} (<span id="he-foot-countdown">${rem} сек</span>)
        </button>
        <button type="button" class="fw-btn-rest hx-foot-btn" id="hx-foot-done">✓ Выполнено</button>
        <button type="button" class="fw-btn-sec hx-foot-close" id="hx-foot-back" title="Вернуться к списку">←</button>
      `;

      footEl.querySelector('#hx-foot-start').onclick = () => startExerciseTimer(activeEx);
      footEl.querySelector('#hx-foot-done').onclick = () => completeExercise(activeEx);
      footEl.querySelector('#hx-foot-back').onclick = () => {
        stopExerciseTimer();
        activeExId = null;
        render();
        window.FlowHealthCore?.refreshFooter?.();
      };
      return;
    }

    footEl.innerHTML = `
      <button type="button" class="fw-btn-violet hx-foot-btn" id="hx-foot-rnd">🎲 Случайная разминка</button>
      <button type="button" class="fw-btn-sec hx-foot-add" id="hx-foot-add">${addFormOpen ? '✕ Закрыть' : '+ Своё'}</button>
    `;

    footEl.querySelector('#hx-foot-rnd').onclick = () => {
      const pool = zoneFilter === 'all' ? all : all.filter((x) => x.zone === zoneFilter);
      const list = pool.length ? pool : all;
      const pick = list[Math.floor(Math.random() * list.length)];
      if (!pick) return;
      stopExerciseTimer();
      activeExId = pick.id;
      timerRemSec = pick.durationSec;
      render();
      window.FlowHealthCore?.refreshFooter?.();
    };

    footEl.querySelector('#hx-foot-add').onclick = () => {
      addFormOpen = !addFormOpen;
      render();
      window.FlowHealthCore?.refreshFooter?.();
    };
  }

  function render() {
    if (!paneEl) return;
    ensureFreshDay();
    const all = getAllExercises();
    const activeEx = activeExId ? all.find((x) => x.id === activeExId) : null;

    if (activeEx) {
      const rem = timerRunning ? timerRemSec : activeEx.durationSec;
      paneEl.innerHTML = `
        <div class="hx-detail">
          <div class="hx-detail-top">
            <div class="hx-pose">${renderPoseSvg(activeEx.pose)}</div>
            <div class="hx-detail-info">
              <div class="hx-zone">${esc(activeEx.zoneLabel)} · ${esc(activeEx.reps)}</div>
              <div class="fw-h-title">${esc(activeEx.title)}</div>
              <div class="hx-timer" id="he-ex-countdown">${rem} сек</div>
            </div>
          </div>
          <ol class="hx-steps">
            ${(activeEx.steps || []).map((s) => `<li>${esc(s)}</li>`).join('')}
          </ol>
        </div>
      `;
      return;
    }

    const filtered = zoneFilter === 'all' ? all : all.filter((x) => x.zone === zoneFilter);
    const ZONES = [
      ['all', 'Все'],
      ['neck', 'Шея'],
      ['back', 'Спина'],
      ['hands', 'Кисти'],
      ['legs', 'Ноги']
    ];

    paneEl.innerHTML = `
      <div class="hx-bar">
        <span>Выполнено: <strong>${state.doneToday}</strong></span>
        <div class="hx-seg">
          ${[45, 60, 90, 120].map((m) => `<button type="button" class="${state.remindMin === m ? 'active' : ''}" data-hx-rem="${m}">${m}м</button>`).join('')}
        </div>
      </div>

      <div class="hx-zones">
        ${ZONES.map(([zId, zName]) => `<button type="button" class="hx-zbtn ${zoneFilter === zId ? 'active' : ''}" data-hx-zone="${zId}">${zName}</button>`).join('')}
      </div>

      ${addFormOpen ? `
        <div class="hx-form">
          <input type="text" class="hx-inp" id="hx-new-title" placeholder="Название упражнения">
          <div class="hx-frow">
            <select class="hx-inp" id="hx-new-zone">
              <option value="neck">Шея</option>
              <option value="back">Спина</option>
              <option value="hands">Кисти</option>
              <option value="legs">Ноги</option>
            </select>
            <input type="number" class="hx-inp" id="hx-new-sec" min="10" max="180" value="30" placeholder="Сек">
          </div>
          <input type="text" class="hx-inp" id="hx-new-step" placeholder="Краткая техника выполнения">
          <button type="button" class="fw-btn-violet fw-h-btn" id="hx-save-custom">Сохранить упражнение</button>
        </div>
      ` : ''}

      <div class="hx-list">
        ${filtered.map((ex) => `
          <div class="hx-item" data-hx-open="${esc(ex.id)}">
            <div class="hx-item-main">
              <div class="hx-item-title">${esc(ex.title)}</div>
              <div class="hx-item-sub">${esc(ex.zoneLabel)} · ${ex.durationSec} сек · ${esc(ex.reps)}</div>
            </div>
            ${ex.isCustom ? `<button type="button" class="hx-del" data-hx-del="${esc(ex.id)}" title="Удалить">✕</button>` : '<span class="hx-go">▶</span>'}
          </div>
        `).join('')}
      </div>
    `;

    paneEl.querySelectorAll('[data-hx-rem]').forEach((b) => {
      b.onclick = () => {
        state.remindMin = Number(b.dataset.hxRem) || 60;
        saveState();
        render();
      };
    });

    paneEl.querySelectorAll('[data-hx-zone]').forEach((b) => {
      b.onclick = () => {
        zoneFilter = b.dataset.hxZone;
        render();
      };
    });

    if (addFormOpen) {
      paneEl.querySelector('#hx-save-custom').onclick = () => {
        const title = paneEl.querySelector('#hx-new-title').value.trim();
        if (!title) return;
        const zone = paneEl.querySelector('#hx-new-zone').value || 'back';
        const zoneMap = { neck: 'Шея', back: 'Спина', hands: 'Кисти', legs: 'Ноги' };
        const durationSec = Math.min(180, Math.max(10, Number(paneEl.querySelector('#hx-new-sec').value) || 30));
        const stepTxt = paneEl.querySelector('#hx-new-step').value.trim() || 'Выполняйте плавно, без боли и резких движений.';
        state.customExercises.unshift({
          id: 'cust_' + Date.now(),
          isCustom: true,
          zone,
          zoneLabel: zoneMap[zone] || 'Спина',
          title,
          durationSec,
          reps: `${durationSec} секунд`,
          pose: zone,
          steps: [stepTxt]
        });
        saveState();
        addFormOpen = false;
        render();
        window.FlowHealthCore?.refreshFooter?.();
      };
    }

    paneEl.querySelectorAll('[data-hx-del]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        state.customExercises = state.customExercises.filter((x) => x.id !== b.dataset.hxDel);
        saveState();
        render();
      };
    });

    paneEl.querySelectorAll('[data-hx-open]').forEach((el) => {
      el.onclick = () => {
        stopExerciseTimer();
        activeExId = el.dataset.hxOpen;
        const found = getAllExercises().find((x) => x.id === activeExId);
        timerRemSec = found ? found.durationSec : 30;
        render();
        window.FlowHealthCore?.refreshFooter?.();
      };
    });
  }

  function checkExercisesReminder() {
    if (window.FlowShiftWalk?.isWorkingNow && !window.FlowShiftWalk.isWorkingNow()) return;
    if (!window.FlowHealthCore?.isTabEnabled?.('exercises')) return;
    if (timerRunning) return;
    ensureFreshDay();
    const now = Date.now();
    const minSinceDone = (now - state.lastDoneAt) / 60000;
    const minSinceRem = (now - state.lastRemindAt) / 60000;
    if (minSinceDone >= state.remindMin && minSinceRem >= state.remindMin) {
      state.lastRemindAt = now;
      saveState();
      window.FlowHealthCore?.notify({
        tabId: 'exercises',
        title: '🤸 Время короткой разминки (30 сек)',
        body: 'Сделайте 1 простое упражнение для шеи, плеч или кистей рук.',
        accent: '#a78bfa',
        bg: '#1c152e',
        tagLabel: 'ОФИСНАЯ РАЗМИНКА'
      });
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'exercises',
    icon: '🤸',
    label: 'Разминка',
    defaultSub: '0 вып.',
    mount(pane) {
      paneEl = pane;
      updateTabBadge();
      render();
      setInterval(checkExercisesReminder, 30000);
    },
    renderFooter,
    onActivate() {
      updateTabBadge();
      render();
    }
  });
})();
