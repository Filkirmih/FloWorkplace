(() => {
  'use strict';

  const STORAGE_KEY = 'flow_shift_walk_v1';

    const DEFAULT_STATE = {
    visible: true,
    voiceEnabled: true,
    gender: 'male',
    workDays: [1, 2, 3, 4, 5],
    start: '09:00',
    lunch: '13:00',
    lunchNote: 'Обеденный перерыв — время подкрепиться и отвлечься от экрана',
    end: '18:00',
    events: []
  };

  let state = loadState();
  let rootEl = null;
  let canvasEl = null;
  let ctx = null;
  let activePopover = null;
  let tickTimer = null;
  let rafId = null;
  let lastFrameTime = 0;

  let lastSpokenKey = '';
  let cachedVoices = [];
  let acCtx = null;

  const NON_HUMAN_LEXICON = {
    start:   { urgent: false, word: 'Бэ-лло! Ла-бу-да!' },
    lunch:   { urgent: true,  word: 'Па-па-я-я! Ням-ба-на-на!' },
    meeting: { urgent: true,  word: 'Би-до! Би-до! Ту-лу-ла!' },
    end:     { urgent: true,  word: 'Уи-и-и-ха! Чао-ба-мби-но!' },
    poke:    { urgent: false, word: 'Пу-па-йе? Хи-хи!' }
  };

  function loadVoices() {
    if ('speechSynthesis' in window) {
      cachedVoices = window.speechSynthesis.getVoices() || [];
    }
  }
  if ('speechSynthesis' in window) {
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  function pickVoiceForGender(gender) {
    if (!cachedVoices.length) loadVoices();
    const ru = cachedVoices.filter(v => /ru/i.test(v.lang));
    const pool = ru.length ? ru : cachedVoices;
    if (!pool.length) return null;

    const femaleRx = /(irina|svetlana|milena|elena|anna|katya|female|woman|zira|victoria|samantha|google русский)/i;
    const maleRx = /(dmitry|pavel|maxim|yuri|ivan|alex|male|man|david|mark|daniel)/i;

    if (gender === 'female') {
      return pool.find(v => femaleRx.test(v.name)) || pool[0];
    }
    return pool.find(v => maleRx.test(v.name)) || pool.find(v => !femaleRx.test(v.name)) || pool[0];
  }

  function speakFallbackSynth(word, isUrgent) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!acCtx) acCtx = new Ctx();
    if (acCtx.state === 'suspended') acCtx.resume().catch(() => {});

    const isF = state.gender === 'female';
    const baseFreq = isF ? 310 : 145;
    const chars = word.replace(/[^а-яА-Яa-zA-Z]/g, '').slice(0, isUrgent ? 15 : 9);
    let t = acCtx.currentTime + 0.02;

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i].toLowerCase();
      const isVowel = /[аеёиоуыэюяaeiouy]/.test(ch);
      const dur = isVowel ? 0.072 : 0.038;
      const osc = acCtx.createOscillator();
      const lp = acCtx.createBiquadFilter();
      const gain = acCtx.createGain();

      osc.type = 'triangle';
      const pitchShift = isUrgent && i >= chars.length - 3
        ? 1.26
        : (0.94 + ((ch.charCodeAt(0) % 7) * 0.035));
      osc.frequency.setValueAtTime(baseFreq * pitchShift, t);
      osc.frequency.linearRampToValueAtTime(baseFreq * pitchShift * 1.07, t + dur);

      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(isF ? 1120 : 680, t);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(isUrgent ? 0.28 : 0.20, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

      osc.connect(lp);
      lp.connect(gain);
      gain.connect(acCtx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.01);
      t += dur + 0.016;
    }
  }
  function speakNonHuman(kind = 'poke', force = false) {
    const entry = NON_HUMAN_LEXICON[kind] || NON_HUMAN_LEXICON.poke;

    phys.lookHold = Math.max(phys.lookHold, entry.urgent ? 3.2 : 1.8);
    phys.mouthTalkTimer = entry.urgent ? 2.0 : 1.0;

    if (!state.voiceEnabled && !force) return;

    window.FlowWorkspace?.emit('media:duck', { hold: 2200 });
    window.FlowMedia?.duck?.(2200);

    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(entry.word);
      const voice = pickVoiceForGender(state.gender);
      if (voice) utter.voice = voice;
      utter.lang = 'ru-RU';
      utter.pitch = state.gender === 'female' ? 1.58 : 0.96;
      utter.rate = entry.urgent ? 1.16 : 1.10;
      utter.volume = 1.0;
      utter.onend = () => { phys.mouthTalkTimer = 0; };
      utter.onerror = () => speakFallbackSynth(entry.word, entry.urgent);
      window.speechSynthesis.speak(utter);
    } else {
      speakFallbackSynth(entry.word, entry.urgent);
    }
  }

    const NOTIF_THEMES = {
    lunch:   { bg1: '#2a1f10', bg2: '#181410', accent: '#e5c05b', glow: 'rgba(229,192,91,.38)', tag: 'ОБЕДЕННЫЙ ПЕРЕРЫВ' },
    meeting: { bg1: '#102236', bg2: '#0f1622', accent: '#5b9bd5', glow: 'rgba(91,155,213,.40)', tag: 'ВСТРЕЧА ПО РАСПИСАНИЮ' },
    end:     { bg1: '#10291e', bg2: '#0e1714', accent: '#68b88e', glow: 'rgba(104,184,142,.40)', tag: 'КОНЕЦ РАБОЧЕГО ДНЯ' }
  };

  function makeNotifBanner(kind, iconEmoji, title, timeStr) {
    const th = NOTIF_THEMES[kind] || NOTIF_THEMES.meeting;
    const c = document.createElement('canvas');
    c.width = 360;
    c.height = 180;
    const x = c.getContext('2d');

    const bg = x.createLinearGradient(0, 0, 360, 180);
    bg.addColorStop(0, th.bg1);
    bg.addColorStop(1, th.bg2);
    x.fillStyle = bg;
    x.fillRect(0, 0, 360, 180);

    const rad = x.createRadialGradient(290, 50, 10, 290, 50, 140);
    rad.addColorStop(0, th.glow);
    rad.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = rad;
    x.fillRect(0, 0, 360, 180);

    x.fillStyle = th.accent;
    x.fillRect(0, 0, 8, 180);

    x.strokeStyle = th.accent;
    x.lineWidth = 2;
    x.globalAlpha = 0.35;
    x.beginPath();
    x.moveTo(24, 146);
    x.quadraticCurveTo(180, 122, 336, 146);
    x.stroke();
    x.globalAlpha = 1;

    x.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    x.fillStyle = th.accent;
    x.fillText(th.tag, 26, 38);

    x.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    x.fillStyle = '#f4f7fb';
    x.fillText(`${iconEmoji} ${title}`.slice(0, 22), 26, 76);

    x.font = '600 18px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    x.fillStyle = th.accent;
    x.fillText(`🕒 ${timeStr}`, 26, 110);

    return c.toDataURL('image/png');
  }

  function sendSystemCallNotif(kind, iconEmoji, title, timeStr, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const bannerUrl = makeNotifBanner(kind, iconEmoji, title, timeStr);
      const n = new Notification(`${iconEmoji} ${title} (${timeStr})`, {
        body,
        icon: bannerUrl,
        image: bannerUrl,
        tag: `flow-shift-${kind}-${timeStr}`,
        renotify: true,
        requireInteraction: true
      });
      n.onclick = () => { window.focus(); n.close(); };
    } catch (e) {}
  }

  function checkMilestoneVoiceTriggers(metrics) {
    if (!state.visible || !metrics || metrics.isDayOff) return;
    const now = new Date();
    const todayTag = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

    for (const ms of metrics.milestones) {
      if (ms.diffMin === 0) {
        const triggerKey = `${todayTag}_${ms.id}_${ms.time}`;
        if (lastSpokenKey !== triggerKey) {
          lastSpokenKey = triggerKey;
          const kind = ms.id === 'sys_end' ? 'end'
            : ms.id === 'sys_lunch' ? 'lunch'
            : ms.id === 'sys_start' ? 'start' : 'meeting';
          speakNonHuman(kind, false);
          if (kind === 'lunch' || kind === 'meeting' || kind === 'end') {
            sendSystemCallNotif(kind, ms.icon, ms.title, ms.time, ms.desc);
          }
        }
        break;
      }
    }
  }
  
  function checkMilestoneVoiceTriggers(metrics) {
    if (!state.visible || !metrics) return;
    const now = new Date();
    const todayTag = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

    for (const ms of metrics.milestones) {
      if (ms.diffMin === 0) {
        const triggerKey = `${todayTag}_${ms.id}_${ms.time}`;
        if (lastSpokenKey !== triggerKey) {
          lastSpokenKey = triggerKey;
          const kind = ms.id === 'sys_end' ? 'end'
            : ms.id === 'sys_lunch' ? 'lunch'
            : ms.id === 'sys_start' ? 'start' : 'meeting';
          speakNonHuman(kind, false);
          if (kind === 'lunch' || kind === 'meeting' || kind === 'end') {
            sendSystemCallNotif(kind, ms.icon, ms.title, ms.time, ms.desc);
          }
        }
        break;
      }
    }
  }

    function checkMilestoneVoiceTriggers(metrics) {
    if (!state.visible || !metrics || metrics.isDayOff) return;
    const now = new Date();
    const todayTag = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

    for (const ms of metrics.milestones) {
      if (ms.diffMin === 0) {
        const triggerKey = `${todayTag}_${ms.id}_${ms.time}`;
        if (lastSpokenKey !== triggerKey) {
          lastSpokenKey = triggerKey;
          const kind = ms.id === 'sys_end' ? 'end'
            : ms.id === 'sys_lunch' ? 'lunch'
            : ms.id === 'sys_start' ? 'start' : 'meeting';
          speakNonHuman(kind, false);
          if (kind === 'lunch' || kind === 'meeting' || kind === 'end') {
            sendSystemCallNotif(`${ms.icon} ${ms.title} (${ms.time})`, ms.desc);
          }
        }
        break;
      }
    }
  }

  const EGG_TYPES = ['ufo', 'superman', 'banana', 'dance', 'moonwalk', 'butterfly', 'sleep'];
  const EGG_DURS = { ufo: 6.2, superman: 4.8, banana: 3.4, dance: 4.4, moonwalk: 4.6, butterfly: 4.8, sleep: 4.4 };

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
    egg: null,
    eggTime: 0,
    eggDur: 0,
    nextEggTimer: 160 + Math.random() * 120
  };

  function startEasterEgg(type = null) {
    const chosen = type || EGG_TYPES[Math.floor(Math.random() * EGG_TYPES.length)];
    phys.egg = chosen;
    phys.eggTime = 0;
    phys.eggDur = EGG_DURS[chosen] || 4.6;
  }
  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_STATE);
      return {
        visible: raw.visible !== false,
        voiceEnabled: raw.voiceEnabled !== false,
        gender: raw.gender === 'female' ? 'female' : 'male',
        workDays: Array.isArray(raw.workDays)
        ? raw.workDays.map(Number).filter(d => d >= 0 && d <= 6)
        : [1, 2, 3, 4, 5],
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

  function isValidTime(str) { return typeof str === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(str); }
  function timeToMin(str) { const [h, m] = String(str || '00:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); }
  function formatDurationMin(totalMin) {
    const abs = Math.abs(Math.round(totalMin)), h = Math.floor(abs / 60), m = abs % 60;
    if (h > 0 && m > 0) return `${h} ч ${m} мин`;
    return h > 0 ? `${h} ч` : `${m} мин`;
  }
  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function lerp(a, b, t) { return a + (b - a) * Math.max(0, Math.min(1, t)); }
  function smoothstep(e0, e1, x) { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); }

  function injectStyles() {
    if (document.getElementById('fw-shiftwalk-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-shiftwalk-styles';
    st.textContent = [
      'body.has-shift-walk .fw-shell{height:calc(100% - 68px)!important}',
      '.sw-dock{position:fixed;left:14px;right:14px;bottom:10px;height:58px;z-index:1200;max-width:1920px;margin:0 auto;background:var(--card);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border:1px solid var(--brd);border-radius:16px;box-shadow:0 8px 24px rgba(0,0,0,.36);display:flex;align-items:center;gap:14px;padding:0 14px;user-select:none}',
      '.sw-dock.is-hidden{display:none!important}',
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
      '.sw-walker canvas{display:block;pointer-events:none;overflow:visible}',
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

    const mouthX = Math.sin(yaw) * (headR * 0.82);
    c.strokeStyle = '#7c2d12'; c.lineWidth = 1.25;
    if (phys.mouthTalkTimer > 0) {
      const openR = 1.1 + Math.abs(Math.sin(phys.breath * 9)) * 1.1;
      c.fillStyle = '#7c2d12';
      c.beginPath(); c.ellipse(mouthX, 3.7, 1.45, openR, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fb7185';
      c.beginPath(); c.ellipse(mouthX, 4.1, 0.9, openR * 0.5, 0, 0, Math.PI * 2); c.fill();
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
      c.stroke();
    }
    if (mess2 > 0.05) {
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(0.0, -8.2); c.quadraticCurveTo(1.0 + wave * 0.6, -11.5 - mess2 * 3.0, 2.8 + mess2 * 2, -11.0 - mess2 * 2.5);
      c.stroke();
    }
    if (mess3 > 0.05) {
      c.beginPath();
      c.moveTo(-4.0, -7.2);
      c.quadraticCurveTo(-6.5 - mess3 * 3.5, -13.0 - mess3 * 3.5 + wave, -1.8, -8.0);
      c.quadraticCurveTo(-0.5 + wave, -15.0 - mess3 * 4.0, 2.5, -7.8);
      c.quadraticCurveTo(6.5 + mess3 * 3.5, -13.5 - mess3 * 3.0 - wave, 5.2, -6.5);
      c.closePath(); c.fill();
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
      } else {
        c.fillStyle = '#1e1b4b';
        c.beginPath(); c.roundRect(-4.6, -1.4, 9.2, 2.0, 1); c.fill();
        if (!rest) {
          c.fillStyle = '#312e81';
          c.beginPath();
          c.moveTo(-4.8, 0.4); c.quadraticCurveTo(0, 0.8, 4.8, 0.4);
          c.quadraticCurveTo(5.2, 5.0, 4.2, 9.5); c.quadraticCurveTo(0, 10.2, -4.2, 9.5);
          c.quadraticCurveTo(-5.2, 5.0, -4.8, 0.4); c.closePath(); c.fill();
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
      c.fillStyle = colSkin;
      c.beginPath(); c.arc(handX + 1.0, handY + 0.6, 2.1, 0, Math.PI * 2); c.fill();
    } else {
      drawContinuousLimb(c, elbX, elbY, (elbX + handX) * 0.5, (elbY + handY) * 0.5, handX, handY, 2.4, 2.1, 1.8, colSkin, isFront ? colSkinHi : null);
      drawContinuousLimb(c, shX, shY, (shX + elbX) * 0.5, (shY + elbY) * 0.5, elbX, elbY, 3.2, 3.0, 2.8, colShirt, '#ffffff');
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
    const rThigh = isF ? 3.8 : 4.5, rKnee = isF ? 2.9 : 3.7, rAnkle = isF ? 2.1 : 2.9;
    const colBag = isF ? '#e11d48' : '#b45309';

    const egg = phys.egg;
    const ep = egg ? Math.min(1, phys.eggTime / phys.eggDur) : 0;

    let ufoLiftY = 0, ufoHidden = false, ufoActive = false, ufoHatchY = 8;
    if (egg === 'ufo') {
      ufoActive = true;
      const ufoY = 4;
      ufoHatchY = ufoY + 4;
      let beamPower = 0;

      if (ep < 0.34) {
        const k = ep / 0.34;
        beamPower = Math.sin(Math.min(1, k * 2) * Math.PI * 0.5);
        ufoLiftY = -k * 74;
      } else if (ep < 0.66) {
        beamPower = 0.28 + Math.sin((ep - 0.34) * 26) * 0.14;
        ufoHidden = true;
      } else {
        const k = (ep - 0.66) / 0.34;
        beamPower = Math.cos(Math.max(0, (k - 0.5) * 2) * Math.PI * 0.5);
        ufoLiftY = -(1 - k) * 74;
      }

      if (beamPower > 0.02) {
        const grad = c.createLinearGradient(centerX, ufoHatchY, centerX, groundY);
        grad.addColorStop(0, `rgba(74, 222, 128, ${beamPower * 0.45})`);
        grad.addColorStop(1, 'rgba(74, 222, 128, 0)');
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(centerX - 8, ufoHatchY); c.lineTo(centerX + 8, ufoHatchY);
        c.lineTo(centerX + 20, groundY); c.lineTo(centerX - 20, groundY);
        c.fill();
      }
    }

    if (egg === 'superman') {
      const lift = Math.sin(Math.min(1, ep * 5) * Math.PI * 0.5) * Math.sin(Math.min(1, (1 - ep) * 5) * Math.PI * 0.5) * 16;
      const flyY = groundY - 18 - lift;
      const flyX = centerX + Math.sin(ep * Math.PI) * 10;

      c.fillStyle = 'rgba(0,0,0,0.3)';
      c.beginPath(); c.ellipse(flyX, groundY, 14, 2.0, 0, 0, Math.PI * 2); c.fill();

      c.save();
      c.translate(flyX, flyY);
      const angle = Math.sin(Math.min(1, ep * 4) * Math.PI * 0.5) * Math.sin(Math.min(1, (1 - ep) * 4) * Math.PI * 0.5) * 1.48;
      c.rotate(angle);

      const capeWave = Math.sin(ep * 32) * 3.0;
      c.fillStyle = '#dc2626';
      c.beginPath();
      c.moveTo(-4, -14);
      c.quadraticCurveTo(-15, -2 + capeWave, -20, 12 - capeWave);
      c.lineTo(-8, 10 + capeWave * 0.5);
      c.quadraticCurveTo(-8, -2, -2, -13);
      c.closePath();
      c.fill();

      drawContinuousLimb(c, 0, 0, 0, 10, 0, 19, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, 0, 19, 0.2, isF);
      drawOutfitTorso(c, 0, 0, 0, -8, 0, -16, 0, 0, isF, hasJacket, false);
      drawClothedArm(c, -2, -14, -3, -7, -3, 0, isF, hasJacket, false);
      drawHead(c, 1, -24.5, -0.35, 0, isF, false, false);
      drawClothedArm(c, 1, -15, 2, -24, 3, -32, isF, hasJacket, true);

      c.restore();
      return;
    }

    const drawUfoSaucer = () => {
      if (!ufoActive) return;
      const ufoY = 4;
      c.fillStyle = '#94a3b8';
      c.beginPath(); c.ellipse(centerX, ufoY + 3, 16, 4.5, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#38bdf8';
      c.beginPath(); c.arc(centerX, ufoY + 1.5, 7, Math.PI, 0); c.fill();
      [-9, 0, 9].forEach((ox, idx) => {
        c.fillStyle = Math.sin(ep * 26 + idx) > 0 ? '#facc15' : '#4ade80';
        c.beginPath(); c.arc(centerX + ox, ufoY + 3.5, 1.4, 0, Math.PI * 2); c.fill();
      });
    };

    if (ufoHidden) {
      drawUfoSaucer();
      return;
    }
    if (egg === 'banana') {
      const bx = centerX - 4 + ep * 32;
      const by = groundY - 2 - Math.sin(Math.min(1, ep * 1.4) * Math.PI) * 14;
      c.save(); c.translate(bx, by); c.rotate(ep * 10);
      c.strokeStyle = '#facc15'; c.lineWidth = 2.2; c.lineCap = 'round';
      c.beginPath(); c.arc(0, 0, 4.5, 0.2, Math.PI - 0.2); c.stroke();
      c.restore();

      let fallAngle = 0, fallLift = 0, standEffort = 0;
      if (ep < 0.20) {
        const k = ep / 0.20;
        fallAngle = -(k * k) * (Math.PI * 0.48);
        fallLift = -Math.sin(k * Math.PI) * 5;
      } else if (ep < 0.58) {
        fallAngle = -Math.PI * 0.48;
      } else {
        const k = (ep - 0.58) / 0.42;
        const ease = k * k * (3 - 2 * k);
        fallAngle = -(1 - ease) * (Math.PI * 0.48);
        standEffort = Math.sin(k * Math.PI);
      }

      c.fillStyle = 'rgba(0,0,0,0.42)';
      c.beginPath();
      c.ellipse(centerX - Math.abs(fallAngle) * 10, groundY, 10 + Math.abs(fallAngle) * 8, 2.4, 0, 0, Math.PI * 2);
      c.fill();

      if (ep >= 0.20 && ep < 0.62) {
        for (let s = 0; s < 3; s++) {
          const sa = ep * 12 + (s * Math.PI * 2) / 3;
          const sx = centerX - 30 + Math.cos(sa) * 6;
          const sy = groundY - 12 + Math.sin(sa) * 2.5;
          c.fillStyle = '#fde047';
          c.beginPath(); c.arc(sx, sy, 1.3, 0, Math.PI * 2); c.fill();
        }
      }

      c.save();
      c.translate(centerX + 6, groundY - 3 + fallLift);
      c.rotate(fallAngle);

      const hipY = -17.5;
      const shY = hipY - 16;
      const legKick = ep < 0.26 ? Math.sin((ep / 0.26) * Math.PI) * 0.55 : 0;
      drawContinuousLimb(c, 0, hipY, Math.sin(legKick) * 9, hipY + 9, Math.sin(legKick) * 17, 0, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, Math.sin(legKick) * 17, 0, legKick, isF);

      drawOutfitTorso(c, 0, hipY, 0, hipY - 8, 0, shY, 0, 0, isF, hasJacket, false);
      drawHead(c, 1, shY - 8.5, 0.1, 0.85, isF, false, false);

      if (standEffort > 0.1) {
        drawClothedArm(c, 0, shY + 2, -6 * standEffort, shY + 9, -11 * standEffort, shY + 17, isF, hasJacket, true);
      } else {
        drawClothedArm(c, 0, shY + 2, 5, shY + 8, 9, shY + 14, isF, hasJacket, true);
      }

      c.restore();
      return;
    }

    let extraY = ufoLiftY, dirX = 1, shiftX = 0, extraRot = 0;
    if (egg === 'dance') {
      extraY = -Math.abs(Math.sin(ep * Math.PI * 6)) * 3.5;
      c.fillStyle = '#38bdf8'; c.font = 'bold 10px sans-serif';
      c.fillText('♪', centerX - 15, groundY - 32 - ((ep * 28) % 14));
      c.fillStyle = '#f472b6';
      c.fillText('♫', centerX + 12, groundY - 35 - (((ep + 0.3) * 28) % 14));
    } else if (egg === 'moonwalk') {
      dirX = -1;
      shiftX = Math.sin(ep * Math.PI) * 7;
    } else if (egg === 'sleep') {
      extraRot = ep < 0.75 ? ep * 0.48 : (1 - ep) * 0.48;
      if (ep < 0.72) {
        c.fillStyle = '#93c5fd'; c.font = 'bold 9.5px sans-serif';
        c.fillText('Zzz', centerX + 9, groundY - 38 - ep * 10);
      }
    } else if (egg === 'butterfly') {
      const bfx = centerX + 15 + Math.sin(ep * 10) * 7;
      const bfy = groundY - 32 + Math.cos(ep * 8) * 6;
      const flap = Math.abs(Math.sin(ep * 30)) * 3.5 + 1;
      c.fillStyle = '#f472b6';
      c.beginPath(); c.ellipse(bfx - 2, bfy, flap, 2.5, -0.3, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(bfx + 2, bfy, flap, 2.5, 0.3, 0, Math.PI * 2); c.fill();
    }

    if (!ufoActive) {
      c.fillStyle = 'rgba(0,0,0,0.42)';
      c.beginPath();
      c.ellipse(centerX + shiftX, groundY, lerp(12, 23, crawlBlend), 2.6, 0, 0, Math.PI * 2);
      c.fill();
    }

    c.save();
    if (ufoActive) {
      c.beginPath();
      c.rect(0, ufoHatchY, canvasEl.width, canvasEl.height);
      c.clip();
    }

    c.translate(centerX + shiftX, groundY + extraY);
    c.scale(dirX, 1);
    c.rotate(extraRot);
    const localGroundY = 0;

    if (isRest && !egg) {
      const hipX = -3, hipY = localGroundY - 12;
      const shX = hipX - 1, shY = hipY - 16;
      const headX = shX + 1, headY = shY - 8.5;

      if (isF) drawFemaleBackHair(c, headX, headY, 0.05, ratio, phys.lookAtUser, localGroundY, false);
      drawContinuousLimb(c, hipX - 1, hipY, hipX + 9, hipY + 3, hipX + 11, localGroundY - 2, rThigh, rKnee, rAnkle, colLeg, null);
      drawShoe(c, hipX + 11, localGroundY - 2, 0.1, isF);
      drawContinuousLimb(c, hipX + 1, hipY, hipX + 11, hipY + 2, hipX + 13, localGroundY - 2, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, hipX + 13, localGroundY - 2, 0, isF);
      drawOutfitTorso(c, hipX, hipY, hipX, hipY - 8, shX, shY, 0, 0, isF, false, true);
      drawHead(c, headX, headY, 0.05 + Math.sin(phys.breath) * 0.03, ratio, isF, true, false);
      drawClothedArm(c, shX, shY + 1.5, shX + 3, shY + 7.5, shX + 10.5, shY + 6.5, isF, false, true);
      c.fillStyle = '#68b88e';
      c.beginPath(); c.roundRect(shX + 11.5, shY + 2.5, 6, 6.5, 1.5); c.fill();
      c.restore();
      drawUfoSaucer();
      return;
    }

    if (crawlBlend > 0.5 && !egg) {
      const ph = phys.walkPhase * 0.65;
      const bodyY = localGroundY - 12.5 + Math.sin(ph * 2) * 1.1;
      const hipX = -11, shX = 7.5;
      const headX = shX + 9, headY = bodyY + 1.5;

      if (isF) drawFemaleBackHair(c, headX, headY, 0.28, ratio, 0.12, localGroundY, true);
      const knee1X = hipX - 4 + Math.sin(ph) * 4, knee1Y = localGroundY - 3;
      drawContinuousLimb(c, hipX, bodyY + 1, knee1X, knee1Y, knee1X - 7, localGroundY - 2, rThigh, rKnee, rAnkle, colLeg, null);
      drawShoe(c, knee1X - 7, localGroundY - 2, -0.3, isF);
      const knee2X = hipX - 2 - Math.sin(ph) * 4, knee2Y = localGroundY - 2.5;
      drawContinuousLimb(c, hipX + 1, bodyY + 1, knee2X, knee2Y, knee2X - 7, localGroundY - 2, rThigh, rKnee, rAnkle, colLeg, colLegHi);
      drawShoe(c, knee2X - 7, localGroundY - 2, -0.3, isF);
      drawOutfitTorso(c, hipX, bodyY, (hipX + shX) / 2, bodyY, shX, bodyY - 1, 1.4, 1.0, isF, false, false);
      drawClothedArm(c, shX, bodyY + 1, shX + 3, bodyY + 5, shX + 6.5 - Math.sin(ph) * 5, localGroundY - 2.2, isF, false, false);
      drawClothedArm(c, shX, bodyY + 1, shX + 3, bodyY + 5, shX + 6.5 + Math.sin(ph) * 5, localGroundY - 2.2, isF, false, true);
      drawHead(c, headX, headY, 0.28 + Math.sin(ph) * 0.05, ratio, isF, false, true);
      c.restore();
      drawUfoSaucer();
      return;
    }
    const ph = phys.walkPhase;
    const isDancing = egg === 'dance';
    const stride = isDancing ? 0.15 : lerp(0.62, 0.28, fatigue);
    const bounce = Math.abs(Math.sin(ph)) * lerp(2.4, 0.8, fatigue);
    const slouch = isDancing ? 0.02 : lerp(0.02, 0.48, fatigue);

    const hipX = 0;
    const hipY = localGroundY - 21.5 + bounce + (isDancing ? 0 : fatigue * 2.5);
    const spineLen = 16.0;
    const midX = hipX + Math.sin(slouch * 0.65) * (spineLen * 0.5);
    const midY = hipY - Math.cos(slouch * 0.65) * (spineLen * 0.5);
    const shX = midX + Math.sin(slouch * 1.25) * (spineLen * 0.5);
    const shY = midY - Math.cos(slouch * 1.25) * (spineLen * 0.5);
    const headX = shX + Math.sin(slouch * 1.1) * 3.5 + 1;
    const headY = shY - 8.5 + (isDancing ? 0 : fatigue * 2.2);

    if (isF) drawFemaleBackHair(c, headX, headY, slouch * 0.65, ratio, phys.lookAtUser, localGroundY, false);

    const thighLen = 9.5, shinLen = 9.5;
    const drawLeg = (phaseOffset, isFront) => {
      const a1 = Math.sin(ph + phaseOffset) * stride + slouch * 0.25;
      const kneeBend = Math.max(0, Math.sin(ph + phaseOffset + 1.1)) * lerp(0.72, 0.3, fatigue) + fatigue * 0.18;
      const kx = hipX + Math.sin(a1) * thighLen;
      const ky = hipY + Math.cos(a1) * thighLen;
      const a2 = a1 - kneeBend;
      const fx = kx + Math.sin(a2) * shinLen;
      const fy = Math.min(localGroundY - 2, ky + Math.cos(a2) * shinLen);
      drawContinuousLimb(c, hipX, hipY, kx, ky, fx, fy, rThigh, rKnee, rAnkle, colLeg, isFront ? colLegHi : null);
      drawShoe(c, fx, fy, a2 * 0.4, isF);
    };

    drawLeg(Math.PI, false);

    if (isDancing) {
      const beat = Math.sin(ep * Math.PI * 6);
      drawClothedArm(c, shX, shY + 1.5, shX - 6, shY - 3 + beat * 3, shX - 9, shY - 11 - beat * 4, isF, hasJacket, false);
    } else {
      const backSwing = Math.sin(ph + Math.PI) * lerp(0.88, 0.35, fatigue);
      const elbBackX = shX + Math.sin(backSwing) * 7.5;
      const elbBackY = shY + Math.cos(backSwing) * 7.5;
      const handBackX = elbBackX + Math.sin(backSwing + 0.3) * 7.0;
      const handBackY = elbBackY + Math.cos(backSwing + 0.3) * 7.0;
      drawClothedArm(c, shX, shY + 1.5, elbBackX, elbBackY, handBackX, handBackY, isF, hasJacket, false);

      c.save();
      c.translate(handBackX, handBackY + 1.5);
      c.rotate(backSwing * 0.45);
      c.fillStyle = colBag;
      c.beginPath(); c.roundRect(-4.5, 0, 9.5, 7.2, 2.5); c.fill();
      c.restore();
    }

    drawLeg(0, true);
    drawOutfitTorso(c, hipX, hipY, midX, midY, shX, shY, slouch, isDancing ? 0 : fatigue, isF, hasJacket, false);
    drawHead(c, headX, headY, slouch * 0.65, isDancing ? 0 : ratio, isF, false, false);

    if (isDancing) {
      const beat = Math.sin(ep * Math.PI * 6);
      drawClothedArm(c, shX, shY + 1.5, shX + 7, shY - 3 - beat * 3, shX + 11, shY - 11 + beat * 4, isF, hasJacket, true);
    } else if (hasCoffee) {
      const wave = Math.sin(ph * 2) * 0.8;
      const elbX = shX + 2.0, elbY = shY + 7.2;
      const handX = shX + 9.2, handY = shY + 6.0 + wave;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, hasJacket, true);
      c.fillStyle = '#f8fafc';
      c.beginPath(); c.roundRect(handX + 0.5, handY - 5, 5.5, 7, 1.4); c.fill();
      c.fillStyle = '#d97706';
      c.fillRect(handX + 0.2, handY - 5.5, 6.1, 1.8);
    } else if (egg === 'butterfly') {
      const wave = Math.sin(ep * 22) * 4;
      drawClothedArm(c, shX, shY + 1.5, shX + 6, shY - 3, shX + 12, shY - 9 + wave, isF, hasJacket, true);
    } else {
      const fSwing = Math.sin(ph) * lerp(0.92, 0.40, fatigue);
      const elbX = shX + Math.sin(fSwing) * 7.5;
      const elbY = shY + 1.5 + Math.cos(fSwing) * 7.5;
      const handX = elbX + Math.sin(fSwing + 0.4) * 7.0;
      const handY = elbY + Math.cos(fSwing + 0.4) * 7.0;
      drawClothedArm(c, shX, shY + 1.5, elbX, elbY, handX, handY, isF, hasJacket, true);
    }

    c.restore();
    drawUfoSaucer();
  }

    let latestMetrics = null;

  function getShiftMetrics() {
    const now = new Date();
    const isDayOff = Array.isArray(state.workDays) && !state.workDays.includes(now.getDay());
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

    const timerModeEl = document.querySelector('.fw-t-mode.rest');
    const isResting = isDayOff || Boolean(timerModeEl && timerModeEl.offsetParent !== null);

    const milestones = [];
    const pushMilestone = (id, timeStr, title, icon, desc, isSystem = false, isHome = false) => {
      let m = timeToMin(timeStr);
      if (m < startMin && endMin > 1440) m += 1440;
      const pos = Math.max(0, Math.min(100, ((m - startMin) / totalSpan) * 100));
      const diffMin = Math.round(m - curMin);
      milestones.push({ id, time: timeStr, title, icon, desc, pos, diffMin, passed: diffMin <= 0, isSystem, isHome });
    };

    pushMilestone('sys_start', state.start, 'Начало дня', '🚀', 'Начало рабочего дня. Удачи и плавного потока!', true, false);
    if (isValidTime(state.lunch)) {
      pushMilestone('sys_lunch', state.lunch, 'Обед', '🍲', state.lunchNote || DEFAULT_STATE.lunchNote, true, false);
    }
    state.events.forEach(ev => {
      pushMilestone(ev.id, ev.time, ev.title, '📌', ev.desc || 'Запланированное событие рабочего дня', false, false);
    });
    pushMilestone('sys_end', state.end, 'Финиш · Дом', '🏁', 'Окончание рабочего дня. Вы отлично поработали!', true, true);

    milestones.sort((a, b) => a.pos - b.pos);
    const nextMs = milestones.find(x => !x.passed && x.id !== 'sys_start') || null;
    if (nextMs) nextMs.isNext = true;

    let subStatus = '';
    if (isDayOff) subStatus = 'Выходной день · Отдыхаем';
    else if (rawRatio < 0) subStatus = `Начало в ${state.start} (через ${formatDurationMin(startMin - curMin)})`;
    else if (rawRatio >= 1) subStatus = `Рабочий день завершён в ${state.end}`;
    else subStatus = `До финиша: ${formatDurationMin(endMin - curMin)}`;

    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const dateLabel = now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' }).replace(/\.$/, '');

    return {
      clock: `${hh}:${mm}`,
      dateLabel,
      pct: isDayOff ? 0 : pct,
      clampedRatio: isDayOff ? 0 : clampedRatio,
      rawRatio,
      isResting,
      isDayOff,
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
      return `<div class="${cls.join(' ')}" style="left:${ms.pos.toFixed(2)}%" data-ms-id="${esc(ms.id)}" title="${esc(ms.time)} — ${esc(ms.title)}"><div class="sw-sign"><span>${ms.icon}</span><span>${esc(ms.time)}</span></div><div class="sw-pole"></div></div>`;
    }).join('');

    rootEl.innerHTML = `<div class="sw-info"><div class="sw-stat"><div class="sw-stat-main"><span>🕒 ${m.clock}</span><span class="sw-pct ${m.pct >= 100 ? 'done' : ''}">${m.pct}%</span></div><div class="sw-stat-sub">${esc(m.subStatus)}</div></div><button type="button" class="sw-cfg-btn" data-act="open-cfg" title="Настроить рабочий день, героя, голос и встречи">⚙ ${esc(m.dateLabel)}</button></div><div class="sw-track-wrap"><div class="sw-road"><div class="sw-road-fill" style="width:${fillPct}%"></div>${postsHtml}<div class="sw-walker" style="left:${charLeft}%" data-act="walker-click"><canvas id="sw-walker-cv" width="120" height="86"></canvas></div></div></div>`;

    canvasEl = rootEl.querySelector('#sw-walker-cv');
    ctx = canvasEl ? canvasEl.getContext('2d') : null;

    rootEl.querySelector('[data-act="open-cfg"]').onclick = e => { e.stopPropagation(); togglePopover({ type: 'settings' }); };
    rootEl.querySelector('[data-act="walker-click"]').onclick = e => { e.stopPropagation(); speakNonHuman('poke', false); };
    rootEl.querySelectorAll('[data-ms-id]').forEach(el => {
      el.onclick = e => { e.stopPropagation(); togglePopover({ type: 'milestone', id: el.dataset.msId }, el); };
    });
  }

  function animLoop(now) {
    rafId = requestAnimationFrame(animLoop);
    if (!state.visible || document.visibilityState !== 'visible' || !ctx || !canvasEl) { lastFrameTime = now; return; }
    const dt = Math.min(0.05, (now - (lastFrameTime || now)) / 1000);
    lastFrameTime = now;
    const m = latestMetrics || getShiftMetrics();
    const ratio = m.clampedRatio, isRest = m.isResting, fatigue = smoothstep(0.15, 0.90, ratio);
    const speed = isRest ? 0 : (phys.egg === 'moonwalk' ? -3.6 : lerp(5.2, 2.5, fatigue));
    phys.walkPhase += dt * speed;
    phys.breath += dt * 2.2;
    if (phys.mouthTalkTimer > 0) phys.mouthTalkTimer = Math.max(0, phys.mouthTalkTimer - dt);
    if (phys.egg) {
      phys.eggTime += dt;
      if (phys.eggTime >= phys.eggDur) phys.egg = null;
    } else if (!isRest && m.rawRatio > 0.02 && m.rawRatio < 0.89) {
      phys.nextEggTimer -= dt;
      if (phys.nextEggTimer <= 0) { startEasterEgg(); phys.nextEggTimer = 210 + Math.random() * 150; }
    }
    if (phys.lookHold > 0 || phys.egg === 'dance') {
      phys.lookHold = Math.max(0, phys.lookHold - dt);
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
    const impulse = isRest ? 0 : Math.sin(phys.walkPhase * 2) * lerp(2.2, 0.7, fatigue);
    const targetHair = isRest ? 0.05 : lerp(0.18, 0.35, fatigue);
    phys.hairVel += ((targetHair - phys.hairAngle) * 26 - phys.hairVel * 5.5 + impulse) * dt;
    phys.hairAngle += phys.hairVel * dt;
    phys.tieVel += ((-phys.tieAngle) * 30 - phys.tieVel * 5.0 - impulse * 1.2) * dt;
    phys.tieAngle += phys.tieVel * dt;
    ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
    drawCharacter(ctx, 82, 60, ratio, isRest);
  }

  function openRadialClockPicker(initialTime, allowClear, onApply) {
    const old = document.getElementById('sw-clock-modal');
    if (old) old.remove();
    const parts = isValidTime(initialTime) ? initialTime.split(':').map(Number) : [12, 0];
    let selH = parts[0], selM = parts[1], mode = 'h', dragging = false;

    const bg = document.createElement('div');
    bg.id = 'sw-clock-modal';
    bg.style.cssText = 'position:fixed;inset:0;z-index:99000;background:rgba(6,9,15,.72);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px';
    bg.innerHTML = `<div style="width:276px;background:rgba(19,24,35,.98);border:1px solid rgba(255,255,255,.18);border-radius:22px;padding:16px;box-shadow:0 20px 50px rgba(0,0,0,.8);display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--text)">
      <div style="font-size:11px;color:var(--muted);width:100%;text-align:left">Выберите время на циферблате</div>
      <div style="display:flex;align-items:center;gap:6px;font-size:28px;font-weight:700;font-variant-numeric:tabular-nums">
        <button type="button" id="sw-cp-h" style="padding:4px 10px;border-radius:10px;background:rgba(91,155,213,.28);border:1px solid var(--work);color:var(--text);font-size:26px">${String(selH).padStart(2, '0')}</button>
        <span>:</span>
        <button type="button" id="sw-cp-m" style="padding:4px 10px;border-radius:10px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted);font-size:26px">${String(selM).padStart(2, '0')}</button>
      </div>
      <div id="sw-cp-dial" style="position:relative;width:220px;height:220px;border-radius:50%;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);touch-action:none;cursor:pointer"></div>
      <div style="display:flex;gap:8px;width:100%">
        ${allowClear ? '<button type="button" id="sw-cp-clr" class="sw-btn-hide" style="flex:1">Без обеда</button>' : ''}
        <button type="button" id="sw-cp-ok" class="sw-btn-save" style="flex:1">Готово</button>
      </div>
    </div>`;

    const hBtn = bg.querySelector('#sw-cp-h'), mBtn = bg.querySelector('#sw-cp-m'), dial = bg.querySelector('#sw-cp-dial');

    const renderDial = () => {
      hBtn.textContent = String(selH).padStart(2, '0');
      mBtn.textContent = String(selM).padStart(2, '0');
      hBtn.style.background = mode === 'h' ? 'rgba(91,155,213,.28)' : 'rgba(255,255,255,.06)';
      hBtn.style.borderColor = mode === 'h' ? 'var(--work)' : 'var(--brd)';
      hBtn.style.color = mode === 'h' ? 'var(--text)' : 'var(--muted)';
      mBtn.style.background = mode === 'm' ? 'rgba(91,155,213,.28)' : 'rgba(255,255,255,.06)';
      mBtn.style.borderColor = mode === 'm' ? 'var(--work)' : 'var(--brd)';
      mBtn.style.color = mode === 'm' ? 'var(--text)' : 'var(--muted)';

      const isInner = mode === 'h' && (selH === 0 || selH > 12);
      const deg = mode === 'h' ? (selH % 12) * 30 : selM * 6;
      const len = mode === 'h' ? (isInner ? 56 : 88) : 88;
      let html = `<div style="position:absolute;left:50%;top:50%;width:6px;height:6px;border-radius:50%;background:var(--work);transform:translate(-50%,-50%)"></div>`;
      html += `<div style="position:absolute;left:50%;bottom:50%;width:2px;height:${len}px;background:var(--work);transform-origin:bottom center;transform:translateX(-50%) rotate(${deg}deg)"></div>`;

      if (mode === 'h') {
        for (let i = 1; i <= 12; i++) {
          const a = (i * 30 - 90) * Math.PI / 180, x = 110 + Math.cos(a) * 88, y = 110 + Math.sin(a) * 88, act = selH === i;
          html += `<div style="position:absolute;left:${x}px;top:${y}px;width:26px;height:26px;border-radius:50%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:${act ? 700 : 500};background:${act ? 'var(--work)' : 'transparent'};color:${act ? '#081018' : 'var(--text)'}">${i}</div>`;
        }
        for (let i = 0; i < 12; i++) {
          const val = i === 0 ? 0 : i + 12, a = (i * 30 - 90) * Math.PI / 180, x = 110 + Math.cos(a) * 56, y = 110 + Math.sin(a) * 56, act = selH === val;
          html += `<div style="position:absolute;left:${x}px;top:${y}px;width:22px;height:22px;border-radius:50%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:${act ? 700 : 400};background:${act ? 'var(--work)' : 'transparent'};color:${act ? '#081018' : 'var(--muted)'}">${String(val).padStart(2, '0')}</div>`;
        }
      } else {
        for (let i = 0; i < 60; i += 5) {
          const a = (i * 6 - 90) * Math.PI / 180, x = 110 + Math.cos(a) * 88, y = 110 + Math.sin(a) * 88, act = selM === i;
          html += `<div style="position:absolute;left:${x}px;top:${y}px;width:26px;height:26px;border-radius:50%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:${act ? 700 : 500};background:${act ? 'var(--work)' : 'transparent'};color:${act ? '#081018' : 'var(--text)'}">${String(i).padStart(2, '0')}</div>`;
        }
      }
      dial.innerHTML = html;
    };

    const pickFromPoint = (clientX, clientY, commitHour = false) => {
      const r = dial.getBoundingClientRect(), dx = clientX - (r.left + r.width / 2), dy = clientY - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy);
      let deg = (Math.atan2(dy, dx) * 180 / Math.PI) + 90;
      if (deg < 0) deg += 360;
      if (mode === 'h') {
        const idx = Math.round(deg / 30) % 12;
        selH = dist < 72 ? (idx === 0 ? 0 : idx + 12) : (idx === 0 ? 12 : idx);
        renderDial();
        if (commitHour) { mode = 'm'; renderDial(); }
      } else {
        selM = Math.round(deg / 6) % 60;
        renderDial();
      }
    };

    dial.onpointerdown = e => { dragging = true; dial.setPointerCapture(e.pointerId); pickFromPoint(e.clientX, e.clientY, false); };
    dial.onpointermove = e => { if (dragging) pickFromPoint(e.clientX, e.clientY, false); };
    dial.onpointerup = e => { if (dragging) { dragging = false; pickFromPoint(e.clientX, e.clientY, true); } };
    hBtn.onclick = () => { mode = 'h'; renderDial(); };
    mBtn.onclick = () => { mode = 'm'; renderDial(); };
    bg.onclick = e => { if (e.target === bg) bg.remove(); };
    if (allowClear) bg.querySelector('#sw-cp-clr').onclick = () => { onApply(''); bg.remove(); };
    bg.querySelector('#sw-cp-ok').onclick = () => { onApply(`${String(selH).padStart(2, '0')}:${String(selM).padStart(2, '0')}`); bg.remove(); };
    document.body.appendChild(bg);
    renderDial();
  }

  function closePopover() { activePopover = null; const old = document.getElementById('sw-popover'); if (old) old.remove(); }
  function positionPopover(pop, anchorEl) {
    if (!anchorEl) { pop.style.left = '16px'; pop.style.right = 'auto'; return; }
    const rect = anchorEl.getBoundingClientRect();
    pop.style.left = `${Math.max(14, Math.min(window.innerWidth - 354, rect.left + rect.width / 2 - 170))}px`;
  }

  function togglePopover(next, anchorEl = null) {
    if (activePopover && activePopover.type === next.type && activePopover.id === next.id) { closePopover(); return; }
    closePopover();
    activePopover = next;
    const pop = document.createElement('div');
    pop.id = 'sw-popover'; pop.className = 'sw-pop'; pop.onclick = e => e.stopPropagation();

    if (next.type === 'milestone') {
      const ms = getShiftMetrics().milestones.find(x => x.id === next.id);
      if (!ms) { activePopover = null; return; }
      const timeBadge = ms.diffMin > 0 ? `⏳ Осталось: ${formatDurationMin(ms.diffMin)}` : ms.diffMin === 0 ? '🔔 Прямо сейчас' : `✅ Прошло ${formatDurationMin(ms.diffMin)} назад`;
      pop.innerHTML = `<div class="sw-pop-hdr"><span>${ms.icon} ${esc(ms.title)} · ${esc(ms.time)}</span><button type="button" class="sw-pop-close" data-act="close">✕</button></div><div class="sw-pop-pill ${ms.diffMin <= 0 ? 'past' : ''}">${timeBadge}</div><div class="sw-pop-desc">${esc(ms.desc)}</div><div class="sw-pop-foot"><button type="button" class="sw-btn-hide" data-act="edit-all">⚙ Изменить события</button><button type="button" class="sw-btn-save" data-act="close">Понятно</button></div>`;
      pop.querySelectorAll('[data-act="close"]').forEach(b => b.onclick = closePopover);
      pop.querySelector('[data-act="edit-all"]').onclick = () => togglePopover({ type: 'settings' });
    } else {
      const DAY_ITEMS = [[1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб'], [0, 'Вс']];
      const daysHtml = DAY_ITEMS.map(([dNum, dLbl]) =>
        `<button type="button" data-wday="${dNum}" class="${state.workDays.includes(dNum) ? 'active' : ''}">${dLbl}</button>`
      ).join('');
      const evListHtml = state.events.length
        ? state.events.slice().sort((a, b) => timeToMin(a.time) - timeToMin(b.time)).map(ev => `<div class="sw-ev-item"><span><strong>${esc(ev.time)}</strong> · ${esc(ev.title)}</span><button type="button" class="sw-ev-del" data-del-ev="${esc(ev.id)}">✕</button></div>`).join('')
        : '<div style="font-size:11px;color:var(--muted);text-align:center;padding:4px 0">Пока нет дополнительных встреч</div>';
      pop.innerHTML = `<div class="sw-pop-hdr"><span>🚶 Настройка рабочего дня</span><button type="button" class="sw-pop-close" data-act="close">✕</button></div><div class="sw-field"><span>Рабочие дни недели</span><div class="sw-seg">${daysHtml}</div></div><div class="sw-field"><span>Персонаж на дорожке (и тембр голоса)</span><div class="sw-seg"><button type="button" data-gender="male" class="${state.gender === 'male' ? 'active' : ''}">👨 Мужчина</button><button type="button" data-gender="female" class="${state.gender === 'female' ? 'active' : ''}">👩 Женщина</button></div></div><div class="sw-field"><span>Голосовой зов на нечеловеческом языке</span><div class="sw-seg"><button type="button" id="sw-voice-toggle" class="${state.voiceEnabled ? 'active' : ''}">${state.voiceEnabled ? '🔊 Голос включён' : '🔇 Без звука'}</button><button type="button" id="sw-test-lunch">🍲 Обед</button><button type="button" id="sw-test-meet">📅 Созвон</button></div></div><div class="sw-field"><span>Проверить пасхалку прямо сейчас</span><div class="sw-seg"><button type="button" data-test-egg="ufo">🛸 НЛО</button><button type="button" data-test-egg="superman">🦸 Супер</button><button type="button" data-test-egg="banana">🍌 Банан</button><button type="button" data-test-egg="dance">💃 Танец</button></div></div><div class="sw-form-grid"><div class="sw-field"><span>Начало дня</span><button type="button" class="sw-inp" id="sw-in-start" style="text-align:left;font-weight:600">🕒 ${esc(state.start)}</button></div><div class="sw-field"><span>Конец дня</span><button type="button" class="sw-inp" id="sw-in-end" style="text-align:left;font-weight:600">🕒 ${esc(state.end)}</button></div></div><div class="sw-form-grid"><div class="sw-field"><span>Время обеда</span><button type="button" class="sw-inp" id="sw-in-lunch" style="text-align:left;font-weight:600">${state.lunch ? '🕒 ' + esc(state.lunch) : 'Без обеда'}</button></div><label class="sw-field"><span>Заметка к обеду</span><input type="text" class="sw-inp" id="sw-in-lnote" placeholder="Обеденный перерыв" value="${esc(state.lunchNote)}"></label></div><div class="sw-field"><span>Добавить столб-встречу на путь</span><div style="display:flex;gap:5px"><button type="button" class="sw-inp" id="sw-ev-time" data-val="15:00" style="width:86px;flex-shrink:0;font-weight:600">🕒 15:00</button><input type="text" class="sw-inp" id="sw-ev-title" placeholder="Созвон / Дедлайн" style="flex:1;min-width:0"><button type="button" class="sw-cfg-btn" id="sw-ev-add" style="height:30px">+</button></div><input type="text" class="sw-inp" id="sw-ev-desc" placeholder="Подробности (покажутся при клике на столб)"></div><div class="sw-ev-list">${evListHtml}</div><div class="sw-pop-foot"><button type="button" class="sw-btn-hide" id="sw-hide-bar">Отключить модуль</button><button type="button" class="sw-btn-save" id="sw-save-cfg">Сохранить</button></div>`;
      pop.querySelector('[data-act="close"]').onclick = closePopover;
      pop.querySelectorAll('[data-gender]').forEach(btn => { btn.onclick = () => { state.gender = btn.dataset.gender === 'female' ? 'female' : 'male'; saveState(); renderDock(); speakNonHuman('poke', false); togglePopover({ type: 'settings' }); }; });
      pop.querySelector('#sw-voice-toggle').onclick = () => { state.voiceEnabled = !state.voiceEnabled; saveState(); if (state.voiceEnabled) speakNonHuman('poke', true); togglePopover({ type: 'settings' }); };
      pop.querySelector('#sw-test-lunch').onclick = () => speakNonHuman('lunch', true);
      pop.querySelector('#sw-test-meet').onclick = () => speakNonHuman('meeting', true);
      pop.querySelectorAll('[data-test-egg]').forEach(btn => { btn.onclick = () => { startEasterEgg(btn.dataset.testEgg); closePopover(); }; });

      const sBtn = pop.querySelector('#sw-in-start'), eBtn = pop.querySelector('#sw-in-end'), lBtn = pop.querySelector('#sw-in-lunch'), evTBtn = pop.querySelector('#sw-ev-time');
      sBtn.onclick = () => openRadialClockPicker(state.start, false, val => { state.start = val; sBtn.textContent = '🕒 ' + val; });
      eBtn.onclick = () => openRadialClockPicker(state.end, false, val => { state.end = val; eBtn.textContent = '🕒 ' + val; });
      lBtn.onclick = () => openRadialClockPicker(state.lunch || '13:00', true, val => { state.lunch = val; lBtn.textContent = val ? '🕒 ' + val : 'Без обеда'; });
      evTBtn.onclick = () => openRadialClockPicker(evTBtn.dataset.val, false, val => { evTBtn.dataset.val = val; evTBtn.textContent = '🕒 ' + val; });

      pop.querySelector('#sw-ev-add').onclick = () => {
        const t = evTBtn.dataset.val, title = pop.querySelector('#sw-ev-title').value.trim(), desc = pop.querySelector('#sw-ev-desc').value.trim();
        if (!isValidTime(t) || !title) return;
        state.events.push({ id: 'ev_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5), time: t, title, desc });
        saveState(); renderDock(); togglePopover({ type: 'settings' });
      };
      pop.querySelectorAll('[data-del-ev]').forEach(btn => {
        btn.onclick = () => {
          state.events = state.events.filter(x => x.id !== btn.dataset.delEv);
          saveState(); renderDock(); togglePopover({ type: 'settings' });
        };
      });
      pop.querySelectorAll('[data-wday]').forEach(btn => {
        btn.onclick = () => {
          const d = Number(btn.dataset.wday);
          const idx = state.workDays.indexOf(d);
          if (idx >= 0) state.workDays.splice(idx, 1);
          else state.workDays.push(d);
          saveState(); renderDock(); togglePopover({ type: 'settings' });
        };
      });
      pop.querySelector('#sw-hide-bar').onclick = () => { setBarVisible(false, true); closePopover(); };
      pop.querySelector('#sw-save-cfg').onclick = () => {
        state.lunchNote = pop.querySelector('#sw-in-lnote').value.trim() || DEFAULT_STATE.lunchNote;
        saveState(); renderDock(); closePopover();
      };
    }
    document.body.appendChild(pop);
    positionPopover(pop, anchorEl);
  }

  function setBarVisible(vis, syncWorkspace = true) {
    state.visible = Boolean(vis);
    saveState();
    document.body.classList.toggle('has-shift-walk', state.visible);
    if (rootEl) rootEl.classList.toggle('is-hidden', !state.visible);
    if (!state.visible) { closePopover(); if ('speechSynthesis' in window) window.speechSynthesis.cancel(); }
    else renderDock();
    if (syncWorkspace && window.FlowWorkspace?.setExternalModuleVisible) window.FlowWorkspace.setExternalModuleVisible('shift-walk', state.visible);
  }

  function init() {
    injectStyles();
    if ('speechSynthesis' in window) { loadVoices(); window.speechSynthesis.onvoiceschanged = loadVoices; }
    rootEl = document.createElement('div');
    rootEl.id = 'fw-shift-walk'; rootEl.className = 'sw-dock';
    document.body.appendChild(rootEl);
    document.addEventListener('click', e => { if (activePopover && !e.target.closest('#sw-popover') && !e.target.closest('#fw-shift-walk') && !e.target.closest('#sw-clock-modal')) closePopover(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') { const cm = document.getElementById('sw-clock-modal'); if (cm) cm.remove(); else if (activePopover) closePopover(); } });
    window.FlowWorkspace?.registerExternalModule?.({ id: 'shift-walk', title: 'Путь рабочего дня (Персонаж)', badge: 'Нижняя шкала', visible: state.visible, onToggle(nextVis) { setBarVisible(nextVis, false); } });
    setBarVisible(state.visible, false);
    if (!rafId) rafId = requestAnimationFrame(animLoop);
    tickTimer = setInterval(() => { if (state.visible) renderDock(); }, 15000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  function isWorkingNow() {
    const m = getShiftMetrics();
    return !m.isDayOff && m.rawRatio >= 0 && m.rawRatio <= 1;
  }

  window.FlowShiftWalk = {
    refresh: renderDock,
    setVisible: v => setBarVisible(v, true),
    speak: speakNonHuman,
    triggerEgg: startEasterEgg,
    isWorkingNow,
    getState: () => structuredClone(state)
  };
})();
