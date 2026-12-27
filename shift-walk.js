(() => {
  'use strict';

  const STORAGE_KEY = 'flow_shift_walk_v1';

  const DEFAULT_STATE = {
    visible: true,
    gender: 'male', // 'male' | 'female'
    start: '09:00',
    lunch: '13:00',
    lunchNote: 'Обеденный перерыв — время подкрепиться и отвлечься от экрана',
    end: '18:00',
    events: [] // { id, time: 'HH:MM', title, desc }
  };

  let state = loadState();
  let rootEl = null;
  let activePopover = null; // { type: 'milestone'|'settings', id?: string }
  let tickTimer = null;

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_STATE);
      return {
        visible: raw.visible !== false,
        gender: raw.gender === 'female' ? 'female' : 'male',
        start: isValidTime(raw.start) ? raw.start : '09:00',
        lunch: isValidTime(raw.lunch) ? raw.lunch : '13:00',
        lunchNote: typeof raw.lunchNote === 'string' ? raw.lunchNote : DEFAULT_STATE.lunchNote,
        end: isValidTime(raw.end) ? raw.end : '18:00',
        events: Array.isArray(raw.events)
          ? raw.events.filter(e => e && isValidTime(e.time) && typeof e.title === 'string').slice(0, 12)
          : []
      };
    } catch (e) {
      return structuredClone(DEFAULT_STATE);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  function isValidTime(str) {
    return typeof str === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(str);
  }

  function timeToMin(str) {
    const [h, m] = String(str || '00:00').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function formatDurationMin(totalMin) {
    const abs = Math.abs(Math.round(totalMin));
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    if (h > 0 && m > 0) return `${h} ч ${m} мин`;
    if (h > 0) return `${h} ч`;
    return `${m} мин`;
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  // --- Векторный персонаж (5 стадий усталости + привал) ---
  function buildCharacterSvg(stage, gender, isResting) {
    const isFemale = gender === 'female';
    const hairColor = isFemale ? '#c86d51' : '#3a2e28';
    const skin = '#f5cbb7';
    const shirt = isFemale ? '#f3e8ff' : '#e6eef8';
    const jacket = isFemale ? '#7c3aed' : '#2b4c7e';
    const pants = isFemale ? '#312e81' : '#1e293b';

    // Прическа (на 4 и 5 стадии добавляются растрепанные пряди)
    const messyHair = stage >= 3
      ? `<path d="M15 7 L12 3 M20 5 L19 1 M25 6 L28 2 M27 10 L31 8" stroke="${hairColor}" stroke-width="1.5" stroke-linecap="round"/>`
      : '';

    const hairBack = isFemale
      ? `<path d="M15 11 Q13 19 15 24 L25 24 Q27 19 25 11 Z" fill="${hairColor}"/>`
      : '';

    const hairTop = isFemale
      ? `<path d="M15 11 Q20 4 26 11 Q25 8 20 8 Q16 8 15 11 Z" fill="${hairColor}"/>`
      : `<path d="M15 11 Q16 5 21 5 Q26 5 26 11 Q23 8 18 8 Z" fill="${hairColor}"/>`;

    // Стадия 5 (92–100%): ползком на четвереньках к дому
    if (stage === 4 && !isResting) {
      return `<svg class="sw-char-svg is-crawling" viewBox="0 0 46 34" width="46" height="34">
        <ellipse cx="23" cy="31" rx="16" ry="2.2" fill="rgba(0,0,0,.4)"/>
        <!-- Ноги сзади -->
        <path d="M8 25 L4 29 L9 30" stroke="${pants}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <path d="M13 25 L10 30 L15 30" stroke="${pants}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <!-- Горизонтальное тело в рубашке -->
        <rect x="11" y="18" width="17" height="7" rx="3.5" fill="${shirt}"/>
        <!-- Ослабленный галстук / воротник свисает -->
        <path d="M25 24 L24 29" stroke="#e05a5a" stroke-width="1.6" stroke-linecap="round"/>
        <!-- Руки ползут вперед -->
        <path class="sw-crawl-arm1" d="M26 23 L31 30 L35 30" stroke="${skin}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <path class="sw-crawl-arm2" d="M23 23 L26 30 L30 30" stroke="${skin}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <!-- Опущенная взъерошенная голова -->
        <g transform="translate(15, 9)">
          ${hairBack}
          <circle cx="20" cy="11" r="5.5" fill="${skin}"/>
          ${hairTop}
          <path d="M15 7 L12 4 M20 5 L20 1 M25 6 L28 3" stroke="${hairColor}" stroke-width="1.4" stroke-linecap="round"/>
          <!-- Усталый глаз и вздох -->
          <path d="M21 11 L24 12" stroke="#1e293b" stroke-width="1.3" stroke-linecap="round"/>
          <path d="M22 14 Q23.5 13 24.5 14.5" stroke="#1e293b" stroke-width="1.1" fill="none"/>
        </g>
      </svg>`;
    }

    // Привал во время отдыха таймера
    if (isResting) {
      return `<svg class="sw-char-svg is-resting" viewBox="0 0 40 42" width="40" height="42">
        <ellipse cx="20" cy="39" rx="12" ry="2.2" fill="rgba(0,0,0,.38)"/>
        ${hairBack}
        <!-- Сидящие ноги -->
        <path d="M18 28 L25 32 L26 38" stroke="${pants}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <path d="M16 28 L22 34 L21 38" stroke="${pants}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        <!-- Тело -->
        <rect x="14" y="16" width="8" height="13" rx="4" fill="${shirt}"/>
        <!-- Голова -->
        <circle cx="19" cy="10.5" r="5.5" fill="${skin}"/>
        ${hairTop}
        <path d="M20 10 Q21.5 9 23 10" stroke="#1e293b" stroke-width="1.2" fill="none"/>
        <path d="M20 13 Q21.5 14.5 23 13" stroke="#1e293b" stroke-width="1.2" fill="none"/>
        <!-- Кружка чая в руке -->
        <path d="M19 20 L25 22" stroke="${skin}" stroke-width="2.5" stroke-linecap="round"/>
        <rect x="25" y="19" width="4.5" height="5" rx="1" fill="#68b88e"/>
        <path d="M27 17 Q28 15 27 13" stroke="rgba(255,255,255,.6)" stroke-width="1.1" fill="none"/>
      </svg>`;
    }

    // Стадии 1–4: вертикальная ходьба с нарастающей сутулостью
    const torsoTilt = stage === 0 ? 0 : stage === 1 ? 3 : stage === 2 ? 10 : 21;
    const headDropX = stage === 2 ? 1.5 : stage === 3 ? 3.5 : 0;
    const headDropY = stage === 2 ? 1 : stage === 3 ? 2.5 : 0;
    const bodyFill = stage === 0 ? jacket : shirt;
    const walkClass = stage >= 3 ? 'is-tired-walk' : 'is-walking';

    // Кофе только на 1-й стадии (утро)
    const coffeeProp = stage === 0
      ? `<g transform="translate(26, 20)">
           <rect x="0" y="0" width="4.5" height="5.5" rx="1" fill="#f8fafc"/>
           <rect x="0" y="0" width="4.5" height="1.5" fill="#d97706"/>
           <path d="M2 -1.5 Q3 -3.5 2 -5.5" stroke="rgba(255,255,255,.65)" stroke-width="1" fill="none"/>
         </g>`
      : '';

    // Ослабленный галстук на 3-й стадии
    const looseTie = (stage === 2 && !isFemale)
      ? `<path d="M21 16 L23 23" stroke="#e05a5a" stroke-width="1.8" stroke-linecap="round"/>`
      : (stage === 0 && !isFemale)
        ? `<path d="M20.5 16 L20.5 23" stroke="#e05a5a" stroke-width="1.8" stroke-linecap="round"/>`
        : '';

    // На 4-й стадии рука держится за голову
    const armFront = stage === 3
      ? `<path d="M20 18 L25 14 L23 9" stroke="${skin}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      : stage === 0
        ? `<path d="M20 18 L26 22" stroke="${jacket}" stroke-width="2.6" stroke-linecap="round"/>`
        : `<path class="sw-arm-f" d="M20 18 L23 26" stroke="${skin}" stroke-width="2.4" stroke-linecap="round"/>`;

    return `<svg class="sw-char-svg ${walkClass}" viewBox="0 0 40 42" width="40" height="42">
      <ellipse cx="20" cy="39.5" rx="9" ry="2" fill="rgba(0,0,0,.38)"/>
      <!-- Ноги с анимацией шага -->
      <line class="sw-leg-b" x1="19" y1="27" x2="15" y2="38" stroke="${pants}" stroke-width="3.2" stroke-linecap="round"/>
      <line class="sw-leg-f" x1="20" y1="27" x2="24" y2="38" stroke="${pants}" stroke-width="3.2" stroke-linecap="round"/>
      <!-- Торс с наклоном усталости -->
      <g transform="rotate(${torsoTilt} 20 27)">
        <rect x="16" y="15.5" width="8" height="12.5" rx="3.8" fill="${bodyFill}"/>
        ${looseTie}
        ${coffeeProp}
        ${armFront}
      </g>
      <!-- Голова -->
      <g transform="translate(${headDropX}, ${headDropY})">
        ${hairBack}
        <circle cx="20.5" cy="10" r="5.4" fill="${skin}"/>
        ${hairTop}
        ${messyHair}
        <!-- Лицо -->
        ${stage >= 3
          ? `<path d="M21.5 9.5 L24 10.5" stroke="#1e293b" stroke-width="1.2" stroke-linecap="round"/>
             <path d="M21.5 13 Q23 12 24.5 13.2" stroke="#1e293b" stroke-width="1.1" fill="none"/>`
          : `<circle cx="22.5" cy="9.5" r="1" fill="#1e293b"/>
             <path d="M21.5 12.5 Q23 13.8 24.3 12.5" stroke="#1e293b" stroke-width="1.1" fill="none"/>`}
      </g>
    </svg>`;
  }
  function injectStyles() {
    if (document.getElementById('fw-shiftwalk-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-shiftwalk-styles';
    st.textContent = [
      'body.has-shift-walk .fw-shell{height:calc(100% - 66px)!important}',
      '.sw-dock{position:fixed;left:14px;right:14px;bottom:10px;height:56px;z-index:1200;max-width:1920px;margin:0 auto;background:var(--card);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid var(--brd);border-radius:16px;box-shadow:0 8px 24px rgba(0,0,0,.36);display:flex;align-items:center;gap:14px;padding:0 14px;user-select:none}',
      '.sw-dock.is-hidden{display:none!important}',
      '.sw-restore-pill{position:fixed;right:16px;bottom:10px;z-index:1200;height:28px;padding:0 11px;border-radius:10px;background:var(--card);backdrop-filter:blur(12px);border:1px solid var(--brd);color:var(--muted);font-size:11px;display:none;align-items:center;gap:6px;box-shadow:0 4px 14px rgba(0,0,0,.35)}',
      '.sw-restore-pill.show{display:inline-flex}',
      '.sw-restore-pill:hover{color:var(--text);border-color:rgba(255,255,255,.22)}',
      '.sw-info{display:flex;align-items:center;gap:10px;flex-shrink:0;min-width:185px}',
      '.sw-stat{display:flex;flex-direction:column;gap:1px;text-align:left}',
      '.sw-stat-main{font-size:12px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:6px}',
      '.sw-pct{font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:6px;background:rgba(91,155,213,.2);color:#9ac6ee}',
      '.sw-pct.done{background:rgba(104,184,142,.22);color:#8ce0b3}',
      '.sw-stat-sub{font-size:10.5px;color:var(--muted);white-space:nowrap}',
      '.sw-cfg-btn{height:28px;padding:0 9px;border-radius:9px;font-size:11px;font-weight:500;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--text);display:inline-flex;align-items:center;gap:4px;flex-shrink:0}',
      '.sw-cfg-btn:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.22)}',
      '.sw-track-wrap{flex:1;min-width:0;height:100%;position:relative;display:flex;align-items:flex-end;padding:0 18px 8px}',
      '.sw-road{position:relative;width:100%;height:4px;border-radius:4px;background:rgba(255,255,255,.12)}',
      '.sw-road-fill{position:absolute;left:0;top:0;bottom:0;border-radius:4px;background:linear-gradient(90deg,var(--work),#7dd3fc 65%,var(--rest));transition:width .6s ease}',
      '.sw-post{position:absolute;bottom:2px;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;cursor:pointer;z-index:3;padding:2px 4px 0}',
      '.sw-post:hover .sw-sign{border-color:rgba(255,255,255,.45);transform:translateY(-2px);background:rgba(30,38,52,.95)}',
      '.sw-sign{padding:2px 6px;border-radius:6px;background:rgba(18,23,34,.9);border:1px solid rgba(255,255,255,.16);font-size:9.5px;line-height:1.2;color:var(--text);white-space:nowrap;box-shadow:0 3px 8px rgba(0,0,0,.35);transition:all .18s;display:flex;align-items:center;gap:3px}',
      '.sw-post.is-passed .sw-sign{opacity:.62;border-color:rgba(104,184,142,.4)}',
      '.sw-post.is-next .sw-sign{border-color:var(--w1);box-shadow:0 0 10px rgba(229,192,91,.28)}',
      '.sw-post.is-home .sw-sign{border-color:rgba(104,184,142,.55);color:#aef0cc}',
      '.sw-pole{width:2px;height:13px;background:rgba(255,255,255,.28);border-radius:1px}',
      '.sw-post.is-passed .sw-pole{background:rgba(104,184,142,.55)}',
      '.sw-walker{position:absolute;bottom:4px;transform:translateX(-50%);z-index:5;pointer-events:auto;cursor:pointer;transition:left .8s linear;display:flex;flex-direction:column;align-items:center}',
      '.sw-mood-bubble{position:absolute;bottom:40px;white-space:nowrap;font-size:9.5px;padding:2px 7px;border-radius:7px;background:rgba(15,20,30,.92);border:1px solid rgba(255,255,255,.15);color:var(--text);opacity:0;transform:translateY(4px);pointer-events:none;transition:opacity .2s,transform .2s}',
      '.sw-walker:hover .sw-mood-bubble{opacity:1;transform:translateY(0)}',
      '.sw-char-svg.is-walking{animation:swBob .75s infinite ease-in-out}',
      '.sw-char-svg.is-tired-walk{animation:swBobSlow 1.35s infinite ease-in-out}',
      '.sw-char-svg.is-crawling{animation:swCrawlBob 1.1s infinite ease-in-out}',
      '.sw-char-svg.is-walking .sw-leg-f{transform-origin:20px 27px;animation:swLegA .75s infinite ease-in-out}',
      '.sw-char-svg.is-walking .sw-leg-b{transform-origin:19px 27px;animation:swLegB .75s infinite ease-in-out}',
      '.sw-char-svg.is-tired-walk .sw-leg-f{transform-origin:20px 27px;animation:swLegA 1.35s infinite ease-in-out}',
      '.sw-char-svg.is-tired-walk .sw-leg-b{transform-origin:19px 27px;animation:swLegB 1.35s infinite ease-in-out}',
      '.sw-char-svg.is-crawling .sw-crawl-arm1{animation:swCrawlArm 1.1s infinite ease-in-out}',
      '.sw-char-svg.is-crawling .sw-crawl-arm2{animation:swCrawlArm 1.1s infinite ease-in-out .55s}',
      '@keyframes swBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-2px)}}',
      '@keyframes swBobSlow{0%,100%{transform:translateY(0)}50%{transform:translateY(-1px)}}',
      '@keyframes swCrawlBob{0%,100%{transform:translateX(0)}50%{transform:translateX(2px)}}',
      '@keyframes swLegA{0%,100%{transform:rotate(-20deg)}50%{transform:rotate(22deg)}}',
      '@keyframes swLegB{0%,100%{transform:rotate(22deg)}50%{transform:rotate(-20deg)}}',
      '@keyframes swCrawlArm{0%,100%{transform:translateX(0)}50%{transform:translateX(3px)}}',
      '.sw-pop{position:fixed;bottom:74px;z-index:9600;width:330px;max-width:calc(100vw - 28px);background:rgba(19,24,35,.98);backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,.18);border-radius:18px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.72);display:flex;flex-direction:column;gap:10px;color:var(--text);font-size:12px}',
      '.sw-pop-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13.5px;font-weight:600}',
      '.sw-pop-close{width:26px;height:26px;border-radius:8px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted);font-size:13px;display:flex;align-items:center;justify-content:center}',
      '.sw-pop-close:hover{color:var(--text);background:rgba(255,255,255,.12)}',
      '.sw-pop-pill{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:8px;font-size:11.5px;font-weight:600;background:rgba(91,155,213,.18);border:1px solid rgba(91,155,213,.45);color:#a7d0f5;align-self:flex-start}',
      '.sw-pop-pill.past{background:rgba(104,184,142,.18);border-color:rgba(104,184,142,.45);color:#9be6be}',
      '.sw-pop-desc{color:var(--muted);line-height:1.45;font-size:12px;text-align:left}',
      '.sw-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
      '.sw-field{display:flex;flex-direction:column;gap:4px;text-align:left;font-size:11px;color:var(--muted)}',
      '.sw-inp{height:30px;background:rgba(0,0,0,.38);border:1px solid var(--brd);border-radius:8px;padding:0 8px;color:var(--text);font-size:12px;outline:none;color-scheme:dark}',
      '.sw-inp:focus{border-color:var(--work)}',
      '.sw-seg{display:flex;gap:5px}',
      '.sw-seg button{flex:1;height:30px;border-radius:8px;font-size:11.5px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted)}',
      '.sw-seg button.active{background:rgba(91,155,213,.24);border-color:var(--work);color:var(--text);font-weight:600}',
      '.sw-ev-list{display:flex;flex-direction:column;gap:4px;max-height:120px;overflow-y:auto}',
      '.sw-ev-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.06);font-size:11.5px}',
      '.sw-ev-del{padding:2px 6px;border-radius:6px;background:rgba(224,90,90,.2);color:#ffcccc;font-size:10.5px}',
      '.sw-pop-foot{display:flex;gap:8px;padding-top:6px;border-top:1px solid var(--brd)}',
      '.sw-btn-save{flex:1;height:32px;border-radius:10px;background:rgba(104,184,142,.26);border:1px solid rgba(104,184,142,.6);color:#eaf8f0;font-weight:600;font-size:12px}',
      '.sw-btn-hide{height:32px;padding:0 10px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted);font-size:11.5px}',
      '@media(max-width:820px){body.has-shift-walk .fw-shell{height:auto!important;padding-bottom:68px}.sw-info{min-width:auto}.sw-stat-sub{display:none}}'
    ].join('');
    document.head.appendChild(st);
  }
  function getShiftMetrics() {
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const startMin = timeToMin(state.start);
    let endMin = timeToMin(state.end);
    if (endMin <= startMin) endMin += 1440; // поддержка смен с переходом за полночь

    let curMin = nowMin;
    if (curMin < startMin - 180 && endMin > 1440) curMin += 1440;

    const totalSpan = Math.max(1, endMin - startMin);
    const rawRatio = (curMin - startMin) / totalSpan;
    const clampedRatio = Math.max(0, Math.min(1, rawRatio));
    const pct = Math.round(clampedRatio * 100);

    // Определение стадии усталости (0..4)
    let stage = 0;
    let moodText = '☕ Бодрый старт дня';
    if (rawRatio < 0) {
      stage = 0;
      moodText = `⏳ До старта смены: ${formatDurationMin(startMin - curMin)}`;
    } else if (rawRatio >= 1) {
      stage = 4;
      moodText = '🏠 Смена окончена! Пора домой';
    } else if (clampedRatio < 0.20) {
      stage = 0;
      moodText = '☕ Утренний заряд и кофе';
    } else if (clampedRatio < 0.50) {
      stage = 1;
      moodText = '💼 Пиджак снят — рабочий темп';
    } else if (clampedRatio < 0.75) {
      stage = 2;
      moodText = '👔 После обеда — легкая усталость';
    } else if (clampedRatio < 0.92) {
      stage = 3;
      moodText = '🌀 Вечерний марафон — силы на исходе';
    } else {
      stage = 4;
      moodText = '🐢 Финишная прямая — ползком к дому!';
    }

    // Проверка, не идет ли сейчас отдых в основном таймере
    const timerModeEl = document.querySelector('.fw-t-mode.rest');
    const isResting = Boolean(timerModeEl && timerModeEl.offsetParent !== null);
    if (isResting && rawRatio >= 0 && rawRatio < 1) {
      moodText = '🍵 Привал — идёт время отдыха';
    }

    // Сборка всех столбов-вех на шкале
    const milestones = [];
    const pushMilestone = (id, timeStr, title, icon, desc, isSystem = false, isHome = false) => {
      let m = timeToMin(timeStr);
      if (m < startMin && endMin > 1440) m += 1440;
      const pos = Math.max(0, Math.min(100, ((m - startMin) / totalSpan) * 100));
      const diffMin = Math.round(m - curMin);
      milestones.push({
        id, time: timeStr, title, icon, desc, pos, diffMin,
        passed: diffMin <= 0, isSystem, isHome
      });
    };

    pushMilestone('sys_start', state.start, 'Старт смены', '🚀', 'Начало рабочего дня. Удачи и плавного потока!', true, false);
    if (isValidTime(state.lunch)) {
      pushMilestone('sys_lunch', state.lunch, 'Обед', '🍲', state.lunchNote || DEFAULT_STATE.lunchNote, true, false);
    }
    state.events.forEach(ev => {
      pushMilestone(ev.id, ev.time, ev.title, '📌', ev.desc || 'Запланированное событие рабочего дня', false, false);
    });
    pushMilestone('sys_end', state.end, 'Финиш · Дом', '🏁', 'Окончание смены. Вы отлично поработали!', true, true);

    milestones.sort((a, b) => a.pos - b.pos);
    const nextMs = milestones.find(x => !x.passed && x.id !== 'sys_start') || null;
    if (nextMs) nextMs.isNext = true;

    let subStatus = '';
    if (rawRatio < 0) subStatus = `Старт в ${state.start} (через ${formatDurationMin(startMin - curMin)})`;
    else if (rawRatio >= 1) subStatus = `Смена завершена в ${state.end}`;
    else subStatus = `До финиша: ${formatDurationMin(endMin - curMin)}`;

    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');

    return {
      clock: `${hh}:${mm}`,
      pct,
      clampedRatio,
      rawRatio,
      stage,
      moodText,
      isResting,
      milestones,
      subStatus
    };
  }

  function renderDock() {
    if (!rootEl) return;
    const m = getShiftMetrics();
    const fillPct = (m.clampedRatio * 100).toFixed(2);
    const charLeft = Math.max(2, Math.min(98, m.clampedRatio * 100)).toFixed(2);

    const postsHtml = m.milestones.map(ms => {
      const cls = ['sw-post'];
      if (ms.passed) cls.push('is-passed');
      if (ms.isNext) cls.push('is-next');
      if (ms.isHome) cls.push('is-home');
      return `<div class="${cls.join(' ')}" style="left:${ms.pos.toFixed(2)}%" data-ms-id="${esc(ms.id)}" title="${esc(ms.time)} — ${esc(ms.title)}">
        <div class="sw-sign"><span>${ms.icon}</span><span>${esc(ms.time)}</span></div>
        <div class="sw-pole"></div>
      </div>`;
    }).join('');

    rootEl.innerHTML = `
      <div class="sw-info">
        <div class="sw-stat">
          <div class="sw-stat-main">
            <span>🕒 ${m.clock}</span>
            <span class="sw-pct ${m.pct >= 100 ? 'done' : ''}">${m.pct}%</span>
          </div>
          <div class="sw-stat-sub">${esc(m.subStatus)}</div>
        </div>
        <button type="button" class="sw-cfg-btn" data-act="open-cfg" title="Настроить смену, героя и встречи">⚙ Смена</button>
      </div>
      <div class="sw-track-wrap">
        <div class="sw-road">
          <div class="sw-road-fill" style="width:${fillPct}%"></div>
          ${postsHtml}
          <div class="sw-walker" style="left:${charLeft}%" data-act="walker-click">
            <div class="sw-mood-bubble">${esc(m.moodText)}</div>
            ${buildCharacterSvg(m.stage, state.gender, m.isResting)}
          </div>
        </div>
      </div>
    `;

    rootEl.querySelector('[data-act="open-cfg"]').onclick = e => {
      e.stopPropagation();
      togglePopover({ type: 'settings' });
    };
    rootEl.querySelector('[data-act="walker-click"]').onclick = e => {
      e.stopPropagation();
      togglePopover({ type: 'settings' });
    };
    rootEl.querySelectorAll('[data-ms-id]').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        togglePopover({ type: 'milestone', id: el.dataset.msId }, el);
      };
    });
  }
  // --- Всплывающие карточки (детали столба-вехи и настройки смены) ---
  function closePopover() {
    activePopover = null;
    const old = document.getElementById('sw-popover');
    if (old) old.remove();
  }

  function positionPopover(pop, anchorEl) {
    if (!anchorEl) {
      pop.style.left = '16px';
      pop.style.right = 'auto';
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    const popW = 330;
    const left = Math.max(14, Math.min(window.innerWidth - popW - 14, rect.left + rect.width / 2 - popW / 2));
    pop.style.left = `${left}px`;
  }

  function togglePopover(next, anchorEl = null) {
    if (activePopover && activePopover.type === next.type && activePopover.id === next.id) {
      closePopover();
      return;
    }
    closePopover();
    activePopover = next;

    const pop = document.createElement('div');
    pop.id = 'sw-popover';
    pop.className = 'sw-pop';
    pop.onclick = e => e.stopPropagation();

    if (next.type === 'milestone') {
      const m = getShiftMetrics();
      const ms = m.milestones.find(x => x.id === next.id);
      if (!ms) {
        activePopover = null;
        return;
      }
      const timeBadge = ms.diffMin > 0
        ? `⏳ Осталось: ${formatDurationMin(ms.diffMin)}`
        : ms.diffMin === 0
          ? '🔔 Прямо сейчас'
          : `✅ Прошло ${formatDurationMin(ms.diffMin)} назад`;

      pop.innerHTML = `
        <div class="sw-pop-hdr">
          <span>${ms.icon} ${esc(ms.title)} · ${esc(ms.time)}</span>
          <button type="button" class="sw-pop-close" data-act="close">✕</button>
        </div>
        <div class="sw-pop-pill ${ms.diffMin <= 0 ? 'past' : ''}">${timeBadge}</div>
        <div class="sw-pop-desc">${esc(ms.desc)}</div>
        <div class="sw-pop-foot">
          <button type="button" class="sw-btn-hide" data-act="edit-all">⚙ Изменить события</button>
          <button type="button" class="sw-btn-save" data-act="close">Понятно</button>
        </div>
      `;

      pop.querySelectorAll('[data-act="close"]').forEach(b => b.onclick = closePopover);
      pop.querySelector('[data-act="edit-all"]').onclick = () => togglePopover({ type: 'settings' });
    } else {
      const evListHtml = state.events.length
        ? state.events
            .slice()
            .sort((a, b) => timeToMin(a.time) - timeToMin(b.time))
            .map(ev => `<div class="sw-ev-item">
              <span><strong>${esc(ev.time)}</strong> · ${esc(ev.title)}</span>
              <button type="button" class="sw-ev-del" data-del-ev="${esc(ev.id)}">✕</button>
            </div>`).join('')
        : '<div style="font-size:11px;color:var(--muted);text-align:center;padding:4px 0">Пока нет дополнительных встреч</div>';

      pop.innerHTML = `
        <div class="sw-pop-hdr">
          <span>🚶 Настройка пути смены</span>
          <button type="button" class="sw-pop-close" data-act="close">✕</button>
        </div>
        <div class="sw-field">
          <span>Персонаж на дорожке</span>
          <div class="sw-seg">
            <button type="button" data-gender="male" class="${state.gender === 'male' ? 'active' : ''}">👨 Мужчина</button>
            <button type="button" data-gender="female" class="${state.gender === 'female' ? 'active' : ''}">👩 Женщина</button>
          </div>
        </div>
        <div class="sw-form-grid">
          <label class="sw-field">
            <span>Начало смены</span>
            <input type="time" class="sw-inp" id="sw-in-start" value="${esc(state.start)}">
          </label>
          <label class="sw-field">
            <span>Конец смены</span>
            <input type="time" class="sw-inp" id="sw-in-end" value="${esc(state.end)}">
          </label>
        </div>
        <div class="sw-form-grid">
          <label class="sw-field">
            <span>Время обеда</span>
            <input type="time" class="sw-inp" id="sw-in-lunch" value="${esc(state.lunch)}">
          </label>
          <label class="sw-field">
            <span>Заметка к обеду</span>
            <input type="text" class="sw-inp" id="sw-in-lnote" placeholder="Обеденный перерыв" value="${esc(state.lunchNote)}">
          </label>
        </div>
        <div class="sw-field">
          <span>Добавить столб-встречу на путь</span>
          <div style="display:flex;gap:5px">
            <input type="time" class="sw-inp" id="sw-ev-time" value="15:00" style="width:86px;flex-shrink:0">
            <input type="text" class="sw-inp" id="sw-ev-title" placeholder="Созвон / Дедлайн" style="flex:1;min-width:0">
            <button type="button" class="sw-cfg-btn" id="sw-ev-add" style="height:30px">+</button>
          </div>
          <input type="text" class="sw-inp" id="sw-ev-desc" placeholder="Подробности (покажутся при клике на столб)">
        </div>
        <div class="sw-ev-list">${evListHtml}</div>
        <div class="sw-pop-foot">
          <button type="button" class="sw-btn-hide" id="sw-hide-bar">Скрыть шкалу</button>
          <button type="button" class="sw-btn-save" id="sw-save-cfg">Сохранить</button>
        </div>
      `;

      pop.querySelector('[data-act="close"]').onclick = closePopover;
      pop.querySelectorAll('[data-gender]').forEach(btn => {
        btn.onclick = () => {
          state.gender = btn.dataset.gender === 'female' ? 'female' : 'male';
          saveState();
          renderDock();
          togglePopover({ type: 'settings' });
        };
      });

      pop.querySelector('#sw-ev-add').onclick = () => {
        const t = pop.querySelector('#sw-ev-time').value;
        const title = pop.querySelector('#sw-ev-title').value.trim();
        const desc = pop.querySelector('#sw-ev-desc').value.trim();
        if (!isValidTime(t) || !title) return;
        state.events.push({
          id: 'ev_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
          time: t,
          title,
          desc
        });
        saveState();
        renderDock();
        togglePopover({ type: 'settings' });
      };

      pop.querySelectorAll('[data-del-ev]').forEach(btn => {
        btn.onclick = () => {
          const delId = btn.dataset.delEv;
          state.events = state.events.filter(x => x.id !== delId);
          saveState();
          renderDock();
          togglePopover({ type: 'settings' });
        };
      });

      pop.querySelector('#sw-hide-bar').onclick = () => {
        setBarVisible(false);
        closePopover();
      };

      pop.querySelector('#sw-save-cfg').onclick = () => {
        const sVal = pop.querySelector('#sw-in-start').value;
        const eVal = pop.querySelector('#sw-in-end').value;
        const lVal = pop.querySelector('#sw-in-lunch').value;
        const lNote = pop.querySelector('#sw-in-lnote').value.trim();
        if (isValidTime(sVal)) state.start = sVal;
        if (isValidTime(eVal)) state.end = eVal;
        state.lunch = isValidTime(lVal) ? lVal : '';
        state.lunchNote = lNote || DEFAULT_STATE.lunchNote;
        saveState();
        renderDock();
        closePopover();
      };
    }

    document.body.appendChild(pop);
    positionPopover(pop, anchorEl);
  }

  function setBarVisible(vis) {
    state.visible = Boolean(vis);
    saveState();
    document.body.classList.toggle('has-shift-walk', state.visible);
    if (rootEl) rootEl.classList.toggle('is-hidden', !state.visible);
    const pill = document.getElementById('sw-restore-pill');
    if (pill) pill.classList.toggle('show', !state.visible);
    if (state.visible) renderDock();
  }

  function init() {
    injectStyles();

    rootEl = document.createElement('div');
    rootEl.id = 'fw-shift-walk';
    rootEl.className = 'sw-dock';
    document.body.appendChild(rootEl);

    const restorePill = document.createElement('button');
    restorePill.type = 'button';
    restorePill.id = 'sw-restore-pill';
    restorePill.className = 'sw-restore-pill';
    restorePill.textContent = '🚶 Показать путь смены';
    restorePill.onclick = () => setBarVisible(true);
    document.body.appendChild(restorePill);

    document.addEventListener('click', e => {
      if (activePopover && !e.target.closest('#sw-popover') && !e.target.closest('#fw-shift-walk')) {
        closePopover();
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && activePopover) closePopover();
    });

    setBarVisible(state.visible);
    tickTimer = setInterval(() => {
      if (state.visible && document.visibilityState === 'visible') {
        renderDock();
      }
    }, 10000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.FlowShiftWalk = {
    refresh: renderDock,
    setVisible: setBarVisible,
    getState: () => structuredClone(state)
  };
})();
