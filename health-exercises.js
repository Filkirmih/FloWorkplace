(() => {
  'use strict';

  const STORAGE_KEY = 'flow_health_exercises_v1';

  const CATALOG = [
    // --- ШЕЯ ---
    {
      id: 'neck_retract',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: '«Черепашка» (задвиг подбородка)',
      dur: 30,
      anim: 'neck_retract',
      steps: 'Не наклоняя голову, плавно сдвиньте подбородок строго назад (как будто делаете «двойной подбородок»), задержите на 3 сек и расслабьте.',
      stealth: 'Со стороны выглядит так, будто вы просто вчитываетесь в мелкий текст на мониторе.'
    },
    {
      id: 'neck_tilt',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: 'Мягкий наклон уха к плечу',
      dur: 30,
      anim: 'neck_tilt',
      steps: 'Опустите оба плеча вниз и плавно наклоните правое ухо к правому плечу на 5 сек, затем так же плавно влево.',
      stealth: 'Выглядит как естественное задумчивое покачивание головой во время чтения.'
    },
    {
      id: 'neck_turn',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: 'Медленный поворот в стороны',
      dur: 30,
      anim: 'neck_turn',
      steps: 'Держите спину ровно и медленно поверните голову вправо до лёгкого натяжения, задержите на 4 сек, затем влево.',
      stealth: 'Можно делать, якобы осматривая кабинет или глядя в окно.'
    },
    {
      id: 'neck_nod',
      zone: 'neck',
      zoneLabel: 'Шея',
      title: 'Микро-кивок и вытяжение затылка',
      dur: 30,
      anim: 'neck_nod',
      steps: 'Слегка опустите подбородок к груди (на 2–3 см) и потянитесь затылком вверх по диагонали, растягивая заднюю поверхность шеи.',
      stealth: 'Абсолютно незаметно — похоже на лёгкий кивок самому себе.'
    },

    // --- ПЛЕЧИ И СПИНА ---
    {
      id: 'sh_shrug',
      zone: 'back',
      zoneLabel: 'Плечи и спина',
      title: 'Подъём и сброс плеч',
      dur: 30,
      anim: 'sh_shrug',
      steps: 'На вдохе подтяните плечи вверх к ушам на 3 секунды, а на выдохе полностью сбросьте их вниз и отведите чуть назад.',
      stealth: 'Выглядит как глубокий спокойный вздох за работой.'
    },
    {
      id: 'sh_blades',
      zone: 'back',
      zoneLabel: 'Плечи и спина',
      title: 'Сведение лопаток в кресле',
      dur: 30,
      anim: 'sh_blades',
      steps: 'Положите предплечья на подлокотники и мягко сведите лопатки к позвоночнику на 4 секунды, раскрывая грудную клетку.',
      stealth: 'Руки остаются на подлокотниках или столе — движение видно только вам.'
    },
    {
      id: 'back_arch',
      zone: 'back',
      zoneLabel: 'Плечи и спина',
      title: '«Кошка» сидя на стуле',
      dur: 30,
      anim: 'back_arch',
      steps: 'Ладони на бёдрах: на вдохе мягко прогните грудной отдел вперёд, на выдохе слегка округлите спину и потянитесь лопатками назад.',
      stealth: 'Амплитуда всего 3–4 см — со стороны выглядит как обычная смена позы в кресле.'
    },
    {
      id: 'back_twist',
      zone: 'back',
      zoneLabel: 'Плечи и спина',
      title: 'Скрытая скрутка за подлокотник',
      dur: 35,
      anim: 'back_twist',
      steps: 'Не отрывая таз от сиденья, возьмитесь правой рукой за левый подлокотник (или край стола) и мягко поверните корпус влево на 5 сек, затем вправо.',
      stealth: 'Похоже, что вы просто повернулись за чем-то на краю стола.'
    },

    // --- КИСТИ И ЗАПЯСТЬЯ ---
    {
      id: 'wrist_fan',
      zone: 'wrists',
      zoneLabel: 'Кисти',
      title: 'Кулак — Веер (против туннельного синдрома)',
      dur: 30,
      anim: 'wrist_fan',
      steps: 'Опустите руки на колени под стол: сожмите пальцы в плотный кулак на 2 сек, затем максимально широко растопырьте их «веером» на 3 сек.',
      stealth: 'Делается полностью под столом на коленях — никто в офисе не увидит.'
    },
    {
      id: 'wrist_pray',
      zone: 'wrists',
      zoneLabel: 'Кисти',
      title: '«Намасте» у груди или под столом',
      dur: 30,
      anim: 'wrist_pray',
      steps: 'Соедините ладони перед собой, опускайте их вниз, не размыкая оснований ладоней, пока не почувствуете приятное растяжение предплечий.',
      stealth: 'Выглядит как привычный жест сосредоточенности перед монитором.'
    },
    {
      id: 'wrist_wave',
      zone: 'wrists',
      zoneLabel: 'Кисти',
      title: 'Плавные круги запястьями',
      dur: 30,
      anim: 'wrist_wave',
      steps: 'Сцепите пальцы в замок на уровне живота и плавно рисуйте восьмёрку или круги запястьями по 15 секунд в каждую сторону.',
      stealth: 'Руки в замке у корпуса выглядят абсолютно естественно.'
    },
    {
      id: 'wrist_thumb',
      zone: 'wrists',
      zoneLabel: 'Кисти',
      title: 'Касание каждого пальца большим',
      dur: 30,
      anim: 'wrist_thumb',
      steps: 'Поочерёдно с лёгким нажимом соединяйте подушечку большого пальца с указательным, средним, безымянным и мизинцем и обратно.',
      stealth: 'Отлично снимает спазм от мышки и полностью скрыто под столешницей.'
    },

    // --- НОГИ И ПРЕСС ---
    {
      id: 'legs_pump',
      zone: 'legs',
      zoneLabel: 'Ноги и пресс',
      title: 'Перекаты «Пятка — Носок» (насос для вен)',
      dur: 35,
      anim: 'legs_pump',
      steps: 'Стопы под столом: поднимитесь высоко на носки на 2 сек, опуститесь и потяните носки на себя, опираясь только на пятки.',
      stealth: 'Включает мышечный насос голеней от отёков и абсолютно невидимо под столом.'
    },
    {
      id: 'legs_extend',
      zone: 'legs',
      zoneLabel: 'Ноги и пресс',
      title: 'Выпрямление ног под столом',
      dur: 35,
      anim: 'legs_extend',
      steps: 'По очереди или обе сразу выпрямите ноги в коленях под столом параллельно полу, потяните носки на себя на 4 сек и опустите.',
      stealth: 'Если под столом есть свободное пространство, это 100% невидимая нагрузка на квадрицепсы.'
    },
    {
      id: 'core_vacuum',
      zone: 'legs',
      zoneLabel: 'Ноги и пресс',
      title: 'Изометрический пресс + ягодицы',
      dur: 30,
      anim: 'core_vacuum',
      steps: 'Сидя ровно, на выдохе напрягите мышцы пресса и ягодиц на 5 секунд (дыхание не задерживайте), затем полностью расслабьте на 3 сек.',
      stealth: 'Нулевое внешнее движение — можно выполнять даже во время видеозвонка.'
    },
    {
      id: 'legs_ankle',
      zone: 'legs',
      zoneLabel: 'Ноги и пресс',
      title: 'Вращение стопами в воздухе',
      dur: 30,
      anim: 'legs_ankle',
      steps: 'Приподнимите стопы на 2–3 см от пола под столом и плавно повращайте голеностопами по кругу внутрь и наружу.',
      stealth: 'Мгновенно разгоняет застой крови в стопах без единого лишнего движения корпуса.'
    }
  ];
  let state = loadState();
  let paneEl = null;
  let canvasEl = null;
  let ctx = null;
  let running = false;
  let elapsedSec = 0;
  let lastFrameMs = 0;
  let rafId = null;
  let remindTimer = null;

  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      const today = getTodayKey();
      const favs = Array.isArray(raw?.favorites)
        ? raw.favorites.filter(id => CATALOG.some(x => x.id === id))
        : ['neck_retract', 'sh_blades', 'wrist_fan', 'legs_pump'];
      const curId = raw?.currentId && CATALOG.some(x => x.id === raw.currentId)
        ? raw.currentId
        : CATALOG[0].id;
      return {
        dateKey: today,
        doneToday: raw?.dateKey === today ? Math.max(0, Number(raw.doneToday) || 0) : 0,
        view: ['random', 'program', 'catalog'].includes(raw?.view) ? raw.view : 'random',
        zoneFilter: ['all', 'neck', 'back', 'wrists', 'legs'].includes(raw?.zoneFilter) ? raw.zoneFilter : 'all',
        favorites: favs,
        currentId: curId,
        programIdx: Math.max(0, Number(raw?.programIdx) || 0),
        remindMin: [0, 30, 45, 60, 90].includes(Number(raw?.remindMin)) ? Number(raw.remindMin) : 45,
        nextRemindAt: Number(raw?.nextRemindAt) || 0
      };
    } catch (e) {
      return {
        dateKey: getTodayKey(),
        doneToday: 0,
        view: 'random',
        zoneFilter: 'all',
        favorites: ['neck_retract', 'sh_blades', 'wrist_fan', 'legs_pump'],
        currentId: CATALOG[0].id,
        programIdx: 0,
        remindMin: 45,
        nextRemindAt: 0
      };
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function ensureToday() {
    const today = getTodayKey();
    if (state.dateKey !== today) {
      state.dateKey = today;
      state.doneToday = 0;
      saveState();
    }
  }

  function getCurrentExercise() {
    if (state.view === 'program' && state.favorites.length > 0) {
      const idx = state.programIdx % state.favorites.length;
      const favId = state.favorites[idx];
      return CATALOG.find(x => x.id === favId) || CATALOG[0];
    }
    return CATALOG.find(x => x.id === state.currentId) || CATALOG[0];
  }

  function pickRandomExercise() {
    const pool = CATALOG.filter(x => x.id !== state.currentId);
    const chosen = pool[Math.floor(Math.random() * pool.length)] || CATALOG[0];
    state.currentId = chosen.id;
    running = false;
    elapsedSec = 0;
    saveState();
    render();
  }

  function nextProgramStep() {
    if (!state.favorites.length) {
      pickRandomExercise();
      return;
    }
    state.programIdx = (state.programIdx + 1) % state.favorites.length;
    state.currentId = state.favorites[state.programIdx];
    running = false;
    elapsedSec = 0;
    saveState();
    render();
  }

  function toggleFavorite(id, e) {
    if (e) e.stopPropagation();
    const idx = state.favorites.indexOf(id);
    if (idx >= 0) {
      state.favorites.splice(idx, 1);
      if (state.programIdx >= state.favorites.length) state.programIdx = 0;
    } else {
      state.favorites.push(id);
    }
    saveState();
    render();
  }

  function scheduleNextReminder(fromNow = true) {
    if (state.remindMin <= 0) {
      state.nextRemindAt = 0;
      saveState();
      return;
    }
    if (fromNow || !state.nextRemindAt || state.nextRemindAt <= Date.now()) {
      state.nextRemindAt = Date.now() + state.remindMin * 60 * 1000;
      saveState();
    }
  }

  function isInsideShiftHours() {
    const sw = window.FlowShiftWalk?.getState?.();
    if (!sw || !sw.start || !sw.end) return true;
    const now = new Date();
    const curMin = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = sw.start.split(':').map(Number);
    const [eh, em] = sw.end.split(':').map(Number);
    const startMin = (sh || 0) * 60 + (sm || 0);
    let endMin = (eh || 0) * 60 + (em || 0);
    if (endMin <= startMin) endMin += 1440;
    const adjCur = curMin < startMin - 180 && endMin > 1440 ? curMin + 1440 : curMin;
    return adjCur >= startMin && adjCur <= endMin;
  }

  function injectStyles() {
    if (document.getElementById('fw-health-ex-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-health-ex-styles';
    st.textContent = [
      '.hx-tabs{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;flex-shrink:0}',
      '.hx-tbtn{height:28px;border-radius:9px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10.5px;font-weight:500}',
      '.hx-tbtn.active{background:rgba(167,139,250,.22);border-color:rgba(167,139,250,.62);color:#f3e8ff;font-weight:600}',
      '.hx-card{background:rgba(10,14,22,.48);border:1px solid rgba(167,139,250,.32);border-radius:15px;padding:9px 10px;display:flex;flex-direction:column;gap:8px}',
      '.hx-top{display:flex;gap:10px;align-items:center}',
      '.hx-anim-box{width:108px;height:96px;border-radius:12px;background:radial-gradient(circle at 50% 45%,rgba(46,35,89,.65),rgba(11,15,25,.95));border:1px solid rgba(167,139,250,.28);flex-shrink:0;overflow:hidden;position:relative}',
      '.hx-anim-box canvas{width:100%;height:100%;display:block}',
      '.hx-info{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;text-align:left}',
      '.hx-zrow{display:flex;align-items:center;justify-content:space-between;gap:4px}',
      '.hx-zpill{font-size:9.5px;font-weight:600;padding:2px 7px;border-radius:6px;background:rgba(167,139,250,.2);color:#d8b4fe}',
      '.hx-fav{background:transparent;border:none;color:var(--muted);font-size:14px;padding:1px 4px;line-height:1}',
      '.hx-fav.saved{color:#e5c05b}',
      '.hx-title{font-size:12.5px;font-weight:600;color:var(--text);line-height:1.28}',
      '.hx-stealth{font-size:10.5px;color:#a7f3d0;line-height:1.3}',
      '.hx-steps{font-size:11px;color:var(--muted);line-height:1.38;text-align:left;background:rgba(255,255,255,.03);border-radius:9px;padding:6px 8px}',
      '.hx-cat-filters{display:flex;gap:4px;flex-wrap:wrap}',
      '.hx-fchip{padding:3px 7px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10px}',
      '.hx-fchip.active{background:rgba(167,139,250,.22);border-color:rgba(167,139,250,.55);color:var(--text);font-weight:600}',
      '.hx-cat-list{display:flex;flex-direction:column;gap:4px;max-height:195px;overflow-y:auto;padding-right:2px}',
      '.hx-citem{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:9px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.05);cursor:pointer;text-align:left}',
      '.hx-citem:hover{background:rgba(255,255,255,.07)}',
      '.hx-citem.cur{border-color:rgba(167,139,250,.55);background:rgba(167,139,250,.14)}',
      '.hx-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;color:var(--muted)}',
      '.hx-seg{display:flex;gap:3px}',
      '.hx-seg button{padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);font-size:10px}',
      '.hx-seg button.active{background:rgba(167,139,250,.22);border-color:rgba(167,139,250,.55);color:var(--text);font-weight:600}'
    ].join('');
    document.head.appendChild(st);
  }
  function drawExerciseAnimation(ex, nowMs) {
    if (!canvasEl || !ctx) return;
    const w = 108, h = 96;
    if (canvasEl.width !== w || canvasEl.height !== h) {
      canvasEl.width = w;
      canvasEl.height = h;
    }
    ctx.clearRect(0, 0, w, h);

    const t = nowMs * 0.0026;
    const p = (Math.sin(t) + 1) * 0.5; // Плавная фаза 0..1

    // Пол и офисное кресло (единый стиль Flow Workplace)
    ctx.strokeStyle = 'rgba(255,255,255,.15)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(12, 86); ctx.lineTo(96, 86); ctx.stroke();

    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(34, 42); ctx.lineTo(34, 66); ctx.lineTo(56, 66);
    ctx.moveTo(45, 66); ctx.lineTo(45, 85);
    ctx.moveTo(38, 85); ctx.lineTo(52, 85);
    ctx.stroke();

    // Подсветка активной зоны тела
    const glowZone = (gx, gy, r) => {
      const g = ctx.createRadialGradient(gx, gy, 1, gx, gy, r);
      g.addColorStop(0, 'rgba(167,139,250,.55)');
      g.addColorStop(1, 'rgba(167,139,250,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(gx, gy, r, 0, Math.PI * 2); ctx.fill();
    };

    const a = ex.anim;
    let headX = 46, headY = 27, shX = 45, shY = 38, hipX = 44, hipY = 64;
    let kneeX = 62, kneeY = 64, footX = 62, footY = 83;
    let handX = 62, handY = 52;

    if (a === 'neck_retract') { headX = 50 - p * 6; glowZone(headX, headY, 13); }
    else if (a === 'neck_tilt') { headX = 46 + (p - 0.5) * 6; headY = 27 + Math.abs(p - 0.5) * 2; glowZone(headX, headY, 13); }
    else if (a === 'neck_turn') { headX = 46 + (p - 0.5) * 4; glowZone(headX, headY, 13); }
    else if (a === 'neck_nod') { headX = 46 + p * 2; headY = 27 + p * 3; glowZone(headX, headY, 13); }
    else if (a === 'sh_shrug') { shY = 38 - p * 5; headY = 27 - p * 2; glowZone(shX, shY, 14); }
    else if (a === 'sh_blades') { shX = 45 + p * 3; handX = 58 - p * 4; glowZone(shX, shY, 15); }
    else if (a === 'back_arch') { shX = 45 + (p - 0.5) * 7; glowZone(45, 50, 16); }
    else if (a === 'back_twist') { shX = 45 + (p - 0.5) * 5; handX = 56 + (p - 0.5) * 8; glowZone(45, 50, 16); }
    else if (a === 'wrist_fan' || a === 'wrist_pray' || a === 'wrist_wave' || a === 'wrist_thumb') {
      handX = a === 'wrist_pray' ? 60 : 62;
      handY = a === 'wrist_pray' ? 44 + p * 6 : 56 + (p - 0.5) * 4;
      glowZone(handX, handY, 14);
    }
    else if (a === 'legs_pump') { footY = 83 - p * 4; glowZone(footX, footY, 13); }
    else if (a === 'legs_extend') { footX = 62 + p * 16; footY = 83 - p * 18; glowZone(70, 72, 15); }
    else if (a === 'legs_ankle') { footY = 80 + Math.sin(t * 2) * 2; footX = 63 + Math.cos(t * 2) * 3; glowZone(footX, footY, 13); }
    else if (a === 'core_vacuum') { glowZone(46, 54, 14 + p * 4); }

    // Ноги
    ctx.strokeStyle = '#5b9bd5';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(hipX, hipY); ctx.lineTo(kneeX, kneeY); ctx.lineTo(footX, footY);
    ctx.stroke();

    // Корпус
    ctx.strokeStyle = '#68b88e';
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.quadraticCurveTo(44 + (a === 'back_arch' ? (p - 0.5) * 6 : 0), 51, shX, shY);
    ctx.stroke();

    // Голова
    ctx.fillStyle = '#f5cbb4';
    ctx.beginPath(); ctx.arc(headX, headY, 6.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#4a3728';
    ctx.beginPath(); ctx.arc(headX - 1, headY - 1.5, 5.8, Math.PI * 0.85, Math.PI * 2.05); ctx.fill();

    // Рука
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(shX, shY + 2);
    ctx.lineTo(shX + 4, 51);
    ctx.lineTo(handX, handY);
    ctx.stroke();

    // Кисть
    ctx.fillStyle = '#f5cbb4';
    ctx.beginPath(); ctx.arc(handX, handY, 2.6 + (a === 'wrist_fan' ? p * 1.4 : 0), 0, Math.PI * 2); ctx.fill();
  }

  function syncNavSub() {
    ensureToday();
    if (running) {
      const ex = getCurrentExercise();
      const left = Math.max(0, Math.ceil(ex.dur - elapsedSec));
      window.FlowHealthCore?.setTabSub('exercises', `${left} сек`);
    } else {
      window.FlowHealthCore?.setTabSub('exercises', `${state.doneToday} упр.`);
    }
  }

  function checkExerciseReminder() {
    ensureToday();
    if (!running) syncNavSub();
    if (running || state.remindMin <= 0 || !state.nextRemindAt) return;
    if (Date.now() < state.nextRemindAt) return;

    scheduleNextReminder(true);
    if (!isInsideShiftHours()) return;

    pickRandomExercise();
    const ex = getCurrentExercise();
    window.FlowHealthCore?.notify({
      tabId: 'exercises',
      title: `🤸 Разминка: ${ex.title}`,
      body: `${ex.steps} (${ex.dur} сек сидя в кресле)`,
      accent: '#a78bfa',
      bg: '#1c1530',
      tagLabel: 'ОФИСНАЯ РАЗМИНКА'
    });
  }

  function startExercise() {
    running = true;
    elapsedSec = 0;
    lastFrameMs = performance.now();
    window.FlowHealthCore?.setTabAlert('exercises', false);
    render();
    if (!rafId) rafId = requestAnimationFrame(animLoop);
  }

  function finishExercise(completed = false) {
    running = false;
    elapsedSec = 0;
    if (completed) {
      ensureToday();
      state.doneToday += 1;
      scheduleNextReminder(true);
      window.FlowHealthCore?.playSoftCue();
      if (state.view === 'program' && state.favorites.length > 0) {
        state.programIdx = (state.programIdx + 1) % state.favorites.length;
        state.currentId = state.favorites[state.programIdx];
      } else if (state.view === 'random') {
        const pool = CATALOG.filter(x => x.id !== state.currentId);
        const next = pool[Math.floor(Math.random() * pool.length)];
        if (next) state.currentId = next.id;
      }
      saveState();
    }
    render();
  }

    function animLoop(nowMs) {
    rafId = requestAnimationFrame(animLoop);
    if (!paneEl || paneEl.offsetParent === null || document.visibilityState !== 'visible') {
      lastFrameMs = nowMs;
      return;
    }
    const minStep = running ? 0.016 : 0.045;
    const dt = (nowMs - (lastFrameMs || nowMs)) / 1000;
    if (dt < minStep) return;
    lastFrameMs = nowMs;

    const ex = getCurrentExercise();
    if (running) {
      elapsedSec += Math.min(0.1, dt);
      syncNavSub();
      const btn = paneEl.querySelector('#hx-run-btn');
      if (btn) {
        const left = Math.max(0, Math.ceil(ex.dur - elapsedSec));
        btn.textContent = `⏹ Идёт: ${left} сек`;
      }
      if (elapsedSec >= ex.dur) {
        finishExercise(true);
        return;
      }
    }
    drawExerciseAnimation(ex, nowMs);
  }

  function render() {
    syncNavSub();
    if (!paneEl) return;

    const ex = getCurrentExercise();
    const isFav = state.favorites.includes(ex.id);
    const progStep = state.favorites.length
      ? `${(state.programIdx % state.favorites.length) + 1}/${state.favorites.length}`
      : '0';

    const tabsHtml = `
      <div class="hx-tabs">
        <button type="button" class="hx-tbtn ${state.view === 'random' ? 'active' : ''}" data-xview="random">🎲 Случайное</button>
        <button type="button" class="hx-tbtn ${state.view === 'program' ? 'active' : ''}" data-xview="program">⭐ Моя (${state.favorites.length})</button>
        <button type="button" class="hx-tbtn ${state.view === 'catalog' ? 'active' : ''}" data-xview="catalog">📋 Каталог (${CATALOG.length})</button>
      </div>
    `;

    if (state.view === 'catalog') {
      const zones = [
        ['all', 'Все'],
        ['neck', 'Шея'],
        ['back', 'Спина'],
        ['wrists', 'Кисти'],
        ['legs', 'Ноги']
      ];
      const filtered = state.zoneFilter === 'all'
        ? CATALOG
        : CATALOG.filter(x => x.zone === state.zoneFilter);

      paneEl.innerHTML = `
        ${tabsHtml}
        <div class="hx-cat-filters">
          ${zones.map(([zid, zlbl]) =>
            `<button type="button" class="hx-fchip ${state.zoneFilter === zid ? 'active' : ''}" data-zflt="${zid}">${zlbl}</button>`
          ).join('')}
        </div>
        <div class="hx-cat-list">
          ${filtered.map(item => {
            const fav = state.favorites.includes(item.id);
            const cur = item.id === ex.id;
            return `<div class="hx-citem ${cur ? 'cur' : ''}" data-pick-id="${item.id}">
              <div style="min-width:0;flex:1">
                <div style="font-size:11.5px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${item.title}</div>
                <div style="font-size:10px;color:var(--muted)">${item.zoneLabel} · ${item.dur} сек</div>
              </div>
              <button type="button" class="hx-fav ${fav ? 'saved' : ''}" data-fav-id="${item.id}" title="В мою программу">${fav ? '★' : '☆'}</button>
            </div>`;
          }).join('')}
        </div>
      `;

      paneEl.querySelectorAll('[data-xview]').forEach(b => {
        b.onclick = () => { running = false; state.view = b.dataset.xview; saveState(); render(); };
      });
      paneEl.querySelectorAll('[data-zflt]').forEach(b => {
        b.onclick = () => { state.zoneFilter = b.dataset.zflt; saveState(); render(); };
      });
      paneEl.querySelectorAll('[data-pick-id]').forEach(row => {
        row.onclick = () => {
          state.currentId = row.dataset.pickId;
          state.view = 'random';
          running = false;
          saveState();
          render();
        };
      });
      paneEl.querySelectorAll('[data-fav-id]').forEach(b => {
        b.onclick = e => toggleFavorite(b.dataset.favId, e);
      });
      return;
    }

    const emptyProgHint = state.view === 'program' && !state.favorites.length
      ? `<div class="fw-h-muted">Программа пуста — отметьте звёздочкой ★ любимые упражнения в «Каталоге» или ниже.</div>`
      : '';

    const nextBtnLabel = state.view === 'program' && state.favorites.length > 0
      ? `⏭ След. (${progStep})`
      : '🎲 Другое';

    paneEl.innerHTML = `
      ${tabsHtml}
      ${emptyProgHint}
      <div class="hx-card">
        <div class="hx-top">
          <div class="hx-anim-box"><canvas id="hx-canvas"></canvas></div>
          <div class="hx-info">
            <div class="hx-zrow">
              <span class="hx-zpill">${ex.zoneLabel} · ${ex.dur} сек</span>
              <button type="button" class="hx-fav ${isFav ? 'saved' : ''}" id="hx-star-cur" title="Добавить в мою программу">${isFav ? '★' : '☆'}</button>
            </div>
            <div class="hx-title">${ex.title}</div>
            <div class="hx-stealth">🤫 ${ex.stealth}</div>
          </div>
        </div>
        <div class="hx-steps">${ex.steps}</div>
      </div>

      <div class="fw-h-row">
        <button type="button" class="fw-h-btn ${running ? 'mint' : 'violet'}" id="hx-run-btn" style="flex:1">
          ${running ? `⏹ Идёт: ${ex.dur} сек` : `▶ Выполнить (${ex.dur} сек)`}
        </button>
        <button type="button" class="fw-h-btn sec" id="hx-next-btn">${nextBtnLabel}</button>
      </div>

      <div class="hx-foot">
        <span>Сигнал:</span>
        <div class="hx-seg">
          ${[0, 30, 45, 60, 90].map(min =>
            `<button type="button" data-xrem="${min}" class="${state.remindMin === min ? 'active' : ''}">${min === 0 ? 'Выкл' : min + 'м'}</button>`
          ).join('')}
        </div>
      </div>
    `;

    canvasEl = paneEl.querySelector('#hx-canvas');
    ctx = canvasEl ? canvasEl.getContext('2d') : null;
    drawExerciseAnimation(ex, performance.now());

    paneEl.querySelectorAll('[data-xview]').forEach(b => {
      b.onclick = () => { running = false; state.view = b.dataset.xview; saveState(); render(); };
    });
    paneEl.querySelector('#hx-star-cur').onclick = e => toggleFavorite(ex.id, e);
    paneEl.querySelector('#hx-run-btn').onclick = () => {
      running ? finishExercise(false) : startExercise();
    };
    paneEl.querySelector('#hx-next-btn').onclick = () => {
      state.view === 'program' ? nextProgramStep() : pickRandomExercise();
    };
    paneEl.querySelectorAll('[data-xrem]').forEach(b => {
      b.onclick = () => {
        state.remindMin = Number(b.dataset.xrem);
        scheduleNextReminder(true);
        saveState();
        render();
      };
    });

    if (!rafId) {
      rafId = requestAnimationFrame(animLoop);
    }
  }

  function mount(container) {
    injectStyles();
    paneEl = container;
    scheduleNextReminder(false);
    render();
    if (!remindTimer) {
      remindTimer = setInterval(checkExerciseReminder, 25000);
    }
  }

  window.FlowHealthCore?.registerTab({
    id: 'exercises',
    icon: '🤸',
    label: 'Разминка',
    defaultSub: '0 упр.',
    mount,
    onActivate: render
  });

  window.FlowHealthExercises = {
    pickRandom: pickRandomExercise,
    getState: () => structuredClone(state)
  };
})();
