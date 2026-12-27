(() => {
  'use strict';

  const STORAGE_KEY = 'flow_shift_walk_v1';

  const DEFAULT_STATE = {
    visible: true,
    voiceEnabled: true,
    gender: 'male', // 'male' | 'female'
    start: '09:00',
    lunch: '13:00',
    lunchNote: 'Обеденный перерыв — время подкрепиться и отвлечься от экрана',
    end: '18:00',
    events: [] // { id, time: 'HH:MM', title, desc }
  };

  let state = loadState();
  let rootEl = null;
  let canvasEl = null;
  let ctx = null;
  let activePopover = null;
  let tickTimer = null;
  let rafId = null;
  let lastFrameTime = 0;

  // --- Мультяшная озвучка (Web Audio формантный синтезатор "симлиш") ---
  let voiceCtx = null;
  let lastSpokenKey = '';
  let activeSpeechText = '';
  let speechBubbleTimer = null;

  const GIBBERISH_BANK = {
    start: [
      'Ба-да-бу-ди! Погнали!',
      'Ти-ка-та-ка, кофе-брейк!',
      'Шу-би-ду-ба, старт!'
    ],
    lunch: [
      'Ням-ням-бу-ди! Обед!',
      'Ом-ном-ном, пора поесть!',
      'Ку-ка-ба-ра, пауза!'
    ],
    event: [
      'Эй-о! Бип-боп, встреча!',
      'Та-ра-рам! Пора на созвон!',
      'Дзынь-дзынь, важный этап!'
    ],
    end: [
      'Уи-и-и-ха! Домой!',
      'Йе-ху-у! Ба-на-на-а!',
      'Фу-у-ух! Свобода-а!'
    ],
    poke: [
      'Эй! Хе-хе, не щекочи!',
      'О-ля-ля! Я в потоке!',
      'Бу-ди-бу! Работаем!'
    ]
  };

  function ensureVoiceCtx() {
    if (!voiceCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) voiceCtx = new AC();
    }
    if (voiceCtx && voiceCtx.state === 'suspended') {
      voiceCtx.resume().catch(() => {});
    }
    return voiceCtx;
  }

  function showSpeechBubble(text, durationMs = 3400) {
    activeSpeechText = text;
    clearTimeout(speechBubbleTimer);
    const bubbleEl = rootEl?.querySelector('.sw-speech-bubble');
    if (bubbleEl) {
      bubbleEl.textContent = text;
      bubbleEl.classList.add('show');
    }
    speechBubbleTimer = setTimeout(() => {
      activeSpeechText = '';
      const el = rootEl?.querySelector('.sw-speech-bubble');
      if (el) el.classList.remove('show');
    }, durationMs);
  }

  function speakCartoon(kind = 'event', force = false) {
    if (!state.voiceEnabled && !force) return;
    const phrases = GIBBERISH_BANK[kind] || GIBBERISH_BANK.event;
    const phrase = phrases[Math.floor(Math.random() * phrases.length)];
    showSpeechBubble('🗣️ ' + phrase, kind === 'end' ? 4200 : 3200);

    // Поворачиваем голову персонажа на пользователя во время крика
    phys.lookHold = Math.max(phys.lookHold, 2.2);
    phys.mouthTalkTimer = kind === 'end' ? 1.45 : 0.95;

    // Мягко приглушаем фоновую музыку/радио на время выкрика
    window.FlowWorkspace?.emit('media:duck', { hold: 1900 });
    window.FlowMedia?.duck?.(1900);

    const ac = ensureVoiceCtx();
    if (!ac) return;

    const isFemale = state.gender === 'female';
    const baseFreq = isFemale ? 275 : 168;
    const syllableCount = kind === 'end' ? 7 : kind === 'poke' ? 4 : 6;
    const now = ac.currentTime + 0.03;

    // Формантный фильтр для узнаваемого мультяшного тембра
    const formant1 = ac.createBiquadFilter();
    formant1.type = 'bandpass';
    formant1.frequency.setValueAtTime(isFemale ? 980 : 720, now);
    formant1.Q.setValueAtTime(2.6, now);

    const formant2 = ac.createBiquadFilter();
    formant2.type = 'peaking';
    formant2.frequency.setValueAtTime(isFemale ? 2350 : 1850, now);
    formant2.gain.setValueAtTime(8, now);

    const masterGain = ac.createGain();
    masterGain.gain.setValueAtTime(0.26, now);

    formant1.connect(formant2);
    formant2.connect(masterGain);
    masterGain.connect(ac.destination);

    let cursor = now;
    for (let i = 0; i < syllableCount; i++) {
      const isLast = i === syllableCount - 1;
      const dur = isLast && kind === 'end' ? 0.34 : (0.09 + Math.random() * 0.055);
      const pitchMult = isLast
        ? (kind === 'end' ? 1.48 : 1.28)
        : (0.88 + Math.random() * 0.42);
      const fStart = baseFreq * pitchMult;
      const fEnd = isLast && kind === 'end' ? fStart * 1.25 : fStart * (0.92 + Math.random() * 0.24);

      const osc = ac.createOscillator();
      const subOsc = ac.createOscillator();
      const env = ac.createGain();

      osc.type = 'sawtooth';
      subOsc.type = 'triangle';

      osc.frequency.setValueAtTime(fStart, cursor);
      osc.frequency.exponentialRampToValueAtTime(Math.max(70, fEnd), cursor + dur);

      subOsc.frequency.setValueAtTime(fStart * 0.5, cursor);
      subOsc.frequency.exponentialRampToValueAtTime(Math.max(40, fEnd * 0.5), cursor + dur);

      // Меняем гласную форманту на каждом слоге (а-у-и-о-э)
      const vowels = isFemale ? [850, 1250, 2100, 950, 1650] : [620, 950, 1750, 740, 1320];
      formant1.frequency.setValueAtTime(vowels[i % vowels.length], cursor);

      env.gain.setValueAtTime(0.0001, cursor);
      env.gain.linearRampToValueAtTime(0.85, cursor + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, cursor + dur);

      osc.connect(env);
      subOsc.connect(env);
      env.connect(formant1);

      osc.start(cursor);
      subOsc.start(cursor);
      osc.stop(cursor + dur + 0.02);
      subOsc.stop(cursor + dur + 0.02);

      cursor += dur + (isLast ? 0 : 0.028);
    }
  }

  function checkMilestoneVoiceTriggers(metrics) {
    if (!state.visible || !metrics) return;
    const now = new Date();
    const todayTag = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

    for (const ms of metrics.milestones) {
      // Если веха наступила прямо сейчас (в пределах текущей минуты: diffMin === 0)
      if (ms.diffMin === 0) {
        const triggerKey = `${todayTag}_${ms.id}_${ms.time}`;
        if (lastSpokenKey !== triggerKey) {
          lastSpokenKey = triggerKey;
          const kind = ms.id === 'sys_end'
            ? 'end'
            : ms.id === 'sys_lunch'
              ? 'lunch'
              : ms.id === 'sys_start'
                ? 'start'
                : 'event';
          speakCartoon(kind, false);
        }
        break;
      }
    }
  }

  const phys = {
    walkPhase: 0,
    hairAngle: 0,
    hairVel: 0,
    tieAngle: 0,
    tieVel: 0,
    breath: 0,
    lookAtUser: 0,
    lookTimer: 2.5,
    lookHold: 0,
    mouthTalkTimer: 0,
    wink: 0,
    steam: []
  };
  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_STATE);
      return {
        visible: raw.visible !== false,
        voiceEnabled: raw.voiceEnabled !== false,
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
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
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

  function lerp(a, b, t) {
    return a + (b - a) * Math.max(0, Math.min(1, t));
  }

  function smoothstep(e0, e1, x) {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  function injectStyles() {
    if (document.getElementById('fw-shiftwalk-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-shiftwalk-styles';
    st.textContent = [
      'body.has-shift-walk .fw-shell{height:calc(100% - 68px)!important}',
      '.sw-dock{position:fixed;left:14px;right:14px;bottom:10px;height:58px;z-index:1200;max-width:1920px;margin:0 auto;background:var(--card);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid var(--brd);border-radius:16px;box-shadow:0 8px 24px rgba(0,0,0,.36);display:flex;align-items:center;gap:14px;padding:0 14px;user-select:none}',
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
      '.sw-track-wrap{flex:1;min-width:0;height:100%;position:relative;display:flex;align-items:flex-end;padding:0 22px 8px}',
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
      '.sw-walker{position:absolute;bottom:1px;transform:translateX(-50%);z-index:5;pointer-events:auto;cursor:pointer;transition:left .8s linear;display:flex;flex-direction:column;align-items:center}',
      '.sw-walker canvas{display:block;pointer-events:none}',
      '.sw-mood-bubble{position:absolute;bottom:56px;white-space:nowrap;font-size:10px;padding:3px 8px;border-radius:8px;background:rgba(15,20,30,.94);border:1px solid rgba(255,255,255,.16);color:var(--text);opacity:0;transform:translateY(4px);pointer-events:none;transition:opacity .2s,transform .2s;box-shadow:0 6px 18px rgba(0,0,0,.45)}',
      '.sw-walker:hover .sw-mood-bubble{opacity:1;transform:translateY(0)}',
      '.sw-speech-bubble{position:absolute;bottom:58px;white-space:nowrap;font-size:11px;font-weight:600;padding:4px 10px;border-radius:11px;background:linear-gradient(135deg,rgba(91,155,213,.96),rgba(104,184,142,.96));color:#0d1015;opacity:0;transform:translateY(6px) scale(.92);pointer-events:none;transition:opacity .22s,transform .22s;box-shadow:0 8px 22px rgba(0,0,0,.5);z-index:8}',
      '.sw-speech-bubble.show{opacity:1;transform:translateY(0) scale(1)}',
      '.sw-pop{position:fixed;bottom:76px;z-index:9600;width:330px;max-width:calc(100vw - 28px);background:rgba(19,24,35,.98);backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,.18);border-radius:18px;padding:14px 16px;box-shadow:0 18px 46px rgba(0,0,0,.72);display:flex;flex-direction:column;gap:10px;color:var(--text);font-size:12px}',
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
      '@media(max-width:820px){body.has-shift-walk .fw-shell{height:auto!important;padding-bottom:70px}.sw-info{min-width:auto}.sw-stat-sub{display:none}}'
    ].join('');
    document.head.appendChild(st);
  }

  function drawContinuousLimb(c, x1, y1, xm, ym, x2, y2, r1, rm, r2, colMain, colLight) {
    const a1 = Math.atan2(ym - y1, xm - x1);
    const a2 = Math.atan2(y2 - ym, x2 - xm);
    const amid = (a1 + a2) * 0.5;
    const n1x = -Math.sin(a1), n1y = Math.cos(a1);
    const nmx = -Math.sin(amid), nmy = Math.cos(amid);
    const n2x = -Math.sin(a2), n2y = Math.cos(a2);

    c.fillStyle = colMain;
    c.beginPath();
    c.moveTo(x1 + n1x * r1, y1 + n1y * r1);
    c.quadraticCurveTo(xm + nmx * rm, ym + nmy * rm, x2 + n2x * r2, y2 + n2y * r2);
    c.arc(x2, y2, r2, a2 + Math.PI * 0.5, a2 - Math.PI * 0.5, true);
    c.quadraticCurveTo(xm - nmx * rm, ym - nmy * rm, x1 - n1x * r1, y1 - n1y * r1);
    c.arc(x1, y1, r1, a1 - Math.PI * 0.5, a1 + Math.PI * 0.5, true);
    c.closePath();
    c.fill();

    if (colLight) {
      c.strokeStyle = colLight;
      c.lineWidth = 1.0;
      c.beginPath();
      c.moveTo(x1 + n1x * (r1 * 0.52), y1 + n1y * (r1 * 0.52));
      c.quadraticCurveTo(xm + nmx * (rm * 0.52), ym + nmy * (rm * 0.52), x2 + n2x * (r2 * 0.52), y2 + n2y * (r2 * 0.52));
      c.stroke();
    }
  }

  function drawShoe(c, x, y, ang, isF) {
    c.save();
    c.translate(x, y);
    c.rotate(ang);
    if (isF) {
      c.fillStyle = '#be185d';
      c.beginPath();
      c.moveTo(-3, -2); c.quadraticCurveTo(2, -2.5, 6, -1.2);
      c.quadraticCurveTo(7.8, 0.6, 5.5, 2.2); c.lineTo(-1, 2.2);
      c.lineTo(-1.5, 0.5); c.lineTo(-3, 2.5); c.closePath(); c.fill();
    } else {
      c.fillStyle = '#0f172a';
      c.beginPath(); c.roundRect(-3, -2.2, 9.8, 4.4, [2, 4.2, 2, 2]); c.fill();
      c.fillStyle = '#475569'; c.fillRect(-2.6, 1.3, 8.8, 1.0);
    }
    c.restore();
  }
  function drawFemaleBackHair(c, hx, hy, tilt, ratio, look, groundY, crawl) {
    const hairMain = '#a8472a', hairDark = '#7c2f19';
    const stage1 = smoothstep(0.18, 0.45, ratio);
    const stage2 = smoothstep(0.45, 0.72, ratio);
    const stage3 = smoothstep(0.72, 0.92, ratio);
    const wave = Math.sin(phys.walkPhase * 1.4) * (1.0 + stage2 * 1.3);
    const maxDrop = Math.max(8.5, groundY - hy - 1.5);
    const hairBottom = Math.min(21.5, maxDrop);

    c.save();
    c.translate(hx, hy);
    c.rotate(tilt * (1 - look * 0.45));
    if (!crawl) c.rotate(phys.hairAngle * (1 - look * 0.5));

    const gHair = c.createLinearGradient(0, -5, 0, hairBottom);
    gHair.addColorStop(0, hairMain);
    gHair.addColorStop(1, hairDark);
    c.fillStyle = gHair;

    const spread = look * 4.2 + stage2 * 1.8;
    const backTailX = crawl ? -12.5 : (-5.5 - spread * 0.5);

    c.beginPath();
    c.moveTo(-5.5 - spread * 0.4, -3);
    c.bezierCurveTo(-10.5 - spread, 4, -10.5 - spread, hairBottom * 0.65, backTailX, hairBottom);
    c.quadraticCurveTo(crawl ? -6 : -1.5, hairBottom + 0.8, 2.5 + spread * 0.4, hairBottom * 0.92);
    c.bezierCurveTo(6.5 + spread, hairBottom * 0.65, 6.5 + spread, 4, 3.5 + spread * 0.3, -3);
    c.closePath();
    c.fill();

    c.strokeStyle = hairMain;
    c.lineCap = 'round';
    if (stage1 > 0.1) {
      c.lineWidth = 1.3;
      c.beginPath();
      c.moveTo(-7 - spread * 0.4, 5);
      c.quadraticCurveTo(-11 - spread - stage1 * 2, Math.min(hairBottom, 11 + wave), -9 - spread, Math.min(hairBottom, 16));
      c.stroke();
    }
    if (stage2 > 0.1) {
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(-6 - spread * 0.4, 2);
      c.quadraticCurveTo(-12 - spread - stage2 * 2.5, 4 - wave, -13 - spread, Math.min(hairBottom, 8.5));
      c.stroke();
    }
    if (stage3 > 0.1 && !crawl) {
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(-5, -1);
      c.quadraticCurveTo(-12 - stage3 * 2.5, -2 + wave, -13.5 - stage3 * 2, 2.5);
      c.moveTo(4 + spread * 0.5, 8);
      c.quadraticCurveTo(8.5 + spread + stage3 * 2, Math.min(hairBottom, 12 - wave), 7.5 + spread, Math.min(hairBottom, 16));
      c.stroke();
    }
    c.restore();
  }

  function drawHead(c, hx, hy, tilt, ratio, isF, rest, crawl) {
    const skin = '#f5cbb4', skinShadow = '#dfa78c';
    const hairMain = isF ? '#b85335' : '#4a3728';
    const hairLight = isF ? '#e07a5f' : '#6e533e';

    const mess1 = smoothstep(0.20, 0.48, ratio);
    const mess2 = smoothstep(0.48, 0.74, ratio);
    const mess3 = smoothstep(0.74, 0.94, ratio);
    const fatigue = smoothstep(0.15, 0.90, ratio);
    const look = crawl ? 0.12 : phys.lookAtUser;

    c.save();
    c.translate(hx, hy);
    c.rotate(tilt * (1 - look * 0.45));

    c.fillStyle = skinShadow;
    c.beginPath(); c.roundRect(-2.3, 5.0, 4.6, 4.4, 2); c.fill();

    const gSkin = c.createRadialGradient(1.5 * (1 - look), -2, 1, 0, 0, 8.8);
    gSkin.addColorStop(0, '#ffe4d2');
    gSkin.addColorStop(0.72, skin);
    gSkin.addColorStop(1, skinShadow);
    c.fillStyle = gSkin;
    c.beginPath();
    c.ellipse(0.4 * (1 - look), 0, lerp(6.7, 7.4, look), 7.7, -0.05 * (1 - look), 0, Math.PI * 2);
    c.fill();

    c.fillStyle = skinShadow;
    if (!isF || look > 0.5) {
      c.beginPath(); c.ellipse(lerp(-2.6, -7.2, look), 0.5, 1.4, 2.2, 0, 0, Math.PI * 2); c.fill();
    }
    if (look > 0.45) {
      c.beginPath(); c.ellipse(7.2, 0.5, 1.4 * look, 2.2 * look, 0, 0, Math.PI * 2); c.fill();
    }

    if (look < 0.55) {
      c.fillStyle = skin;
      c.beginPath(); c.moveTo(6.0, -2.0); c.quadraticCurveTo(9.2, 0.5, 6.2, 2.1); c.closePath(); c.fill();
    } else {
      c.strokeStyle = skinShadow; c.lineWidth = 1.2;
      c.beginPath(); c.arc(0.0, 1.1, 1.1, 0.15, Math.PI - 0.15); c.stroke();
    }

    const headR = 5.6;
    const yaw = (1 - look) * (Math.PI * 0.46);

    const drawProjectedEye = (eyeAngle, isFarEye) => {
      const vis = Math.cos(eyeAngle);
      if (vis <= 0.18) return;
      const ex = Math.sin(eyeAngle) * headR;
      const ey = -0.7;
      const scaleX = Math.min(1, (vis - 0.15) / 0.55);

      c.save();
      c.translate(ex, ey);
      if (rest && phys.mouthTalkTimer <= 0) {
        c.strokeStyle = '#1e293b'; c.lineWidth = 1.3;
        c.beginPath(); c.arc(0, 0, 1.45 * scaleX, 0.15, Math.PI - 0.15); c.stroke();
        c.restore(); return;
      }
      if (fatigue > 0.45) {
        c.strokeStyle = `rgba(99, 102, 241, ${(fatigue - 0.45) * 0.75})`; c.lineWidth = 1.0;
        c.beginPath(); c.arc(0, 1.15, 1.45 * scaleX, 0.2, Math.PI - 0.2); c.stroke();
      }
      if (phys.wink > 0 && !isFarEye && phys.mouthTalkTimer <= 0) {
        c.strokeStyle = '#1e293b'; c.lineWidth = 1.4;
        c.beginPath(); c.arc(0, 0, 1.4 * scaleX, 0.1, Math.PI - 0.1); c.stroke();
        c.restore(); return;
      }
      if ((crawl || fatigue > 0.84) && phys.mouthTalkTimer <= 0) {
        c.strokeStyle = '#1e293b'; c.lineWidth = 1.35;
        c.beginPath(); c.moveTo(-1.3 * scaleX, -0.4); c.lineTo(1.3 * scaleX, 0.4); c.stroke();
      } else {
        const eyeH = phys.mouthTalkTimer > 0 ? 1.75 : lerp(1.65, 0.8, fatigue);
        const eyeW = 1.3 * scaleX;
        c.fillStyle = '#1e293b';
        c.beginPath(); c.ellipse(0, 0, eyeW, eyeH, 0, 0, Math.PI * 2); c.fill();
        if (scaleX > 0.45) {
          c.fillStyle = '#ffffff';
          c.beginPath(); c.arc(0.35 * scaleX, -0.4, 0.45 * scaleX, 0, Math.PI * 2); c.fill();
        }
        if (isF && scaleX > 0.4) {
          c.strokeStyle = '#1e293b'; c.lineWidth = 1.0;
          const dir = isFarEye ? -1 : 1;
          c.beginPath(); c.moveTo(dir * 0.9 * scaleX, -0.7); c.lineTo(dir * 1.8 * scaleX, -1.4); c.stroke();
        }
      }
      c.strokeStyle = hairMain; c.lineWidth = 1.3; c.lineCap = 'round';
      const browSlope = (isFarEye ? -1 : 1) * fatigue * 0.55;
      const browLift = phys.mouthTalkTimer > 0 ? -0.6 : 0;
      c.beginPath();
      c.moveTo(-1.4 * scaleX, lerp(-2.0, -1.3, fatigue) + browLift - browSlope * 0.5);
      c.lineTo(1.4 * scaleX, lerp(-2.0, -1.3, fatigue) + browLift + browSlope * 0.5);
      c.stroke();
      c.restore();
    };

    drawProjectedEye(yaw + 0.46, false);
    drawProjectedEye(yaw - 0.46, true);

    if (rest || (look > 0.5 && fatigue < 0.3)) {
      c.fillStyle = 'rgba(244, 63, 94, 0.30)';
      c.beginPath(); c.ellipse(Math.sin(yaw + 0.46) * headR + 0.4, 1.4, 1.4, 0.8, 0, 0, Math.PI * 2); c.fill();
      if (look > 0.55) {
        c.beginPath(); c.ellipse(Math.sin(yaw - 0.46) * headR - 0.4, 1.4, 1.4, 0.8, 0, 0, Math.PI * 2); c.fill();
      }
    }

    const mouthX = Math.sin(yaw) * (headR * 0.82);
    c.strokeStyle = '#7c2d12'; c.lineWidth = 1.25;
    if (phys.mouthTalkTimer > 0) {
      // Открытый анимированный рот во время мультяшного выкрика
      const openR = 1.1 + Math.abs(Math.sin(phys.breath * 9)) * 1.1;
      c.fillStyle = '#7c2d12';
      c.beginPath();
      c.ellipse(mouthX, 3.7, 1.45, openR, 0, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#fb7185';
      c.beginPath();
      c.ellipse(mouthX, 4.1, 0.9, openR * 0.5, 0, 0, Math.PI * 2);
      c.fill();
    } else if (rest) {
      c.beginPath(); c.arc(mouthX, 3.1, 1.6, 0.15, Math.PI - 0.15); c.stroke();
    } else if (crawl) {
      c.beginPath(); c.arc(mouthX, 4.1, 1.4, Math.PI, 0); c.stroke();
      c.fillStyle = '#fb7185'; c.beginPath(); c.ellipse(mouthX + 0.3, 4.6, 1.0, 1.5, 0.2, 0, Math.PI * 2); c.fill();
    } else {
      const smile = lerp(1.4, -1.1, fatigue);
      c.beginPath(); c.moveTo(mouthX - 1.4, 3.8); c.quadraticCurveTo(mouthX, 3.8 + smile, mouthX + 1.5, 3.7); c.stroke();
    }

    c.fillStyle = hairMain;
    if (isF) {
      c.beginPath();
      c.moveTo(-7.2, 6.5);
      c.bezierCurveTo(-8.2, -3.5, -5.5, -9.2, 0.5, -9.0);
      c.bezierCurveTo(6.0, -8.8, 7.6, -4.5, 6.8, -1.8);
      c.quadraticCurveTo(3.5, -5.2, -1.2, -4.2);
      c.quadraticCurveTo(-3.6, -1.5, -3.2, 6.5);
      c.closePath();
      c.fill();

      if (look > 0.45) {
        c.save();
        c.globalAlpha = smoothstep(0.45, 0.75, look);
        c.beginPath();
        c.moveTo(4.2, -4.5); c.quadraticCurveTo(7.8, -2.0, 7.2, 6.5);
        c.lineTo(4.5, 6.5); c.quadraticCurveTo(4.8, 0.0, 3.2, -3.5);
        c.closePath(); c.fill();
        c.restore();
      }
      c.strokeStyle = hairLight; c.lineWidth = 1.2; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-4.8, -4.2); c.quadraticCurveTo(-1.0, -7.8, 4.2, -5.5); c.stroke();
    } else {
      c.beginPath();
      c.moveTo(-6.4, 2.0);
      c.bezierCurveTo(-7.6, -6.5, -3.0, -10.6, 3.5, -9.8);
      c.bezierCurveTo(8.2, -9.0, 8.2, -4.5, 6.4, -2.8);
      c.quadraticCurveTo(3.0, -5.4, -1.5, -4.4);
      c.quadraticCurveTo(-4.5, -3.2, -6.4, 2.0);
      c.closePath();
      c.fill();

      c.strokeStyle = hairLight; c.lineWidth = 1.2; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-3.0, -6.8); c.quadraticCurveTo(1.5, -8.8, 5.5, -6.8); c.stroke();
    }

    const wave = Math.sin(phys.walkPhase * 1.6) * 1.1;
    c.strokeStyle = hairMain; c.fillStyle = hairMain; c.lineCap = 'round';

    if (mess1 > 0.05) {
      c.lineWidth = 1.25;
      c.beginPath();
      c.moveTo(-2.5, -7.8); c.quadraticCurveTo(-3.5, -9.8 - mess1 * 2.2 + wave * 0.4, -5.0 - mess1 * 1.5, -9.5 - mess1 * 1.5);
      c.moveTo(3.2, -7.2); c.quadraticCurveTo(5.0, -9.0 - mess1 * 1.8 - wave * 0.4, 6.2 + mess1 * 1.2, -8.0 - mess1);
      c.stroke();
    }
    if (mess2 > 0.05) {
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(0.0, -8.2); c.quadraticCurveTo(1.0 + wave * 0.6, -11.5 - mess2 * 3.0, 2.8 + mess2 * 2, -11.0 - mess2 * 2.5);
      c.moveTo(-5.5, -5.0); c.quadraticCurveTo(-8.5 - mess2 * 2.5, -6.5 + wave * 0.6, -9.5 - mess2 * 2, -4.0);
      c.moveTo(1.5, -5.2); c.quadraticCurveTo(2.2, -3.8 - mess2 * 0.5, 0.8, -3.0);
      c.stroke();
    }
    if (mess3 > 0.05) {
      c.beginPath();
      c.moveTo(-4.0, -7.2);
      c.quadraticCurveTo(-6.5 - mess3 * 3.5, -13.0 - mess3 * 3.5 + wave, -1.8, -8.0);
      c.quadraticCurveTo(-0.5 + wave, -15.0 - mess3 * 4.0, 2.5, -7.8);
      c.quadraticCurveTo(6.5 + mess3 * 3.5, -13.5 - mess3 * 3.0 - wave, 5.2, -6.5);
      c.closePath(); c.fill();

      c.lineWidth = 1.45;
      c.beginPath();
      c.moveTo(-1.0, -8.5); c.bezierCurveTo(-2.5, -14.0 - mess3 * 3, 1.5, -15.5 - mess3 * 4, -1.5 + wave, -17.0 - mess3 * 3);
      c.moveTo(3.5, -7.5); c.quadraticCurveTo(8.5 + mess3 * 3, -11.0 - wave, 10.5 + mess3 * 2.5, -8.0);
      c.moveTo(-6.0, -3.5); c.quadraticCurveTo(-10.5 - mess3 * 3, -3.0 + wave, -11.5 - mess3 * 2, 0.5);
      c.stroke();
    }

    if (fatigue > 0.72 && !rest) {
      c.fillStyle = '#38bdf8';
      c.beginPath();
      c.moveTo(-5.5, -2.5); c.quadraticCurveTo(-4.2, 0, -5.5, 0.8); c.quadraticCurveTo(-6.8, 0, -5.5, -2.5);
      c.fill();
    }
    c.restore();
  }

  function drawOutfitTorso(c, hipX, hipY, midX, midY, shX, shY, slouch, fatigue, isF, hasJacket, rest) {
    const ang = Math.atan2(shY - hipY, shX - hipX) + Math.PI / 2;
    const len = Math.hypot(shX - hipX, shY - hipY);

    c.save();
    c.translate(hipX, hipY);
    c.rotate(ang);

    if (isF) {
      const gBlouse = c.createLinearGradient(-6, -len, 6, 0);
      gBlouse.addColorStop(0, '#fdf4ff');
      gBlouse.addColorStop(1, '#e9d5ff');
      c.fillStyle = gBlouse;
      c.beginPath();
      c.moveTo(-4.4, 0.5);
      c.bezierCurveTo(-3.4, -len * 0.45, -6.2, -len * 0.75, -5.2, -len + 0.8);
      c.quadraticCurveTo(0, -len - 1.5, 5.2, -len + 0.8);
      c.bezierCurveTo(6.2, -len * 0.75, 3.4, -len * 0.45, 4.4, 0.5);
      c.closePath();
      c.fill();

      c.fillStyle = '#f43f5e';
      c.beginPath(); c.arc(2.2, -len + 2.5, 1.3, 0, Math.PI * 2); c.fill();

      if (hasJacket) {
        const gJack = c.createLinearGradient(-7, -len, 7, 2);
        gJack.addColorStop(0, '#8b5cf6');
        gJack.addColorStop(1, '#5b21b6');
        c.fillStyle = gJack;
        c.beginPath();
        c.moveTo(-5.4, 2.5);
        c.bezierCurveTo(-4.0, -len * 0.45, -6.8, -len * 0.78, -5.6, -len + 0.5);
        c.quadraticCurveTo(-1.5, -len - 1.5, 2.2, -len + 0.2);
        c.quadraticCurveTo(4.6, -len * 0.55, 2.0, 2.5);
        c.closePath();
        c.fill();

        c.fillStyle = '#a78bfa';
        c.beginPath();
        c.moveTo(2.2, -len + 0.2);
        c.quadraticCurveTo(4.8, -len * 0.65, 2.0, -len * 0.45);
        c.closePath();
        c.fill();
      } else {
        c.fillStyle = '#1e1b4b';
        c.beginPath(); c.roundRect(-4.6, -1.4, 9.2, 2.0, 1); c.fill();
        c.fillStyle = '#fbbf24';
        c.beginPath(); c.roundRect(1.8, -1.6, 2.2, 2.4, 0.8); c.fill();

        if (!rest) {
          c.fillStyle = '#312e81';
          c.beginPath();
          c.moveTo(-4.8, 0.4);
          c.quadraticCurveTo(0, 0.8, 4.8, 0.4);
          c.quadraticCurveTo(5.2, 5.0, 4.2, 9.5);
          c.quadraticCurveTo(0, 10.2, -4.2, 9.5);
          c.quadraticCurveTo(-5.2, 5.0, -4.8, 0.4);
          c.closePath();
          c.fill();
        }
      }
    } else {
      const gShirt = c.createLinearGradient(-6, -len, 6, 0);
      gShirt.addColorStop(0, '#ffffff');
      gShirt.addColorStop(1, '#cbd5e1');
      c.fillStyle = gShirt;
      c.beginPath();
      c.moveTo(-4.8, 0.5);
      c.bezierCurveTo(-5.2, -len * 0.4, -6.6, -len * 0.8, -5.4, -len + 1.0);
      c.quadraticCurveTo(0, -len - 1.6, 5.4, -len + 1.0);
      c.bezierCurveTo(6.6, -len * 0.8, 5.2, -len * 0.4, 4.8, 0.5);
      c.closePath();
      c.fill();

      c.fillStyle = '#ffffff';
      c.beginPath();
      c.moveTo(1.4, -len + 0.2); c.quadraticCurveTo(3.8, -len + 0.4, 5.5, -len + 1.2); c.lineTo(3.0, -len + 3.6);
      c.closePath();
      c.fill();

      c.save();
      c.translate(3.3, -len + 1.6);
      c.rotate(phys.tieAngle + fatigue * 0.35);
      c.fillStyle = '#e11d48';
      c.beginPath();
      c.moveTo(-1.2, 0); c.lineTo(1.2, 0); c.lineTo(1.9, 9.2); c.lineTo(0, 11.4); c.lineTo(-1.9, 9.2);
      c.closePath();
      c.fill();
      c.restore();

      c.fillStyle = '#0f172a';
      c.beginPath(); c.roundRect(-5.0, -1.4, 10.0, 2.2, 1.1); c.fill();
      c.fillStyle = '#94a3b8';
      c.beginPath(); c.roundRect(2.0, -1.6, 2.4, 2.6, 0.8); c.fill();

      if (fatigue > 0.55 && !hasJacket) {
        c.fillStyle = '#e2e8f0';
        c.beginPath();
        c.moveTo(0.8, 0.8); c.quadraticCurveTo(3.4, 4.2, 5.2, 1.1);
        c.closePath();
        c.fill();
      }

      if (hasJacket) {
        const gSuit = c.createLinearGradient(-7, -len, 7, 3);
        gSuit.addColorStop(0, '#3b66a3');
        gSuit.addColorStop(1, '#1e3a63');
        c.fillStyle = gSuit;
        c.beginPath();
        c.moveTo(-5.8, 3.2);
        c.bezierCurveTo(-6.2, -len * 0.4, -7.2, -len * 0.8, -5.8, -len + 0.6);
        c.quadraticCurveTo(-1.8, -len - 1.6, 2.0, -len + 0.2);
        c.quadraticCurveTo(4.4, -len * 0.5, 2.2, 3.2);
        c.quadraticCurveTo(-1.8, 4.2, -5.8, 3.2);
        c.closePath();
        c.fill();

        c.fillStyle = '#4f83cc';
        c.beginPath();
        c.moveTo(2.0, -len + 0.2);
        c.quadraticCurveTo(4.8, -len * 0.6, 1.9, -len * 0.42);
        c.closePath();
        c.fill();

        c.fillStyle = '#0f172a';
        c.beginPath(); c.arc(2.4, -len * 0.32, 0.9, 0, Math.PI * 2); c.fill();
      }
    }

    c.restore();
  }
  function drawClothedArm(c, shX, shY, elbX, elbY, handX, handY, isF, hasJacket, isFront) {
    const colSkin = '#f5cbb4', colSkinHi = '#ffe4d4';
    const colSuit = isF ? '#7c3aed' : '#2b548e';
    const colSuitHi = isF ? '#a78bfa' : '#4f83cc';
    const colShirt = isF ? '#fae8ff' : '#f1f5f9';

    if (hasJacket) {
      drawContinuousLimb(c, shX, shY, elbX, elbY, handX, handY, 3.3, 2.8, 2.4, colSuit, isFront ? colSuitHi : null);
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(handX, handY, 2.2, 0, Math.PI * 2); c.fill();
      c.fillStyle = colSkin;
      c.beginPath(); c.arc(handX + 1.0, handY + 0.6, 2.1, 0, Math.PI * 2); c.fill();
    } else {
      drawContinuousLimb(c, elbX, elbY, (elbX + handX) * 0.5, (elbY + handY) * 0.5, handX, handY, 2.4, 2.1, 1.8, colSkin, isFront ? colSkinHi : null);
      drawContinuousLimb(c, shX, shY, (shX + elbX) * 0.5, (shY + elbY) * 0.5, elbX, elbY, 3.2, 3.0, 2.8, colShirt, '#ffffff');
      c.fillStyle = isF ? '#e9d5ff' : '#cbd5e1';
      c.beginPath(); c.arc(elbX, elbY, 2.9, 0, Math.PI * 2); c.fill();
      c.fillStyle = colSkin;
      c.beginPath(); c.arc(handX + 0.8, handY + 0.6, 2.0, 0, Math.PI * 2); c.fill();
    }
  }

  function drawCharacter(c, groundY, centerX, ratio, isRest) {
    const isF = state.gender === 'female';
    const fatigue = smoothstep(0.15, 0.90, ratio);
    const crawlBlend = smoothstep(0.89, 0.94, ratio);
    const hasJacket = ratio < 0.22 && !isRest;
    const hasCoffee = ratio < 0.20 && !isRest;

    const colLeg = isF ? '#2e2559' : '#1e293b';
    const colLegHi = isF ? '#4c3f8c' : '#475569';
    const rThigh = isF ? 3.8 : 4.5;
    const rKnee = isF ? 2.9 : 3.7;
    const rAnkle = isF ? 2.1 : 2.9;
    const colBag = isF ? '#e11d48' : '#b45309';

    c.fillStyle = 'rgba(0,0,0,0.42)';
    c.beginPath();
    c.ellipse(centerX, groundY, lerp(12, 23, crawlBlend), 2.6, 0, 0, Math.PI * 2);
    c.fill();

    if (isRest) {
      const hipX = centerX - 3, hipY = groundY - 12;
      const shX = hipX - 1, shY = hipY - 16;
      const headX = shX + 1, headY = shY - 8.5;

      if (isF) drawFemaleBackHair(c, headX, headY, 0.05, ratio, phys.lookAtUser, groundY, false);

      drawContinuousLimb(c, hipX - 1, hipY, hipX + 9, hipY + 3, hipX + 11, groundY - 2, rThigh, rKnee, rAnkle, colLeg, null);
      drawShoe(c, hipX + 11, groundY - 2, 0.1, isF);

      drawContinuousLimb(c, hipX + 1, hipY, hipX + 11, hipY + 2, hipX + 13, groundY - 2, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, hipX + 13, groundY - 2, 0, isF);

      drawOutfitTorso(c, hipX, hipY, hipX, hipY - 8, shX, shY, 0, 0, isF, false, true);
      drawHead(c, headX, headY, 0.05 + Math.sin(phys.breath) * 0.03, ratio, isF, true, false);

      const elbX = shX + 3, elbY = shY + 7.5;
      const handX = shX + 10.5, handY = shY + 6.5;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, false, true);

      c.fillStyle = '#68b88e';
      c.beginPath(); c.roundRect(handX + 1, handY - 4, 6, 6.5, 1.5); c.fill();
      phys.steam.forEach(p => {
        c.fillStyle = `rgba(255,255,255,${p.alpha * 0.65})`;
        c.beginPath(); c.arc(handX + 4 + p.x, handY - 6 - p.y, p.r, 0, Math.PI * 2); c.fill();
      });
      return;
    }

    if (crawlBlend > 0.5) {
      const ph = phys.walkPhase * 0.65;
      const bodyY = groundY - 12.5 + Math.sin(ph * 2) * 1.1;
      const hipX = centerX - 11, shX = centerX + 7.5;
      const headX = shX + 9, headY = bodyY + 1.5;

      if (isF) drawFemaleBackHair(c, headX, headY, 0.28, ratio, 0.12, groundY, true);

      const knee1X = hipX - 4 + Math.sin(ph) * 4, knee1Y = groundY - 3;
      drawContinuousLimb(c, hipX, bodyY + 1, knee1X, knee1Y, knee1X - 7, groundY - 2, rThigh, rKnee, rAnkle, colLeg, null);
      drawShoe(c, knee1X - 7, groundY - 2, -0.3, isF);

      const knee2X = hipX - 2 - Math.sin(ph) * 4, knee2Y = groundY - 2.5;
      drawContinuousLimb(c, hipX + 1, bodyY + 1, knee2X, knee2Y, knee2X - 7, groundY - 2, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, knee2X - 7, groundY - 2, -0.3, isF);

      drawOutfitTorso(c, hipX, bodyY, (hipX + shX) / 2, bodyY, shX, bodyY - 1, 1.4, 1.0, isF, false, false);

      c.save();
      c.translate((hipX + shX) / 2 - 2, bodyY - 6);
      c.rotate(-0.1 + Math.sin(ph) * 0.06);
      c.fillStyle = colBag;
      c.beginPath(); c.roundRect(-5, -3.5, 10, 6.5, 2.5); c.fill();
      c.restore();

      const hand1X = shX + 6.5 - Math.sin(ph) * 5;
      drawClothedArm(c, shX, bodyY + 1, shX + 3, bodyY + 5, hand1X, groundY - 2.2, isF, false, false);
      const hand2X = shX + 6.5 + Math.sin(ph) * 5;
      drawClothedArm(c, shX, bodyY + 1, shX + 3, bodyY + 5, hand2X, groundY - 2.2, isF, false, true);

      drawHead(c, headX, headY, 0.28 + Math.sin(ph) * 0.05, ratio, isF, false, true);
      return;
    }

    const ph = phys.walkPhase;
    const stride = lerp(0.62, 0.28, fatigue);
    const bounce = Math.abs(Math.sin(ph)) * lerp(2.4, 0.8, fatigue);
    const slouch = lerp(0.02, 0.48, fatigue);

    const hipX = centerX;
    const hipY = groundY - 21.5 + bounce + fatigue * 2.5;

    const spineLen = 16.0;
    const midX = hipX + Math.sin(slouch * 0.65) * (spineLen * 0.5);
    const midY = hipY - Math.cos(slouch * 0.65) * (spineLen * 0.5);
    const shX = midX + Math.sin(slouch * 1.25) * (spineLen * 0.5);
    const shY = midY - Math.cos(slouch * 1.25) * (spineLen * 0.5);

    const headX = shX + Math.sin(slouch * 1.1) * 3.5 + 1;
    const headY = shY - 8.5 + fatigue * 2.2;

    if (isF) drawFemaleBackHair(c, headX, headY, slouch * 0.65, ratio, phys.lookAtUser, groundY, false);

    const thighLen = 9.5, shinLen = 9.5;
    const drawLeg = (phaseOffset, isFront) => {
      const a1 = Math.sin(ph + phaseOffset) * stride + slouch * 0.25;
      const kneeBend = Math.max(0, Math.sin(ph + phaseOffset + 1.1)) * lerp(0.72, 0.3, fatigue) + fatigue * 0.18;
      const kx = hipX + Math.sin(a1) * thighLen;
      const ky = hipY + Math.cos(a1) * thighLen;
      const a2 = a1 - kneeBend;
      const fx = kx + Math.sin(a2) * shinLen;
      const fy = Math.min(groundY - 2, ky + Math.cos(a2) * shinLen);

      drawContinuousLimb(c, hipX, hipY, kx, ky, fx, fy, rThigh, rKnee, rAnkle, colLeg, isFront ? colLegHi : null);
      drawShoe(c, fx, fy, a2 * 0.4, isF);
    };

    drawLeg(Math.PI, false);

    const backSwing = Math.sin(ph + Math.PI) * lerp(0.88, 0.35, fatigue);
    const elbBackX = shX + Math.sin(backSwing) * 7.5;
    const elbBackY = shY + Math.cos(backSwing) * 7.5;
    const foreBackAngle = backSwing + Math.max(0, Math.sin(ph + Math.PI)) * 0.35;
    const handBackX = elbBackX + Math.sin(foreBackAngle) * 7.0;
    const handBackY = elbBackY + Math.cos(foreBackAngle) * 7.0;
    drawClothedArm(c, shX, shY + 1.5, elbBackX, elbBackY, handBackX, handBackY, isF, hasJacket, false);

    c.save();
    c.translate(handBackX, handBackY + 1.5);
    c.rotate(backSwing * 0.45);
    c.fillStyle = colBag;
    c.beginPath(); c.roundRect(-4.5, 0, 9.5, 7.2, 2.5); c.fill();
    c.restore();

    drawLeg(0, true);
    drawOutfitTorso(c, hipX, hipY, midX, midY, shX, shY, slouch, fatigue, isF, hasJacket, false);
    drawHead(c, headX, headY, slouch * 0.65, ratio, isF, false, false);

    if (hasCoffee) {
      const salute = phys.lookAtUser * 3.2;
      const coffeeWave = Math.sin(ph * 2) * 0.8;
      const elbX = shX + 2.0, elbY = shY + 7.2 - salute * 0.4;
      const handX = shX + 9.2 + salute * 0.5, handY = shY + 6.0 - salute + coffeeWave;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, hasJacket, true);

      c.fillStyle = '#f8fafc';
      c.beginPath(); c.roundRect(handX + 0.5, handY - 5, 5.5, 7, 1.4); c.fill();
      c.fillStyle = '#d97706';
      c.fillRect(handX + 0.2, handY - 5.5, 6.1, 1.8);
      phys.steam.forEach(p => {
        c.fillStyle = `rgba(255,255,255,${p.alpha * 0.65})`;
        c.beginPath(); c.arc(handX + 3 + p.x, handY - 7 - p.y, p.r, 0, Math.PI * 2); c.fill();
      });
    } else if (fatigue > 0.72) {
      const elbX = shX - 4.5, elbY = shY + 6.5;
      const handX = midX - 2.0, handY = midY + 1.5;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, hasJacket, true);
    } else {
      const fSwing = Math.sin(ph) * lerp(0.92, 0.40, fatigue);
      const elbowBend = Math.max(0.1, Math.sin(ph) * 0.55 + 0.25);
      const elbX = shX + Math.sin(fSwing) * 7.5;
      const elbY = shY + 1.5 + Math.cos(fSwing) * 7.5;
      const foreAngle = fSwing + elbowBend;
      const handX = elbX + Math.sin(foreAngle) * 7.0;
      const handY = elbY + Math.cos(foreAngle) * 7.0;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, hasJacket, true);
    }
  }

  let latestMetrics = null;

  function getShiftMetrics() {
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const startMin = timeToMin(state.start);
    let endMin = timeToMin(state.end);
    if (endMin <= startMin) endMin += 1440;

    let curMin = nowMin;
    if (curMin < startMin - 180 && endMin > 1440) curMin += 1440;

    const totalSpan = Math.max(1, endMin - startMin);
    const rawRatio = (curMin - startMin) / totalSpan;
    const clampedRatio = Math.max(0, Math.min(1, rawRatio));
    const pct = Math.round(clampedRatio * 100);

    let moodText = '☕ Бодрый старт дня';
    if (rawRatio < 0) {
      moodText = `⏳ До старта смены: ${formatDurationMin(startMin - curMin)}`;
    } else if (rawRatio >= 1) {
      moodText = '🏠 Смена окончена! Пора домой';
    } else if (clampedRatio < 0.20) {
      moodText = '☕ Утренний заряд и кофе';
    } else if (clampedRatio < 0.50) {
      moodText = '💼 Пиджак снят — рабочий темп';
    } else if (clampedRatio < 0.75) {
      moodText = '👔 После обеда — нарастает усталость';
    } else if (clampedRatio < 0.92) {
      moodText = '🌀 Вечерний марафон — силы на исходе';
    } else {
      moodText = '🐢 Финишная прямая — ползком к дому!';
    }

    const timerModeEl = document.querySelector('.fw-t-mode.rest');
    const isResting = Boolean(timerModeEl && timerModeEl.offsetParent !== null);
    if (isResting && rawRatio >= 0 && rawRatio < 1) {
      moodText = '🍵 Привал — идёт время отдыха';
    }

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
      moodText,
      isResting,
      milestones,
      subStatus
    };
  }

  function renderDock() {
    if (!rootEl) return;
    const m = getShiftMetrics();
    latestMetrics = m;
    checkMilestoneVoiceTriggers(m);

    const fillPct = (m.clampedRatio * 100).toFixed(2);
    const charLeft = Math.max(2.5, Math.min(97.5, m.clampedRatio * 100)).toFixed(2);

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
        <button type="button" class="sw-cfg-btn" data-act="open-cfg" title="Настроить смену, героя, голос и встречи">⚙ Смена</button>
      </div>
      <div class="sw-track-wrap">
        <div class="sw-road">
          <div class="sw-road-fill" style="width:${fillPct}%"></div>
          ${postsHtml}
          <div class="sw-walker" style="left:${charLeft}%" data-act="walker-click">
            <div class="sw-speech-bubble ${activeSpeechText ? 'show' : ''}">${esc(activeSpeechText)}</div>
            <div class="sw-mood-bubble">${esc(m.moodText)}</div>
            <canvas id="sw-walker-cv" width="68" height="60"></canvas>
          </div>
        </div>
      </div>
    `;

    canvasEl = rootEl.querySelector('#sw-walker-cv');
    ctx = canvasEl ? canvasEl.getContext('2d') : null;

    rootEl.querySelector('[data-act="open-cfg"]').onclick = e => {
      e.stopPropagation();
      ensureVoiceCtx();
      togglePopover({ type: 'settings' });
    };
    rootEl.querySelector('[data-act="walker-click"]').onclick = e => {
      e.stopPropagation();
      speakCartoon('poke', false);
    };
    rootEl.querySelectorAll('[data-ms-id]').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        ensureVoiceCtx();
        togglePopover({ type: 'milestone', id: el.dataset.msId }, el);
      };
    });
  }

  function animLoop(now) {
    rafId = requestAnimationFrame(animLoop);
    if (!state.visible || document.visibilityState !== 'visible' || !ctx || !canvasEl) {
      lastFrameTime = now;
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - (lastFrameTime || now)) / 1000));
    lastFrameTime = now;

    const m = latestMetrics || getShiftMetrics();
    const ratio = m.clampedRatio;
    const isRest = m.isResting;
    const fatigue = smoothstep(0.15, 0.90, ratio);
    const speed = isRest ? 0 : lerp(5.8, 2.8, fatigue);

    phys.walkPhase += dt * speed;
    phys.breath += dt * 2.4;

    if (phys.mouthTalkTimer > 0) {
      phys.mouthTalkTimer = Math.max(0, phys.mouthTalkTimer - dt);
    }

    if (phys.lookHold > 0) {
      phys.lookHold -= dt;
      phys.lookAtUser = Math.min(1, phys.lookAtUser + dt * 4.5);
    } else {
      phys.lookAtUser = Math.max(0, phys.lookAtUser - dt * 3.8);
      phys.lookTimer -= dt;
      if (phys.lookTimer <= 0) {
        phys.lookHold = 2.0 + Math.random() * 1.2;
        phys.lookTimer = 5.0 + Math.random() * 4.5;
        if (ratio < 0.35 && !isRest && Math.random() < 0.65) phys.wink = 0.4;
      }
    }
    if (phys.wink > 0) phys.wink = Math.max(0, phys.wink - dt);

    const impulse = isRest ? 0 : Math.sin(phys.walkPhase * 2) * lerp(2.4, 0.8, fatigue);
    const targetHair = isRest ? 0.05 : lerp(0.18, 0.35, fatigue);
    phys.hairVel += ((targetHair - phys.hairAngle) * 28 - phys.hairVel * 5.5 + impulse) * dt;
    phys.hairAngle += phys.hairVel * dt;

    phys.tieVel += ((-phys.tieAngle) * 32 - phys.tieVel * 5.0 - impulse * 1.3) * dt;
    phys.tieAngle += phys.tieVel * dt;

    if ((ratio < 0.20 || isRest) && Math.random() < dt * 4) {
      phys.steam.push({ x: (Math.random() - 0.5) * 2, y: 0, r: 1.2 + Math.random(), alpha: 0.9 });
    }
    for (let i = phys.steam.length - 1; i >= 0; i--) {
      const p = phys.steam[i];
      p.y += dt * 11;
      p.x += Math.sin(p.y * 0.4) * dt * 4;
      p.r += dt * 1.4;
      p.alpha -= dt * 0.75;
      if (p.alpha <= 0) phys.steam.splice(i, 1);
    }

    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    drawCharacter(ctx, 57, 34, ratio, isRest);
  }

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
        <div class="sw-field">
          <span>Мультяшная озвучка при наступлении вех</span>
          <div class="sw-seg">
            <button type="button" id="sw-voice-toggle" class="${state.voiceEnabled ? 'active' : ''}">${state.voiceEnabled ? '🔊 Голос включён' : '🔇 Без звука'}</button>
            <button type="button" id="sw-voice-test">🗣️ Тест (финиш)</button>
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
          speakCartoon('poke', false);
          togglePopover({ type: 'settings' });
        };
      });

      pop.querySelector('#sw-voice-toggle').onclick = () => {
        state.voiceEnabled = !state.voiceEnabled;
        saveState();
        if (state.voiceEnabled) speakCartoon('poke', true);
        togglePopover({ type: 'settings' });
      };

      pop.querySelector('#sw-voice-test').onclick = () => {
        speakCartoon('end', true);
      };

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

    // Разблокировка Web Audio при первом клике пользователя на страницу
    const unlockVoice = () => {
      ensureVoiceCtx();
      document.removeEventListener('pointerdown', unlockVoice);
    };
    document.addEventListener('pointerdown', unlockVoice, { passive: true });

    document.addEventListener('click', e => {
      if (activePopover && !e.target.closest('#sw-popover') && !e.target.closest('#fw-shift-walk')) {
        closePopover();
      }
    });

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && activePopover) closePopover();
    });

    setBarVisible(state.visible);
    if (!rafId) rafId = requestAnimationFrame(animLoop);
    tickTimer = setInterval(() => {
      if (state.visible) {
        renderDock();
      }
    }, 15000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.FlowShiftWalk = {
    refresh: renderDock,
    setVisible: setBarVisible,
    speak: speakCartoon,
    getState: () => structuredClone(state)
  };
})();
