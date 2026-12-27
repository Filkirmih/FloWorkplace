(() => {
const PREFS_KEY='flow_timer_prefs_v1',SESSION_KEY='flow_timer_session_v1',
BG_BASE_GAIN={brown:.34,rain:.28,drone:.075},
NOISE_LABELS={none:'Без шума',brown:'Водопад',rain:'Дождь',drone:'Эмбиент'},
STOPKRAN_OPTIONS=[0,1800,2700,3600,5400],RATIO_OPTIONS=[4,5,6],
NOISE_TYPES=['none','brown','rain','drone'],SIGNAL_TYPES=['gong','bowl','chime','pulse'],
POMO_PRESETS={
  '15-3-10':{work:900,short:180,long:600,label:'15 / 3 / 10'},
  '25-5-15':{work:1500,short:300,long:900,label:'25 / 5 / 15'},
  '50-10-20':{work:3000,short:600,long:1200,label:'50 / 10 / 20'}
};

let timerMode='flow',
pomoPreset='25-5-15',pomoPhase='work',pomoRound=1,pomoTotalRounds=4,
pomoRemainingMs=1500000,pomoEndAt=0,pomoWorkStartedSec=1500;

let state='idle',ratio=5,stopKranSec=2700,lastStopKranMilestone=0,
currentNoise='none',currentSignal='gong',maxNoiseVolume=.5,signalVolume=.8,
elapsedMs=0,targetRestMs=0,workStartAt=0,restEndAt=0,lastRenderedSec=-1,
isWideDigits=false,sessions=[];

let hitCount=0,nextTriggerSec=0,lastBaseSec=0,lastAnchorState='',lastTitle='';
let audioCtx=null,bgBusNode=null,signalBusNode=null,signalLimiterNode=null,
workletLoaded=false,workletLoadPromise=null,activeBg=null,
closingSessions=new Set(),previewTimer=null,audioSleepTimer=null,
wakeLock=null,manualSignalNodes=[],scheduledSignalNodes=[],
scheduledDeadlineMs=0,tickInterval=null,
restConfirmArmed=false,restConfirmTimer=null,logClearArmed=false,
logClearTimer=null,armedRowIdx=-1,rowArmTimer=null,holdTimer=null,
holdStartX=0,holdStartY=0,pendingResumeAudio=false;

let dom={},cardEl=null,toastEl=null,pomoModalEl=null,activePomoNotif=null;

function injectStyles(){
  if(document.getElementById('fw-timer-styles'))return;
  const st=document.createElement('style');
  st.id='fw-timer-styles';
  st.textContent=[
    '.fw-t-wrap{display:flex;flex-direction:column;height:100%;text-align:center;gap:8px}',
    '.fw-t-switch{display:flex;gap:4px;padding:3px;border-radius:11px;background:rgba(10,14,22,.55);border:1px solid var(--brd);flex-shrink:0}',
    '.fw-t-swbtn{flex:1;padding:4px 8px;font-size:11px;font-weight:600;border-radius:8px;background:transparent;color:var(--muted);border:1px solid transparent;transition:all .2s}',
    '.fw-t-swbtn.active{background:rgba(91,155,213,.24);border-color:rgba(91,155,213,.55);color:var(--text)}',
    '.fw-t-swbtn.pomo-active{background:rgba(224,108,117,.24);border-color:rgba(224,108,117,.58);color:#fdebec}',
    '.fw-t-top{display:flex;align-items:center;justify-content:center;gap:8px;min-height:18px}',
    '.fw-t-mode{font-size:12.5px;letter-spacing:1px;text-transform:uppercase;color:var(--muted);font-weight:600;transition:color .4s}',
    '.fw-t-mode.work{color:var(--work)}.fw-t-mode.rest{color:var(--rest)}.fw-t-mode.pomo{color:#f28b93}',
    '.fw-t-mode.warn-1{color:var(--w1)}.fw-t-mode.warn-2{color:var(--w2)}.fw-t-mode.warn-3{color:var(--w3)}',
    '.fw-t-pomo-pill{font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:7px;background:rgba(224,108,117,.18);border:1px solid rgba(224,108,117,.4);color:#f28b93}',
    '.fw-t-pomo-rst{padding:1px 6px;font-size:10px;border-radius:6px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted)}',
    '.fw-t-pomo-rst:hover{color:var(--text);border-color:rgba(255,255,255,.22)}',
    '.fw-t-hint{font-size:11.5px;color:var(--w1);min-height:15px;opacity:0;transition:opacity .3s,color .4s}',
    '.fw-t-hint.visible{opacity:1}.fw-t-hint.warn-1{color:var(--w1)}.fw-t-hint.warn-2{color:var(--w2)}.fw-t-hint.warn-3{color:var(--w3)}',
    '.fw-t-disp-wrap{width:100%;margin:2px 0 6px;transition:filter .4s;filter:drop-shadow(0 4px 20px rgba(91,155,213,.28))}',
    '.fw-t-disp-wrap.rest-glow{filter:drop-shadow(0 4px 20px rgba(104,184,142,.30))}',
    '.fw-t-disp-wrap.pomo-glow{filter:drop-shadow(0 4px 20px rgba(224,108,117,.30))}',
    '.fw-t-svg{width:100%;max-height:110px;height:auto;display:block;overflow:visible}',
    '.fw-t-svg text{fill:#f4f7fb;font-size:112px;font-weight:200;font-variant-numeric:tabular-nums;letter-spacing:-3px}',
    '.fw-t-ctrls{display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-bottom:2px}',
    '.fw-t-ctrls button{border-radius:16px;padding:11px 14px;font-size:14px;font-weight:500;letter-spacing:.3px}',
    '.fw-btn-prim{background:linear-gradient(180deg,rgba(91,155,213,.30) 0%,rgba(91,155,213,.16) 100%);border:1px solid rgba(91,155,213,.58);color:#eef5fc;flex:1;min-width:110px;box-shadow:0 6px 20px rgba(91,155,213,.16),inset 0 1px 0 rgba(255,255,255,.14)}',
    '.fw-btn-pomo{background:linear-gradient(180deg,rgba(224,108,117,.32) 0%,rgba(224,108,117,.16) 100%);border:1px solid rgba(224,108,117,.62);color:#fdebec;flex:1;min-width:110px;box-shadow:0 6px 20px rgba(224,108,117,.18),inset 0 1px 0 rgba(255,255,255,.14)}',
    '.fw-btn-rest{background:linear-gradient(180deg,rgba(104,184,142,.30) 0%,rgba(104,184,142,.16) 100%);border:1px solid rgba(104,184,142,.58);color:#eaf8f0;flex:1;min-width:110px;box-shadow:0 6px 20px rgba(104,184,142,.15),inset 0 1px 0 rgba(255,255,255,.14)}',
    '.fw-btn-warn{background:linear-gradient(180deg,rgba(224,159,90,.34) 0%,rgba(224,159,90,.18) 100%);border:1px solid rgba(224,159,90,.75);color:#fff4e8;flex:1;min-width:110px;box-shadow:0 6px 20px rgba(224,159,90,.20),inset 0 1px 0 rgba(255,255,255,.16)}',
    '.fw-btn-sec{background:rgba(255,255,255,.06);color:var(--text);border:1px solid rgba(255,255,255,.14)}',
    '.fw-t-box{background:rgba(10,14,22,.42);border:1px solid var(--brd);border-radius:15px;padding:8px 10px;text-align:left}',
    '.fw-t-bhdr{display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--muted);margin-bottom:6px}',
    '.fw-t-chips{display:flex;gap:5px}',
    '.fw-t-chip{padding:6px;font-size:11.5px;border-radius:9px;color:var(--muted);background:rgba(255,255,255,.04);border:1px solid var(--brd);flex:1;min-width:0;text-align:center;white-space:nowrap}',
    '.fw-t-chip.active{border-color:var(--work);color:var(--text);background:rgba(91,155,213,.24)}',
    '.fw-t-chip.rest-active{border-color:var(--rest);color:var(--text);background:rgba(104,184,142,.24)}',
    '.fw-t-mini{padding:3px 9px;font-size:11px;border-radius:7px;flex-shrink:0;background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.12);color:var(--text)}',
    '.fw-t-mini.warn{background:rgba(224,159,90,.22);color:#fff4e8;border-color:rgba(224,159,90,.65)}',
    '.fw-t-mini.del{background:rgba(224,90,90,.28);color:#ffecec;border-color:rgba(224,90,90,.75);padding:2px 8px}',
    '.fw-t-vol{background:rgba(10,14,22,.42);border:1px solid var(--brd);border-radius:14px;padding:7px 10px;display:flex;align-items:center;gap:9px;font-size:11.5px;color:var(--muted)}',
    '.fw-t-vval{min-width:34px;text-align:right;font-variant-numeric:tabular-nums;color:var(--text)}',
    '.fw-t-sets{display:flex;flex-direction:column;gap:8px}',
    '.fw-t-srow{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;color:var(--muted);padding:0 2px}',
    '.fw-t-srow>span{white-space:nowrap;flex-shrink:0}',
    '.fw-t-sgrp{display:flex;gap:4px;flex-wrap:nowrap;flex:1;min-width:0}',
    '.fw-t-srow button{padding:6px 5px;font-size:10.5px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);white-space:nowrap;flex:1;min-width:0;text-align:center}',
    '.fw-t-srow button.active{border-color:var(--work);color:var(--text);background:rgba(91,155,213,.22)}',
    '.fw-t-srow button.warn-active{border-color:var(--w2);color:var(--text);background:rgba(224,159,90,.22)}',
    '.fw-t-srow button.pomo-active{border-color:#e06c75;color:#fdebec;background:rgba(224,108,117,.24)}',
    '.fw-t-log{background:rgba(10,14,22,.42);border:1px solid var(--brd);border-radius:15px;padding:8px 10px;text-align:left;font-size:12px;line-height:17px;color:var(--muted);flex:1 1 135px;min-height:135px;display:flex;flex-direction:column;overflow:hidden}',
    '.fw-t-lhdr{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:4px;padding-bottom:4px;font-size:11px;border-bottom:1px solid rgba(255,255,255,.06);color:var(--muted);flex-shrink:0}',
    '.fw-t-llist{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:6px}',
    '.fw-t-lstats{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
    '.st-c{color:var(--text);font-weight:500}.st-w{color:var(--work);font-weight:500}.st-r{color:var(--rest);font-weight:500}',
    '.fw-t-lempty{text-align:center;padding:12px 4px}',
    '.fw-t-ltip{text-align:center;font-size:10.5px;opacity:.62;margin-top:4px}',
    '.fw-t-litem{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:3px 4px;border-radius:7px;transition:background .15s}',
    '.fw-t-litem.armed{background:rgba(224,90,90,.16);color:var(--text)}',
    '.anc-toast{position:fixed;top:18px;right:18px;z-index:99999;width:350px;max-width:calc(100vw - 36px);background:rgba(17,22,33,.96);backdrop-filter:blur(16px);border-radius:18px;padding:14px 16px;box-shadow:0 16px 40px rgba(0,0,0,.65);display:flex;flex-direction:column;gap:10px;transform:translateY(-20px);opacity:0;pointer-events:none;transition:transform .28s cubic-bezier(.2,.8,.2,1),opacity .25s}',
    '.anc-toast.show{transform:translateY(0);opacity:1;pointer-events:auto}',
    '.anc-toast.lvl-1{border:1px solid rgba(104,184,142,.75);box-shadow:0 16px 40px rgba(0,0,0,.65),0 0 24px rgba(104,184,142,.26)}',
    '.anc-toast.lvl-2{border:1px solid rgba(229,192,91,.8);box-shadow:0 16px 40px rgba(0,0,0,.65),0 0 26px rgba(229,192,91,.28)}',
    '.anc-toast.lvl-3{border:1px solid rgba(224,108,117,.85);box-shadow:0 16px 40px rgba(0,0,0,.65),0 0 28px rgba(224,108,117,.32)}',
    '.anc-top{display:flex;align-items:center;justify-content:space-between;gap:10px}',
    '.anc-badge{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;padding:3px 9px;border-radius:8px}',
    '.lvl-1 .anc-badge{background:rgba(104,184,142,.22);color:#8ce0b3}',
    '.lvl-2 .anc-badge{background:rgba(229,192,91,.22);color:#f3d27a}',
    '.lvl-3 .anc-badge{background:rgba(224,108,117,.24);color:#f28b93}',
    '.anc-close{background:transparent;border:none;color:var(--muted);font-size:15px;padding:4px 8px;border-radius:6px;cursor:pointer}',
    '.anc-close:hover{background:rgba(255,255,255,.08);color:var(--text)}',
    '.anc-title{font-size:14px;font-weight:600;color:var(--text);line-height:1.35;text-align:left}',
    '.anc-desc{font-size:12px;color:var(--muted);line-height:1.4;text-align:left}',
    '.anc-bar{display:flex;gap:8px;margin-top:2px}',
    '.anc-btn{flex:1;height:32px;border-radius:10px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid transparent}',
    '.lvl-1 .anc-btn.prim{background:rgba(104,184,142,.3);border-color:rgba(104,184,142,.65);color:#eaf8f0}',
    '.lvl-2 .anc-btn.prim{background:rgba(229,192,91,.3);border-color:rgba(229,192,91,.7);color:#fdf6df}',
    '.lvl-3 .anc-btn.prim{background:rgba(224,108,117,.32);border-color:rgba(224,108,117,.7);color:#fdebec}',
    '.anc-btn.sec{background:rgba(255,255,255,.06);border-color:var(--brd);color:var(--muted);font-weight:500}',
    '.pomo-modal-bg{position:fixed;inset:0;z-index:98000;background:rgba(6,9,15,.80);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:none;align-items:center;justify-content:center;padding:16px}',
    '.pomo-modal-bg.open{display:flex;animation:pomoFadeIn .25s ease}',
    '.pomo-modal{width:100%;max-width:460px;background:rgba(21,26,36,.98);border:1px solid rgba(104,184,142,.65);border-radius:26px;padding:28px 24px 24px;box-shadow:0 24px 64px rgba(0,0,0,.85),0 0 38px rgba(104,184,142,.26);display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px;position:relative;animation:pomoPop .3s cubic-bezier(.2,.85,.3,1)}',
    '.pomo-modal-close{position:absolute;top:14px;right:14px;width:30px;height:30px;border-radius:9px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted);font-size:14px;display:flex;align-items:center;justify-content:center}',
    '.pomo-modal-close:hover{background:rgba(255,255,255,.12);color:var(--text)}',
    '.pomo-hero{width:136px;height:136px;filter:drop-shadow(0 10px 24px rgba(224,108,117,.38));animation:pomoBounce 2.2s infinite ease-in-out}',
    '.pomo-modal-badge{font-size:11.5px;font-weight:600;padding:4px 12px;border-radius:9px;background:rgba(104,184,142,.2);border:1px solid rgba(104,184,142,.45);color:#8ce0b3}',
    '.pomo-modal-title{font-size:20px;font-weight:600;color:var(--text);line-height:1.3}',
    '.pomo-modal-desc{font-size:13.5px;color:var(--muted);line-height:1.45;max-width:350px}',
    '.pomo-modal-acts{display:flex;gap:10px;width:100%;margin-top:6px}',
    '.pomo-modal-acts button{flex:1;height:42px;border-radius:14px;font-size:13.5px;font-weight:600}',
    '@keyframes pomoFadeIn{from{opacity:0}to{opacity:1}}',
    '@keyframes pomoPop{from{transform:scale(.9);opacity:0}to{transform:scale(1);opacity:1}}',
    '@keyframes pomoBounce{0%,100%{transform:translateY(0) rotate(-2deg)}50%{transform:translateY(-6px) rotate(2deg)}}'
  ].join('');
  document.head.appendChild(st);
}
const iconCache={};
function makeIconData(p){
  const c=document.createElement('canvas');c.width=c.height=64;
  const x=c.getContext('2d');x.fillStyle='#181a1f';x.beginPath();
  x.roundRect(0,0,64,64,16);x.fill();
  const g=x.createLinearGradient(8,56,56,8);
  g.addColorStop(0,p[0]);g.addColorStop(.55,p[1]);g.addColorStop(1,p[2]);
  x.strokeStyle=g;x.shadowColor=p[0];x.shadowBlur=6;
  [[23,2.6,.85],[17,3,1],[11.5,2.4,.8]].forEach(([r,w,a])=>{
    x.globalAlpha=a;x.lineWidth=w;x.beginPath();x.arc(32,32,r,0,Math.PI*2);x.stroke();
  });
  return c.toDataURL('image/png');
}
const PALETTES={
  work:['#6d5dfc','#a29bfe','#ffffff'],rest:['#2ecc71','#68b88e','#eafff3'],
  warn:['#e5c05b','#f39c12','#fff8e1'],crit:['#e06c75','#ff7675','#ffecee']
};
for(const k in PALETTES)iconCache[k]=makeIconData(PALETTES[k]);

function makeTomatoIconData(){
  const c=document.createElement('canvas');c.width=c.height=128;
  const x=c.getContext('2d');
  x.fillStyle='#181a1f';x.beginPath();x.roundRect(0,0,128,128,28);x.fill();
  const g=x.createRadialGradient(52,48,8,64,70,48);
  g.addColorStop(0,'#ff8a80');g.addColorStop(.55,'#e05a5a');g.addColorStop(1,'#a83232');
  x.fillStyle=g;x.beginPath();x.arc(64,70,42,0,Math.PI*2);x.fill();
  x.fillStyle='#4caf50';
  x.beginPath();x.moveTo(64,31);x.quadraticCurveTo(46,18,36,28);x.quadraticCurveTo(50,34,64,34);x.fill();
  x.beginPath();x.moveTo(64,31);x.quadraticCurveTo(82,18,92,28);x.quadraticCurveTo(78,34,64,34);x.fill();
  x.strokeStyle='#2e7d32';x.lineWidth=4;x.lineCap='round';
  x.beginPath();x.moveTo(64,32);x.quadraticCurveTo(63,21,69,15);x.stroke();
  x.strokeStyle='#1b1f29';x.lineWidth=3.8;
  x.beginPath();x.arc(50,62,6,Math.PI,0);x.stroke();
  x.beginPath();x.arc(78,62,6,Math.PI,0);x.stroke();
  x.fillStyle='rgba(255,180,180,.55)';
  x.beginPath();x.ellipse(41,72,6,3.5,0,0,Math.PI*2);x.fill();
  x.beginPath();x.ellipse(87,72,6,3.5,0,0,Math.PI*2);x.fill();
  x.fillStyle='#1b1f29';
  x.beginPath();x.arc(64,75,14,0,Math.PI);x.fill();
  x.fillStyle='#ff7675';
  x.beginPath();x.ellipse(64,83,8,4.5,0,0,Math.PI*2);x.fill();
  return c.toDataURL('image/png');
}
iconCache.tomato=makeTomatoIconData();

const HAPPY_TOMATO_SVG=`<svg class="pomo-hero" viewBox="0 0 140 140" xmlns="http://w3.org">
  <defs>
    <radialGradient id="tomBody" cx="38%" cy="32%" r="65%">
      <stop offset="0%" stop-color="#ff8a80"/>
      <stop offset="55%" stop-color="#e05a5a"/>
      <stop offset="100%" stop-color="#a83232"/>
    </radialGradient>
  </defs>
  <ellipse cx="70" cy="128" rx="36" ry="6" fill="rgba(0,0,0,.35)"/>
  <circle cx="70" cy="76" r="46" fill="url(#tomBody)"/>
  <ellipse cx="52" cy="54" rx="11" ry="6" transform="rotate(-28 52 54)" fill="rgba(255,255,255,.32)"/>
  <path d="M70 33 C66 20, 56 16, 48 20 C56 24, 62 28, 66 35 Z" fill="#4caf50"/>
  <path d="M70 33 C74 18, 86 14, 94 19 C85 23, 78 28, 74 35 Z" fill="#68b88e"/>
  <path d="M70 34 C58 28, 44 33, 40 42 C51 39, 61 38, 68 38 Z" fill="#388e3c"/>
  <path d="M70 34 C82 28, 96 33, 100 42 C89 39, 79 38, 72 38 Z" fill="#4caf50"/>
  <path d="M70 34 C69 24, 71 16, 75 11" stroke="#2e7d32" stroke-width="4" stroke-linecap="round" fill="none"/>
  <path d="M49 69 Q55 62 61 69" stroke="#1b1f29" stroke-width="3.5" stroke-linecap="round" fill="none"/>
  <path d="M79 69 Q85 62 91 69" stroke="#1b1f29" stroke-width="3.5" stroke-linecap="round" fill="none"/>
  <ellipse cx="45" cy="78" rx="6" ry="3.5" fill="rgba(255,180,180,.55)"/>
  <ellipse cx="95" cy="78" rx="6" ry="3.5" fill="rgba(255,180,180,.55)"/>
  <path d="M55 82 Q70 98 85 82 Z" fill="#1b1f29"/>
  <path d="M61 88 Q70 95 79 88 Q70 84 61 88 Z" fill="#ff7675"/>
</svg>`;

let favLink=document.querySelector("link[rel*='icon']");
if(!favLink){favLink=document.createElement('link');favLink.rel='icon';document.head.appendChild(favLink)}
favLink.type='image/png';favLink.href=iconCache.work;
let lastIconKey='work';
function setFavicon(mode){
  const k=iconCache[mode]?mode:'work';
  if(k!==lastIconKey){lastIconKey=k;favLink.href=iconCache[k]}
}

document.addEventListener('click',()=>{
  if('Notification'in window&&Notification.permission==='default')Notification.requestPermission();
},{once:true});

function closePomoNotification(){
  if(activePomoNotif){
    try{activePomoNotif.close()}catch(e){}
    activePomoNotif=null;
  }
}

function sendDesktopNotification(modeOrHits,title,body,tag='flow-anchor'){
  if(!('Notification'in window)||Notification.permission!=='granted')return;
  const icon=modeOrHits==='tomato'
    ?iconCache.tomato
    :(modeOrHits===1?iconCache.rest:modeOrHits===2?iconCache.warn:iconCache.crit);
  try{
    if(tag==='flow-pomo-done')closePomoNotification();
    const n=new Notification(title,{
      body,icon,badge:icon,tag,renotify:true,requireInteraction:true
    });
    if(tag==='flow-pomo-done')activePomoNotif=n;
    n.onclick=()=>{
      try{window.parent?.focus?.()}catch(e){}
      window.focus();
      n.close();
      if(activePomoNotif===n)activePomoNotif=null;
    };
    n.onclose=()=>{if(activePomoNotif===n)activePomoNotif=null};
  }catch(e){}
}

function ensureToastElement(){
  if(!toastEl){toastEl=document.createElement('div');toastEl.className='anc-toast lvl-1';document.body.appendChild(toastEl)}
  return toastEl;
}
function hideToast(){if(toastEl)toastEl.classList.remove('show')}
function hidePomoModal(){
  if(pomoModalEl)pomoModalEl.classList.remove('open');
  closePomoNotification();
}

function showPomoCompleteModal(completedRound,nextPhase){
  if(!pomoModalEl){
    pomoModalEl=document.createElement('div');
    pomoModalEl.className='pomo-modal-bg';
    pomoModalEl.addEventListener('click',e=>{if(e.target===pomoModalEl)hidePomoModal()});
    document.body.appendChild(pomoModalEl);
  }
  const restMin=Math.round(getPomoPhaseSec(nextPhase)/60);
  const isLong=nextPhase==='long';
  const title=isLong?'Отличная серия! Все 4 помидора готовы':'Помидор завершён! Время отдохнуть';
  const desc=isLong
    ?`Вы провели 4 фокуса подряд. Заслуженный длинный перерыв на ${restMin} мин.`
    :`Отличная работа! Сделайте паузу на ${restMin} мин, разомнитесь и выпейте воды.`;

  pomoModalEl.innerHTML=`<div class="pomo-modal">
    <button type="button" class="pomo-modal-close" data-pm="close">✕</button>
    ${HAPPY_TOMATO_SVG}
    <span class="pomo-modal-badge">🍅 Круг ${completedRound} из ${pomoTotalRounds} завершён</span>
    <div class="pomo-modal-title">${title}</div>
    <div class="pomo-modal-desc">${desc}</div>
    <div class="pomo-modal-acts">
      <button type="button" class="fw-btn-rest" data-pm="start-rest">☕ Отдых (${restMin} мин)</button>
      <button type="button" class="fw-btn-sec" data-pm="close">Позже</button>
    </div>
  </div>`;

  pomoModalEl.querySelectorAll('[data-pm="close"]').forEach(b=>b.onclick=hidePomoModal);
  pomoModalEl.querySelector('[data-pm="start-rest"]').onclick=()=>{hidePomoModal();startPomo()};
  pomoModalEl.classList.add('open');
  sendDesktopNotification('tomato','🍅 '+title,desc,'flow-pomo-done');
}
function fmtStep(sec){const m=Math.floor(sec/60),s=sec%60;return m===0?s+' сек.':(s?`${m} мин. ${s} сек.`:`${m} мин.`)}
function calcNextStep(baseSec,hitNum){return Math.max(60,Math.round(baseSec/Math.pow(2,hitNum)))}
function syncProgressionFromElapsed(baseSec,elSec){
  if(baseSec<=0||elSec<baseSec)return{hits:0,nextSec:baseSec};
  let hits=1,cursor=baseSec;
  while(true){
    const step=calcNextStep(baseSec,hits);
    if(cursor+step<=elSec){cursor+=step;hits++}else return{hits,nextSec:cursor+step};
  }
}

function showAnchorToast(hits,nextStepSec){
  const el=ensureToastElement(),lvl=hits===1?1:hits===2?2:3;
  const titles={1:'Стоп-кран: время сделать перерыв',2:'Второе напоминание — пора отдохнуть',3:'Пора завершить подход и выдохнуть'};
  const bodyTxt='Следующий сигнал через '+fmtStep(nextStepSec)+', если продолжите работу.';
  el.className='anc-toast lvl-'+lvl+' show';
  el.innerHTML='<div class="anc-top"><span class="anc-badge">⚓ Сигнал #'+hits+'</span><button type="button" class="anc-close" data-anc="close">✕</button></div>'+
    '<div class="anc-title">'+titles[lvl]+'</div><div class="anc-desc">Вы в потоке. '+bodyTxt+'</div>'+
    '<div class="anc-bar"><button type="button" class="anc-btn prim" data-anc="rest">☕ Начать отдых</button><button type="button" class="anc-btn sec" data-anc="skip">Ещё поработаю</button></div>';
  el.querySelector('[data-anc="close"]').onclick=hideToast;
  el.querySelector('[data-anc="skip"]').onclick=hideToast;
  el.querySelector('[data-anc="rest"]').onclick=()=>{hideToast();finishToRest()};
  sendDesktopNotification(hits,'⚓ '+titles[lvl],bodyTxt);
}

function getPomoPhaseSec(phase=pomoPhase){
  const pr=POMO_PRESETS[pomoPreset]||POMO_PRESETS['25-5-15'];
  return phase==='work'?pr.work:phase==='long'?pr.long:pr.short;
}

function updateTabAndProgression(){
  if(timerMode==='pomodoro'){
    hitCount=0;nextTriggerSec=0;hideToast();
    const isRestPhase=pomoPhase!=='work';
    const titleText=state==='running'
      ?`${formatTime(pomoRemainingMs)} — ${isRestPhase?'Перерыв':'Помидоро'}`
      :'Flow Workplace';
    if(titleText!==lastTitle){document.title=titleText;lastTitle=titleText}
    setFavicon(isRestPhase?'rest':'crit');
    return;
  }

  const elSec=Math.floor(elapsedMs/1000);
  if(state!==lastAnchorState){
    if(state==='idle'||state==='rest'){hitCount=0;nextTriggerSec=0;hideToast()}
    else if(state==='work'){
      lastBaseSec=stopKranSec;
      const synced=syncProgressionFromElapsed(stopKranSec,elSec);
      hitCount=synced.hits;nextTriggerSec=synced.nextSec;
      if(hitCount>0){lastStopKranMilestone=hitCount;setOvertimeUI(hitCount,elSec)}
    }
    lastAnchorState=state;
  }
  if(stopKranSec!==lastBaseSec){
    lastBaseSec=stopKranSec;
    if(stopKranSec<=0){hitCount=0;nextTriggerSec=0;hideToast();lastStopKranMilestone=0;setOvertimeUI(0,0)}
    else if(state==='work'||state==='paused'){
      const synced=syncProgressionFromElapsed(stopKranSec,elSec);
      hitCount=synced.hits;nextTriggerSec=synced.nextSec;lastStopKranMilestone=hitCount;
      setOvertimeUI(hitCount,hitCount>0?elSec:0);
      if(hitCount===0)hideToast();
    }
  }
  if(state==='work'&&stopKranSec>0&&nextTriggerSec>0&&elSec>=nextTriggerSec){
    hitCount++;const step=calcNextStep(stopKranSec,hitCount);nextTriggerSec=elSec+step;
    lastStopKranMilestone=hitCount;setOvertimeUI(hitCount,elSec);playSignal();
    triggerVibe(hitCount===1?[180,100,180]:[220,100,220,100,220]);
    saveSessionState();showAnchorToast(hitCount,step);
  }
  const titleText=state==='rest'?`${formatTime(targetRestMs)} — Отдых`:state==='work'?`${formatTime(elapsedMs)} — Поток`:'Flow Workplace';
  if(titleText!==lastTitle){document.title=titleText;lastTitle=titleText}
  setFavicon(state==='rest'?'rest':hitCount>=3?'crit':hitCount===2?'warn':'work');
}

function triggerVibe(pat){try{if('vibrate'in navigator)navigator.vibrate(pat)}catch(e){}}
function formatTime(ms){
  const s=Math.max(0,Math.floor(ms/1000)),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;
  const mm=String(m).padStart(2,'0'),ss=String(sec).padStart(2,'0');
  return h>0?`${h}:${mm}:${ss}`:`${mm}:${ss}`;
}
function setDisplayText(t){
  if(!dom.display||!dom.displaySvg)return;
  dom.display.textContent=t;
  const w=t.length>5;
  if(w!==isWideDigits){isWideDigits=w;dom.displaySvg.setAttribute('viewBox',w?'0 0 335 96':'0 0 278 96');dom.display.setAttribute('x',w?'167.5':'139')}
}
function renderSliderTrack(el,pct,c){
  if(el)el.style.setProperty('--track-bg',`linear-gradient(to right,${c} 0%,${c} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
}
function parseDurationSec(str){
  if(typeof str!=='string')return 0;
  const p=str.split(':').map(Number);
  return p.length===2&&!isNaN(p[0])&&!isNaN(p[1])?p[0]*60+p[1]:0;
}
function formatSpan(sec){
  if(sec<=0)return'0 мин';
  const h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60);
  return h>0?h+' ч'+(m>0?' '+m+' мин':''):(m>0?m+' мин':sec+' сек');
}
function resetRestConfirm(){clearTimeout(restConfirmTimer);restConfirmTimer=null;restConfirmArmed=false}
function resetLogClearConfirm(){clearTimeout(logClearTimer);logClearTimer=null;logClearArmed=false}
function clearHoldTimer(){clearTimeout(holdTimer);holdTimer=null}
function resetArmedRow(){clearHoldTimer();clearTimeout(rowArmTimer);rowArmTimer=null;armedRowIdx=-1}

function renderLog(){
  if(!dom.log)return;
  if(!sessions.length){
    resetLogClearConfirm();resetArmedRow();
    dom.log.innerHTML='<div class="fw-t-lempty"><div>Завершённые циклы появятся здесь</div><div class="fw-t-ltip">Удерживайте строку для удаления</div></div>';
    return;
  }
  const totW=sessions.reduce((a,s)=>a+(typeof s.workSec==='number'?s.workSec:parseDurationSec(s.work)),0);
  const totR=sessions.reduce((a,s)=>a+(typeof s.restSec==='number'?s.restSec:parseDurationSec(s.rest)),0);
  dom.log.innerHTML=`<div class="fw-t-lhdr"><div class="fw-t-lstats">`+
    `<span>Циклов: <span class="st-c">${sessions.length}</span></span>`+
    `<span>· Поток: <span class="st-w">${formatSpan(totW)}</span></span>`+
    `<span>· Отдых: <span class="st-r">${formatSpan(totR)}</span></span>`+
    `</div><button type="button" class="fw-t-mini ${logClearArmed?'warn':''}" data-log-act="clear">${logClearArmed?'Точно?':'Очистить'}</button></div>`+
    `<div class="fw-t-llist">`+sessions.map((s,i)=>{
      const a=i===armedRowIdx,badge=s.mode==='pomodoro'?'🍅 ':'',r=a?`<button type="button" class="fw-t-mini del" data-del-row="${i}">Удалить</button>`:`<span>${badge}Поток: ${s.work} → Отдых: ${s.rest}</span>`;
      return`<div class="fw-t-litem${a?' armed':''}" data-row-idx="${i}"><span>Цикл #${sessions.length-i}</span>${r}</div>`;
    }).join('')+`<div class="fw-t-ltip">Удерживайте строку для удаления</div></div>`;

  const clearBtn=dom.log.querySelector('[data-log-act="clear"]');
  if(clearBtn)clearBtn.onclick=()=>{
    resetArmedRow();
    if(!logClearArmed){
      logClearArmed=true;renderLog();clearTimeout(logClearTimer);
      logClearTimer=setTimeout(()=>{logClearArmed=false;if(sessions.length)renderLog()},3000);
      return;
    }
    resetLogClearConfirm();sessions=[];renderLog();saveSessionState();
  };
  const listEl=dom.log.querySelector('.fw-t-llist');
  if(listEl)listEl.addEventListener('scroll',clearHoldTimer);
  dom.log.querySelectorAll('[data-del-row]').forEach(btn=>{
    btn.onclick=e=>{e.stopPropagation();const idx=Number(btn.dataset.delRow);resetArmedRow();sessions.splice(idx,1);renderLog();saveSessionState()};
  });
  dom.log.querySelectorAll('[data-row-idx]').forEach(row=>{
    const i=Number(row.dataset.rowIdx);
    row.addEventListener('pointerdown',e=>{
      if(e.target.closest('button')||i===armedRowIdx)return;
      clearHoldTimer();holdStartX=e.clientX;holdStartY=e.clientY;
      holdTimer=setTimeout(()=>{
        holdTimer=null;resetLogClearConfirm();armedRowIdx=i;triggerVibe(45);renderLog();
        clearTimeout(rowArmTimer);rowArmTimer=setTimeout(()=>{if(armedRowIdx===i){armedRowIdx=-1;renderLog()}},3500);
      },550);
    });
    row.addEventListener('pointermove',e=>{if(holdTimer&&(Math.abs(e.clientX-holdStartX)>10||Math.abs(e.clientY-holdStartY)>10))clearHoldTimer()});
    row.addEventListener('pointerup',clearHoldTimer);
    row.addEventListener('pointercancel',clearHoldTimer);
    row.addEventListener('contextmenu',e=>e.preventDefault());
  });
}
function wakeAudio(){
  clearTimeout(audioSleepTimer);
  if(!audioCtx){
    const C=window.AudioContext||window.webkitAudioContext;if(!C)return;
    audioCtx=new C();
    bgBusNode=audioCtx.createGain();bgBusNode.gain.setValueAtTime(.85,audioCtx.currentTime);bgBusNode.connect(audioCtx.destination);
    signalLimiterNode=audioCtx.createDynamicsCompressor();
    signalLimiterNode.threshold.setValueAtTime(-6,audioCtx.currentTime);signalLimiterNode.knee.setValueAtTime(3,audioCtx.currentTime);
    signalLimiterNode.ratio.setValueAtTime(20,audioCtx.currentTime);signalLimiterNode.attack.setValueAtTime(.002,audioCtx.currentTime);
    signalLimiterNode.release.setValueAtTime(.12,audioCtx.currentTime);
    signalBusNode=audioCtx.createGain();signalBusNode.gain.setValueAtTime(2.6,audioCtx.currentTime);
    signalBusNode.connect(signalLimiterNode);signalLimiterNode.connect(audioCtx.destination);
  }
  if(audioCtx.state==='suspended')audioCtx.resume().catch(()=>{});
}

function scheduleAudioSleep(d=1500){
  clearTimeout(audioSleepTimer);
  audioSleepTimer=setTimeout(()=>{
    if(state==='idle'&&!activeBg&&!closingSessions.size&&!manualSignalNodes.length&&!scheduledSignalNodes.length&&audioCtx&&audioCtx.state==='running')audioCtx.suspend().catch(()=>{});
  },d);
}

function ensureNoiseWorklet(){
  if(workletLoaded)return Promise.resolve(true);
  if(workletLoadPromise)return workletLoadPromise;
  if(!audioCtx||!audioCtx.audioWorklet)return Promise.resolve(false);
  const code='class FlowNoiseProcessor extends AudioWorkletProcessor{constructor(o){super();this.mode=(o.processorOptions&&o.processorOptions.mode)||"brown";this.last=0;this.b0=this.b1=this.b2=this.b3=this.b4=this.b5=this.b6=0;this.alive=true;this.port.onmessage=e=>{if(e.data==="stop")this.alive=false}}process(i,o){if(!this.alive)return false;const out=o[0][0];if(!out)return true;if(this.mode==="brown"){for(let k=0;k<out.length;k++){const w=Math.random()*2-1;this.last=(this.last+.035*w)/1.035;out[k]=this.last*2.4+w*.025}}else{for(let k=0;k<out.length;k++){const w=Math.random()*2-1;this.b0=.99886*this.b0+w*.0555179;this.b1=.99332*this.b1+w*.0750759;this.b2=.969*this.b2+w*.153852;this.b3=.8665*this.b3+w*.3104856;this.b4=.55*this.b4+w*.5329522;this.b5=-.7616*this.b5-w*.016898;out[k]=(this.b0+this.b1+this.b2+this.b3+this.b4+this.b5+this.b6+w*.5362)*.07;this.b6=w*.115926}}return true}}registerProcessor("flow-noise-processor",FlowNoiseProcessor);';
  const u=URL.createObjectURL(new Blob([code],{type:'application/javascript'}));
  workletLoadPromise=audioCtx.audioWorklet.addModule(u).then(()=>{URL.revokeObjectURL(u);workletLoaded=true;return true}).catch(()=>{URL.revokeObjectURL(u);workletLoadPromise=null;return false});
  return workletLoadPromise;
}

function createFallbackStreamNode(type){
  const p=audioCtx.createScriptProcessor(4096,0,1);
  if(type==='brown'){
    let l=0;p.onaudioprocess=e=>{const o=e.outputBuffer.getChannelData(0);for(let i=0;i<o.length;i++){const w=Math.random()*2-1;l=(l+.035*w)/1.035;o[i]=l*2.4+w*.025}};
  }else{
    let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0;
    p.onaudioprocess=e=>{const o=e.outputBuffer.getChannelData(0);for(let i=0;i<o.length;i++){const w=Math.random()*2-1;b0=.99886*b0+w*.0555179;b1=.99332*b1+w*.0750759;b2=.969*b2+w*.153852;b3=.8665*b3+w*.3104856;b4=.55*b4+w*.5329522;b5=-.7616*b5-w*.016898;o[i]=(b0+b1+b2+b3+b4+b5+b6+w*.5362)*.07;b6=w*.115926}};
  }
  return p;
}

function nextWaveLevel(cur,step=.35){
  let n=Math.random();
  if(Math.abs(n-cur)<step)n=cur>=.5?Math.random()*Math.max(0,cur-step):Math.min(1,cur+step)+Math.random()*(1-Math.min(1,cur+step));
  return n;
}
function scheduleWaveEnvelope(s){
  if(!s||s.stopping||!audioCtx||!s.waveGain)return;
  const now=audioCtx.currentTime;if(s.waveEndTime&&s.waveEndTime-now>900)return;
  const g=s.waveGain.gain;let t,cur;
  if(s.waveEndTime&&s.waveEndTime>now){t=s.waveEndTime;cur=s.waveLastLevel}else{g.cancelScheduledValues(now);t=now;cur=s.waveLastLevel}
  const horizon=now+2700;
  while(t<horizon){
    const dur=15+Math.random()*75,nxt=nextWaveLevel(cur,.35),steps=Math.max(8,Math.ceil(dur*2)),curve=new Float32Array(steps+1);
    for(let i=0;i<=steps;i++){const u=i/steps,ease=.5-.5*Math.cos(Math.PI*u),lv=cur+(nxt-cur)*ease;curve[i]=Math.max(.00001,lv*lv)}
    g.setValueCurveAtTime(curve,t,dur);t+=dur;cur=nxt;
  }
  s.waveEndTime=t;s.waveLastLevel=cur;
}

function destroyBgSession(s){
  clearTimeout(s.stopTimer);closingSessions.delete(s);
  if(s.streamNode){try{s.streamNode.port.postMessage('stop')}catch(e){}try{s.streamNode.onaudioprocess=null}catch(e){}try{s.streamNode.disconnect()}catch(e){}}
  s.nodes.forEach(n=>{try{n.stop()}catch(e){}try{n.disconnect()}catch(e){}});
  [s.waveGain,s.userGain,s.fadeGain].forEach(g=>{if(g)try{g.disconnect()}catch(e){}});
  scheduleAudioSleep(1500);
}
function stopBackgroundSound(f=.45){
  clearTimeout(previewTimer);previewTimer=null;closingSessions.forEach(destroyBgSession);
  if(!activeBg){scheduleAudioSleep(1500);return}
  const s=activeBg;activeBg=null;s.stopping=true;closingSessions.add(s);
  if(audioCtx&&s.fadeGain){
    const now=audioCtx.currentTime,d=Math.max(.12,f);
    s.fadeGain.gain.cancelScheduledValues(now);s.fadeGain.gain.setValueAtTime(s.fadeGain.gain.value,now);
    s.fadeGain.gain.linearRampToValueAtTime(.00001,now+d);s.stopTimer=setTimeout(()=>destroyBgSession(s),(d+.05)*1000);
  }else destroyBgSession(s);
}
async function startBackgroundSound(type,f=.6){
  stopBackgroundSound(.25);if(type==='none'){scheduleAudioSleep(1500);return}
  wakeAudio();if(!audioCtx)return;
  const now=audioCtx.currentTime,base=BG_BASE_GAIN[type]||0,wg=audioCtx.createGain(),ug=audioCtx.createGain(),fg=audioCtx.createGain(),iw=.8+Math.random()*.2;
  wg.gain.setValueAtTime(iw*iw,now);ug.gain.setValueAtTime(Math.max(.00001,base*maxNoiseVolume),now);
  fg.gain.setValueAtTime(.00001,now);fg.gain.linearRampToValueAtTime(1,now+Math.max(.2,f));
  wg.connect(ug);ug.connect(fg);fg.connect(bgBusNode);
  const s={type,waveGain:wg,userGain:ug,fadeGain:fg,streamNode:null,nodes:[],stopping:false,waveEndTime:0,waveLastLevel:iw,stopTimer:null};
  activeBg=s;scheduleWaveEnvelope(s);
  if(type==='brown'||type==='rain'){
    const ok=await ensureNoiseWorklet();if(activeBg!==s||s.stopping){destroyBgSession(s);return}
    const sn=ok?new AudioWorkletNode(audioCtx,'flow-noise-processor',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{mode:type}}):createFallbackStreamNode(type);
    const hp=audioCtx.createBiquadFilter(),lp=audioCtx.createBiquadFilter();
    hp.type='highpass';hp.frequency.setValueAtTime(type==='rain'?260:140,audioCtx.currentTime);
    lp.type='lowpass';lp.frequency.setValueAtTime(type==='rain'?2400:950,audioCtx.currentTime);
    sn.connect(hp);hp.connect(lp);lp.connect(wg);s.streamNode=sn;s.nodes.push(hp,lp);
  }else if(type==='drone'){
    [261.63,392,523.25].forEach(fr=>{const o=audioCtx.createOscillator();o.type='sine';o.frequency.setValueAtTime(fr,now);o.connect(wg);o.start(now);s.nodes.push(o)});
  }
}

function stopSignalNodeList(list){
  list.forEach(({osc,gain})=>{
    try{osc.onended=null}catch(e){}
    try{
      if(audioCtx){const now=audioCtx.currentTime;gain.gain.cancelScheduledValues(now);gain.gain.setValueAtTime(Math.max(.00001,gain.gain.value),now);gain.gain.linearRampToValueAtTime(.000001,now+.03);osc.stop(now+.04)}
      else osc.stop();
    }catch(e){}
    setTimeout(()=>{try{osc.disconnect()}catch(e){}try{gain.disconnect()}catch(e){}},60);
  });
}
function clearManualSignal(){if(manualSignalNodes.length){stopSignalNodeList(manualSignalNodes);manualSignalNodes=[]}}
function clearScheduledSignal(){if(scheduledSignalNodes.length){stopSignalNodeList(scheduledSignalNodes);scheduledSignalNodes=[]}scheduledDeadlineMs=0}

function isWorkRunning(){
  return timerMode==='pomodoro'?(state==='running'&&pomoPhase==='work'):state==='work';
}

function playSignal(delaySec=0,sched=false){
  if(!sched&&previewTimer&&!isWorkRunning())stopBackgroundSound(.2);
  sched?clearScheduledSignal():clearManualSignal();
  if(signalVolume<=0)return;
  if(delaySec<=.05){
    window.FlowWorkspace?.emit('media:duck',{hold:2200});
    window.FlowMedia?.duck?.(2200);
  }
  wakeAudio();if(!audioCtx)return;
  const bt=audioCtx.currentTime+Math.max(0,delaySec),sc=signalVolume*signalVolume,cr=[];
  const trig=(fr,tp,off,amp,att,dur)=>{
    const o=audioCtx.createOscillator(),g=audioCtx.createGain(),t=bt+off,a=Math.max(.05,att),re=t+dur;
    o.type=tp;o.frequency.setValueAtTime(fr,t);
    g.gain.setValueAtTime(.00001,t);g.gain.linearRampToValueAtTime(Math.max(.0001,amp*sc),t+a);
    g.gain.exponentialRampToValueAtTime(.0001,re);g.gain.linearRampToValueAtTime(.000001,re+.04);
    o.connect(g);g.connect(signalBusNode);const en={osc:o,gain:g};cr.push(en);
    o.onended=()=>{
      if(sched)scheduledSignalNodes=scheduledSignalNodes.filter(x=>x!==en);else manualSignalNodes=manualSignalNodes.filter(x=>x!==en);
      try{o.disconnect()}catch(e){}try{g.disconnect()}catch(e){}
      if(state==='idle'&&!manualSignalNodes.length&&!scheduledSignalNodes.length&&!activeBg)scheduleAudioSleep(1500);
    };
    o.start(t);o.stop(re+.06);
  };
  if(currentSignal==='gong')[220,277.18,329.63,440].forEach((f,i)=>trig(f,'sine',i*.14,.24,.08,2.8));
  else if(currentSignal==='bowl')[[174,.42,5],[175.4,.28,4.8],[478.5,.18,3.4],[922,.08,2]].forEach(([f,a,d])=>trig(f,'sine',0,a,.18,d));
  else if(currentSignal==='chime')[659.25,783.99,987.77,1318.5].forEach((f,i)=>trig(f,'sine',i*.2,.28,.05,1.6));
  else if(currentSignal==='pulse')[0,.36,.72].forEach(o=>trig(440,'sine',o,.38,.05,.32));
  if(sched){scheduledSignalNodes=cr;scheduledDeadlineMs=Date.now()+Math.max(0,delaySec)*1000}else manualSignalNodes=cr;
}
function reschedulePendingSignal(){
  if(timerMode==='pomodoro'){
    if(state==='running'){const rem=Math.max(0,pomoEndAt-Date.now());if(rem>150)playSignal(rem/1000,true)}
  }else{
    if(state==='rest'){const rem=Math.max(0,restEndAt-Date.now());if(rem>150)playSignal(rem/1000,true)}
    else if(state==='work')clearScheduledSignal();
  }
}

function startTicker(){if(!tickInterval)tickInterval=setInterval(tick,500)}
function stopTicker(){if(tickInterval){clearInterval(tickInterval);tickInterval=null}}
async function setWakeLock(a){
  try{
    if(a&&'wakeLock'in navigator&&!wakeLock){wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>wakeLock=null)}
    else if(!a&&wakeLock){wakeLock.release();wakeLock=null}
  }catch(e){}
}

function setOvertimeUI(m=0,p=0){
  if(cardEl)cardEl.classList.remove('overtime-1','overtime-2','overtime-3');
  if(!dom.hint||!dom.mode)return;
  dom.hint.classList.remove('visible','warn-1','warn-2','warn-3');
  if(timerMode==='pomodoro')return;
  if(m>0){
    const l=Math.min(3,m);if(cardEl)cardEl.classList.add('overtime-'+l);
    dom.hint.classList.add('visible','warn-'+l);
    if(p>0)dom.hint.textContent='Пора сделать выдох — прошло '+Math.floor(p/60)+' мин';
    dom.mode.textContent='Пора сделать выдох';dom.mode.className='fw-t-mode warn-'+l;
  }else if(state==='work'){dom.mode.textContent='В потоке (темп 85%)';dom.mode.className='fw-t-mode work'}
}

function syncModeUI(){
  if(dom.swFlow)dom.swFlow.classList.toggle('active',timerMode==='flow');
  if(dom.swPomo)dom.swPomo.classList.toggle('pomo-active',timerMode==='pomodoro');
  if(dom.flowSets)dom.flowSets.style.display=timerMode==='flow'?'':'none';
  if(dom.pomoSets)dom.pomoSets.style.display=timerMode==='pomodoro'?'':'none';
  if(dom.pomoRound){
    dom.pomoRound.style.display=timerMode==='pomodoro'?'inline-block':'none';
    dom.pomoRound.textContent=`🍅 ${pomoRound}/${pomoTotalRounds}`;
  }
  if(dom.pomoRstTop){
    dom.pomoRstTop.style.display=timerMode==='pomodoro'?'inline-block':'none';
  }
}
function renderControls(){
  if(!dom.dispWrap||!dom.mode||!dom.ctrls)return;
  syncModeUI();
  setOvertimeUI(0);

  if(timerMode==='pomodoro'){
    const isRest=pomoPhase!=='work';
    dom.dispWrap.classList.toggle('rest-glow',isRest);
    dom.dispWrap.classList.toggle('pomo-glow',!isRest);
    const phaseLabel=pomoPhase==='work'?'Фокус Помидоро':pomoPhase==='long'?'Длинный перерыв':'Короткий перерыв';
    dom.mode.textContent=state==='paused'?`${phaseLabel} · Пауза`:phaseLabel;
    dom.mode.className='fw-t-mode '+(isRest?'rest':'pomo');

    if(state==='idle'){
      const btnCls=isRest?'fw-btn-rest':'fw-btn-pomo';
      const btnTxt=isRest?'Начать перерыв':'Старт Помидоро';
      dom.ctrls.innerHTML=`<button type="button" class="${btnCls}" data-act="pomo-start">${btnTxt}</button>`+
        (isRest?'<button type="button" class="fw-btn-sec" data-act="pomo-skip">Пропустить</button>':'');
      dom.ctrls.querySelector('[data-act="pomo-start"]').onclick=startPomo;
      const sk=dom.ctrls.querySelector('[data-act="pomo-skip"]');
      if(sk)sk.onclick=skipPomoPhase;
    }else if(state==='running'){
      dom.ctrls.innerHTML='<button type="button" class="fw-btn-sec" data-act="pomo-pause">Пауза</button>'+
        '<button type="button" class="fw-btn-sec" data-act="pomo-skip">Завершить шаг</button>';
      dom.ctrls.querySelector('[data-act="pomo-pause"]').onclick=pausePomo;
      dom.ctrls.querySelector('[data-act="pomo-skip"]').onclick=skipPomoPhase;
    }else if(state==='paused'){
      const btnCls=isRest?'fw-btn-rest':'fw-btn-pomo';
      dom.ctrls.innerHTML=`<button type="button" class="${btnCls}" data-act="pomo-resume">Продолжить</button>`+
        '<button type="button" class="fw-btn-sec" data-act="pomo-reset">Сброс</button>';
      dom.ctrls.querySelector('[data-act="pomo-resume"]').onclick=resumePomo;
      dom.ctrls.querySelector('[data-act="pomo-reset"]').onclick=resetPomo;
    }
    return;
  }

  dom.dispWrap.classList.remove('pomo-glow');
  dom.dispWrap.classList.toggle('rest-glow',state==='rest');
  if(state==='idle'){
    dom.mode.textContent='Готов к потоку';dom.mode.className='fw-t-mode';
    dom.ctrls.innerHTML='<button type="button" class="fw-btn-prim" data-act="start">Начать поток</button>';
    dom.ctrls.querySelector('[data-act="start"]').onclick=startWork;
  }else if(state==='work'){
    if(!lastStopKranMilestone){dom.mode.textContent='В потоке (темп 85%)';dom.mode.className='fw-t-mode work'}
    dom.ctrls.innerHTML='<button type="button" class="fw-btn-sec" data-act="pause">Пауза</button><button type="button" class="fw-btn-rest" data-act="rest">Выдох и отдых</button>';
    dom.ctrls.querySelector('[data-act="pause"]').onclick=pauseWork;
    dom.ctrls.querySelector('[data-act="rest"]').onclick=finishToRest;
  }else if(state==='paused'){
    dom.mode.textContent='Пауза';dom.mode.className='fw-t-mode';
    dom.ctrls.innerHTML='<button type="button" class="fw-btn-prim" data-act="resume">Продолжить</button><button type="button" class="fw-btn-rest" data-act="rest">К отдыху</button>';
    dom.ctrls.querySelector('[data-act="resume"]').onclick=resumeWork;
    dom.ctrls.querySelector('[data-act="rest"]').onclick=finishToRest;
  }else if(state==='rest'){
    dom.mode.textContent='Восстановление';dom.mode.className='fw-t-mode rest';
    dom.ctrls.innerHTML=restConfirmArmed?'<button type="button" class="fw-btn-warn" data-act="end-rest">Точно завершить?</button>':'<button type="button" class="fw-btn-prim" data-act="end-rest">Завершить отдых</button>';
    dom.ctrls.querySelector('[data-act="end-rest"]').onclick=endRest;
  }
}

function advancePomoPhase(recordSession=true){
  stopTicker();clearScheduledSignal();setWakeLock(false);stopBackgroundSound(.45);
  const wasWork=pomoPhase==='work';
  const completedRound=pomoRound;
  let nextPhase='work';

  if(wasWork){
    nextPhase=pomoRound>=pomoTotalRounds?'long':'short';
    if(recordSession){
      const wSec=pomoWorkStartedSec||getPomoPhaseSec('work');
      const rSec=getPomoPhaseSec(nextPhase);
      sessions.unshift({work:formatTime(wSec*1000),rest:formatTime(rSec*1000),workSec:wSec,restSec:rSec,mode:'pomodoro'});
      if(sessions.length>50)sessions.length=50;
      renderLog();
    }
    pomoPhase=nextPhase;
  }else{
    pomoRound=pomoPhase==='long'?1:Math.min(pomoTotalRounds,pomoRound+1);
    pomoPhase='work';
  }
  state='idle';
  pomoEndAt=0;
  pomoRemainingMs=getPomoPhaseSec(pomoPhase)*1000;
  lastRenderedSec=-1;
  setDisplayText(formatTime(pomoRemainingMs));
  renderControls();saveSessionState();updateTabAndProgression();
  scheduleAudioSleep(2500);

  if(wasWork&&recordSession){
    showPomoCompleteModal(completedRound,nextPhase);
  }
}

function startPomo(){
  if(state==='running')return;
  hidePomoModal();
  pendingResumeAudio=false;setWakeLock(true);wakeAudio();
  clearScheduledSignal();clearManualSignal();
  if(pomoRemainingMs<=0)pomoRemainingMs=getPomoPhaseSec(pomoPhase)*1000;
  if(pomoPhase==='work')pomoWorkStartedSec=Math.round(pomoRemainingMs/1000);
  pomoEndAt=Date.now()+pomoRemainingMs;
  state='running';lastRenderedSec=-1;
  if(pomoPhase==='work')startBackgroundSound(currentNoise,.6);
  else stopBackgroundSound(.35);
  playSignal(pomoRemainingMs/1000,true);
  startTicker();setDisplayText(formatTime(pomoRemainingMs));renderControls();saveSessionState();updateTabAndProgression();
}

function pausePomo(){
  pendingResumeAudio=false;
  if(state==='running')pomoRemainingMs=Math.max(0,pomoEndAt-Date.now());
  state='paused';stopTicker();clearScheduledSignal();clearManualSignal();setWakeLock(false);stopBackgroundSound(.45);
  renderControls();saveSessionState();updateTabAndProgression();
}

function resumePomo(){
  startPomo();
}

function skipPomoPhase(){
  hidePomoModal();
  pendingResumeAudio=false;clearScheduledSignal();clearManualSignal();
  advancePomoPhase(false);
}

function resetPomo(){
  hidePomoModal();
  pendingResumeAudio=false;stopTicker();clearScheduledSignal();clearManualSignal();setWakeLock(false);stopBackgroundSound(.45);
  state='idle';pomoPhase='work';pomoRound=1;pomoEndAt=0;
  pomoRemainingMs=getPomoPhaseSec('work')*1000;
  lastRenderedSec=-1;setDisplayText(formatTime(pomoRemainingMs));
  renderControls();saveSessionState();updateTabAndProgression();scheduleAudioSleep(1500);
}

function switchTimerMode(nextMode){
  if(nextMode===timerMode)return;
  hidePomoModal();
  if(timerMode==='pomodoro'){
    stopTicker();clearScheduledSignal();clearManualSignal();setWakeLock(false);stopBackgroundSound(.35);
  }else{
    stopAll(false);
  }
  timerMode=nextMode;
  state='idle';elapsedMs=0;targetRestMs=0;workStartAt=0;restEndAt=0;lastStopKranMilestone=0;
  pomoPhase='work';pomoRound=1;pomoEndAt=0;pomoRemainingMs=getPomoPhaseSec('work')*1000;
  lastRenderedSec=-1;
  setDisplayText(timerMode==='pomodoro'?formatTime(pomoRemainingMs):'00:00');
  renderControls();savePrefs();saveSessionState();updateTabAndProgression();
}

function setPomoPreset(key,silent=false){
  if(!POMO_PRESETS[key])return;
  pomoPreset=key;
  if(dom.container)Object.keys(POMO_PRESETS).forEach(k=>dom.container.querySelector('[data-pomo-pr="'+k+'"]')?.classList.toggle('pomo-active',k===key));
  if(timerMode==='pomodoro'&&state==='idle'){
    pomoRemainingMs=getPomoPhaseSec(pomoPhase)*1000;
    setDisplayText(formatTime(pomoRemainingMs));
  }
  if(!silent){savePrefs();saveSessionState()}
}

function tick(){
  const now=Date.now(),vis=document.visibilityState==='visible';
  if(timerMode==='pomodoro'){
    if(state==='running'){
      if(pomoPhase==='work'&&activeBg)scheduleWaveEnvelope(activeBg);
      pomoRemainingMs=Math.max(0,pomoEndAt-now);
      const sec=Math.max(0,Math.ceil(pomoRemainingMs/1000));
      if(sec!==lastRenderedSec){lastRenderedSec=sec;if(sec%5===0)saveSessionState();if(vis)setDisplayText(formatTime(pomoRemainingMs))}
      if(pomoRemainingMs<=0){
        const ok=scheduledDeadlineMs>0&&Math.abs(now-scheduledDeadlineMs)<1200;
        triggerVibe([260,120,260,120,380]);if(!ok){clearScheduledSignal();playSignal()}
        advancePomoPhase(true);
        return;
      }
    }
    updateTabAndProgression();
    return;
  }

  if(state==='work'){
    if(activeBg)scheduleWaveEnvelope(activeBg);
    elapsedMs=Math.max(0,now-workStartAt);
    const sec=Math.floor(elapsedMs/1000);
    if(sec!==lastRenderedSec){lastRenderedSec=sec;if(sec%5===0)saveSessionState();if(vis)setDisplayText(formatTime(elapsedMs))}
  }else if(state==='rest'){
    targetRestMs=Math.max(0,restEndAt-now);
    const sec=Math.max(0,Math.ceil(targetRestMs/1000));
    if(sec!==lastRenderedSec){lastRenderedSec=sec;if(sec%5===0)saveSessionState();if(vis)setDisplayText(formatTime(targetRestMs))}
    if(targetRestMs<=0){
      const ok=scheduledDeadlineMs>0&&Math.abs(now-scheduledDeadlineMs)<1200;
      triggerVibe([260,120,260,120,380]);if(!ok){clearScheduledSignal();playSignal()}
      stopAll(true);
    }
  }
  updateTabAndProgression();
}
function startWork(){
  if(state==='work')return;
  pendingResumeAudio=false;resetRestConfirm();setWakeLock(true);wakeAudio();
  clearScheduledSignal();clearManualSignal();
  elapsedMs=0;workStartAt=Date.now();lastRenderedSec=0;lastStopKranMilestone=0;state='work';
  startTicker();startBackgroundSound(currentNoise,.6);setDisplayText('00:00');renderControls();saveSessionState();updateTabAndProgression();
}
function pauseWork(){
  pendingResumeAudio=false;if(state==='work')elapsedMs=Math.max(0,Date.now()-workStartAt);
  state='paused';stopTicker();clearScheduledSignal();clearManualSignal();setWakeLock(false);stopBackgroundSound(.45);renderControls();saveSessionState();updateTabAndProgression();
}
function resumeWork(){
  pendingResumeAudio=false;setWakeLock(true);wakeAudio();workStartAt=Date.now()-elapsedMs;
  state='work';startTicker();startBackgroundSound(currentNoise,.6);renderControls();saveSessionState();updateTabAndProgression();
}
function finishToRest(){
  pendingResumeAudio=false;resetRestConfirm();resetLogClearConfirm();resetArmedRow();hideToast();
  setWakeLock(true);wakeAudio();stopBackgroundSound(.45);
  if(state==='work')elapsedMs=Math.max(0,Date.now()-workStartAt);
  const ws=Math.max(0,Math.floor(elapsedMs/1000)),wt=formatTime(elapsedMs);
  targetRestMs=Math.max(10000,Math.round(elapsedMs/ratio));restEndAt=Date.now()+targetRestMs;
  const rs=Math.max(0,Math.floor(targetRestMs/1000)),rt=formatTime(targetRestMs);
  sessions.unshift({work:wt,rest:rt,workSec:ws,restSec:rs,mode:'flow'});if(sessions.length>50)sessions.length=50;
  renderLog();state='rest';lastRenderedSec=Math.ceil(targetRestMs/1000);
  playSignal(targetRestMs/1000,true);startTicker();setDisplayText(rt);renderControls();saveSessionState();updateTabAndProgression();
}
function endRest(){
  if(!restConfirmArmed){
    restConfirmArmed=true;renderControls();clearTimeout(restConfirmTimer);
    restConfirmTimer=setTimeout(()=>{restConfirmArmed=false;if(state==='rest')renderControls()},3000);
    return;
  }
  resetRestConfirm();clearScheduledSignal();triggerVibe([140,80,140]);stopAll(true);playSignal();
}
function stopAll(keep=false){
  pendingResumeAudio=false;resetRestConfirm();stopTicker();clearManualSignal();if(!keep)clearScheduledSignal();hideToast();
  state='idle';elapsedMs=0;targetRestMs=0;workStartAt=0;restEndAt=0;lastStopKranMilestone=0;
  setWakeLock(false);stopBackgroundSound(.45);setDisplayText('00:00');renderControls();saveSessionState();updateTabAndProgression();
  scheduleAudioSleep(keep?4500:1500);
}

function selectNoise(type,silent=false){
  currentNoise=type;if(dom.noiseStatus)dom.noiseStatus.textContent=NOISE_LABELS[type];
  if(dom.container)NOISE_TYPES.forEach(t=>dom.container.querySelector('[data-noise="'+t+'"]')?.classList.toggle('rest-active',t===type));
  if(silent)return;
  savePrefs();
  if(isWorkRunning())startBackgroundSound(type,.5);
  else if(type!=='none'){startBackgroundSound(type,.4);previewTimer=setTimeout(()=>{if(!isWorkRunning())stopBackgroundSound(.45)},2500)}
  else stopBackgroundSound(.35);
}
function selectSignal(type,silent=false){
  currentSignal=type;
  if(dom.container)SIGNAL_TYPES.forEach(t=>dom.container.querySelector('[data-sig="'+t+'"]')?.classList.toggle('active',t===type));
  if(!silent){savePrefs();playSignal();reschedulePendingSignal()}
}
function updateNoiseVolume(v){
  const pct=parseInt(v,10)||0;maxNoiseVolume=pct/100;
  if(dom.noiseVolLabel)dom.noiseVolLabel.textContent=pct+'%';
  renderSliderTrack(dom.noiseVol,pct,'rgba(104,184,142,.85)');savePrefs();
  if(activeBg&&activeBg.userGain&&audioCtx)activeBg.userGain.gain.setTargetAtTime(Math.max(.00001,(BG_BASE_GAIN[activeBg.type]||0)*maxNoiseVolume),audioCtx.currentTime,.04);
}
function updateSignalVolume(v){
  const pct=parseInt(v,10)||0;signalVolume=pct/100;
  if(dom.signalVolLabel)dom.signalVolLabel.textContent=pct+'%';
  renderSliderTrack(dom.signalVol,pct,'rgba(91,155,213,.85)');savePrefs();reschedulePendingSignal();
}
function setRatio(r,silent=false){
  ratio=r;
  if(dom.container)RATIO_OPTIONS.forEach(v=>dom.container.querySelector('[data-ratio="'+v+'"]')?.classList.toggle('active',r===v));
  if(!silent)savePrefs();
}
function setStopKran(sec,silent=false){
  stopKranSec=sec;
  if(dom.container)STOPKRAN_OPTIONS.forEach(v=>dom.container.querySelector('[data-sk="'+v+'"]')?.classList.toggle('warn-active',v===sec));
  if(!silent){savePrefs();if(sec>0)playSignal()}
  if(state==='work'){clearScheduledSignal();saveSessionState()}
  updateTabAndProgression();
}

function savePrefs(){
  try{localStorage.setItem(PREFS_KEY,JSON.stringify({timerMode,pomoPreset,noise:currentNoise,signal:currentSignal,noiseVol:maxNoiseVolume,signalVol:signalVolume,ratio,stopKranSec}))}catch(e){}
}
function saveSessionState(){
  try{localStorage.setItem(SESSION_KEY,JSON.stringify({timerMode,pomoPhase,pomoRound,pomoRemainingMs,pomoEndAt,pomoWorkStartedSec,state,elapsedMs,targetRestMs,workStartAt,restEndAt,savedAt:Date.now(),lastStopKranMilestone,sessions}))}catch(e){}
}
function loadPrefsAndSession(){
  try{
    const p=JSON.parse(localStorage.getItem(PREFS_KEY)||'null');
    if(p){
      if(p.timerMode==='pomodoro'||p.timerMode==='flow')timerMode=p.timerMode;
      if(p.pomoPreset&&POMO_PRESETS[p.pomoPreset])setPomoPreset(p.pomoPreset,true);
      if(typeof p.noiseVol==='number'){maxNoiseVolume=Math.max(0,Math.min(1,p.noiseVol));const pct=Math.round(maxNoiseVolume*100);if(dom.noiseVol)dom.noiseVol.value=pct;if(dom.noiseVolLabel)dom.noiseVolLabel.textContent=pct+'%'}
      if(typeof p.signalVol==='number'){signalVolume=Math.max(0,Math.min(1,p.signalVol));const pct=Math.round(signalVolume*100);if(dom.signalVol)dom.signalVol.value=pct;if(dom.signalVolLabel)dom.signalVolLabel.textContent=pct+'%'}
      if(p.noise&&NOISE_LABELS[p.noise])selectNoise(p.noise,true);
      if(p.signal&&SIGNAL_TYPES.includes(p.signal))selectSignal(p.signal,true);
      if(RATIO_OPTIONS.includes(p.ratio))setRatio(p.ratio,true);
      if(typeof p.stopKranSec==='number'&&STOPKRAN_OPTIONS.includes(p.stopKranSec))setStopKran(p.stopKranSec,true);
    }
  }catch(e){}
  renderSliderTrack(dom.noiseVol,Math.round(maxNoiseVolume*100),'rgba(104,184,142,.85)');
  renderSliderTrack(dom.signalVol,Math.round(signalVolume*100),'rgba(91,155,213,.85)');
  pomoRemainingMs=getPomoPhaseSec('work')*1000;
  setDisplayText(timerMode==='pomodoro'?formatTime(pomoRemainingMs):'00:00');
  renderControls();

  try{
    const raw=localStorage.getItem(SESSION_KEY);if(!raw)return;
    const d=JSON.parse(raw);if(!d||typeof d!=='object')return;
    if(Array.isArray(d.sessions)){sessions=d.sessions.slice(0,50);renderLog()}
    const now=Date.now();
    if(d.timerMode==='pomodoro'||d.timerMode==='flow')timerMode=d.timerMode;

    if(timerMode==='pomodoro'){
      pomoPhase=['work','short','long'].includes(d.pomoPhase)?d.pomoPhase:'work';
      pomoRound=Math.max(1,Math.min(pomoTotalRounds,Number(d.pomoRound)||1));
      pomoWorkStartedSec=Number(d.pomoWorkStartedSec)||getPomoPhaseSec('work');
      if(d.state==='running'){
        pomoEndAt=Number(d.pomoEndAt)||((Number(d.savedAt)||now)+(Number(d.pomoRemainingMs)||0));
        const rem=pomoEndAt-now;
        if(rem>1000){
          pomoRemainingMs=rem;state='running';lastRenderedSec=-1;setDisplayText(formatTime(pomoRemainingMs));
          renderControls();startTicker();setWakeLock(true);pendingResumeAudio=true;saveSessionState();
        }else{
          advancePomoPhase(pomoPhase==='work');pendingResumeAudio=true;
        }
      }else if(d.state==='paused'){
        pomoRemainingMs=Math.max(1000,Number(d.pomoRemainingMs)||getPomoPhaseSec(pomoPhase)*1000);
        state='paused';setDisplayText(formatTime(pomoRemainingMs));renderControls();
      }else{
        pomoRemainingMs=getPomoPhaseSec(pomoPhase)*1000;
        state='idle';setDisplayText(formatTime(pomoRemainingMs));renderControls();
      }
      updateTabAndProgression();
      return;
    }

    if(d.state==='work'){
      workStartAt=Number(d.workStartAt)||now-(Number(d.elapsedMs)||0)-Math.max(0,now-(Number(d.savedAt)||now));
      elapsedMs=Math.max(0,now-workStartAt);state='work';lastRenderedSec=-1;setDisplayText(formatTime(elapsedMs));
      renderControls();startTicker();setWakeLock(true);pendingResumeAudio=true;saveSessionState();
    }else if(d.state==='paused'){
      elapsedMs=Number(d.elapsedMs)||0;state='paused';lastStopKranMilestone=Number(d.lastStopKranMilestone)||0;
      setDisplayText(formatTime(elapsedMs));renderControls();
    }else if(d.state==='rest'){
      restEndAt=Number(d.restEndAt)||((Number(d.savedAt)||now)+(Number(d.targetRestMs)||0));
      const rem=restEndAt-now;
      if(rem>1000){targetRestMs=rem;state='rest';lastRenderedSec=-1;setDisplayText(formatTime(targetRestMs));renderControls();startTicker();setWakeLock(true);pendingResumeAudio=true;saveSessionState()}
      else{state='idle';elapsedMs=0;targetRestMs=0;workStartAt=0;restEndAt=0;lastStopKranMilestone=0;setDisplayText('00:00');renderControls();saveSessionState();pendingResumeAudio=true}
    }
  }catch(e){}
  updateTabAndProgression();
}

function unlockRestoredAudio(){
  if(pendingResumeAudio){
    pendingResumeAudio=false;wakeAudio();
    if(timerMode==='pomodoro'){
      if(state==='running'){
        pomoRemainingMs=Math.max(0,pomoEndAt-Date.now());
        if(pomoPhase==='work')startBackgroundSound(currentNoise,.6);
        if(pomoRemainingMs>150)playSignal(pomoRemainingMs/1000,true);
      }else if(state==='idle'){playSignal();triggerVibe([260,120,260,120,380])}
    }else{
      if(state==='work'){elapsedMs=Math.max(0,Date.now()-workStartAt);startBackgroundSound(currentNoise,.6)}
      else if(state==='rest'){targetRestMs=Math.max(0,restEndAt-Date.now());if(targetRestMs>150)playSignal(targetRestMs/1000,true)}
      else if(state==='idle'){playSignal();triggerVibe([260,120,260,120,380])}
    }
  }
  window.FlowMedia?.resumeAfterReload?.();
}

function mount(container,card){
  injectStyles();cardEl=card;dom.container=container;
  container.innerHTML='<div class="fw-t-wrap">'+
    '<div class="fw-t-switch"><button type="button" class="fw-t-swbtn active" data-sw-mode="flow">🌊 Поток (85%)</button><button type="button" class="fw-t-swbtn" data-sw-mode="pomodoro">🍅 Помидоро</button></div>'+
    '<div class="fw-t-top"><div data-role="mode" class="fw-t-mode">Готов к потоку</div><span data-role="pomo-round" class="fw-t-pomo-pill" style="display:none">🍅 1/4</span><button type="button" class="fw-t-pomo-rst" data-act="pomo-rst-top" title="Обнулить круги" style="display:none">↺ 1/4</button></div>'+
    '<div data-role="hint" class="fw-t-hint">Пора сделать выдох — отметка пройдена</div>'+
    '<div class="fw-t-disp-wrap" data-role="disp-wrap"><svg class="fw-t-svg" data-role="disp-svg" viewBox="0 0 278 96"><text data-role="display" x="139" y="88" text-anchor="middle">00:00</text></svg></div>'+
    '<div class="fw-t-ctrls" data-role="ctrls"><button type="button" class="fw-btn-prim" data-act="start">Начать поток</button></div>'+
    '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Фон работы (выкл. на отдыхе)</span><span data-role="noise-status" style="color:var(--rest)">Без шума</span></div>'+
    '<div class="fw-t-chips"><button type="button" data-noise="none" class="fw-t-chip rest-active">Без шума</button><button type="button" data-noise="brown" class="fw-t-chip">Водопад</button><button type="button" data-noise="rain" class="fw-t-chip">Дождь</button><button type="button" data-noise="drone" class="fw-t-chip">Эмбиент</button></div></div>'+
    '<div class="fw-t-vol"><span>Громкость фона</span><input type="range" data-role="noise-vol" class="rest-slider" min="0" max="100" value="50"><span class="fw-t-vval" data-role="noise-vol-lbl">50%</span></div>'+
    '<div class="fw-t-box"><div class="fw-t-bhdr"><span>Звук сигнала</span><button type="button" class="fw-t-mini" data-act="test-sig">Проверить</button></div>'+
    '<div class="fw-t-chips"><button type="button" data-sig="gong" class="fw-t-chip active">Гонг</button><button type="button" data-sig="bowl" class="fw-t-chip">Чаша</button><button type="button" data-sig="chime" class="fw-t-chip">Перезвон</button><button type="button" data-sig="pulse" class="fw-t-chip">Пульс</button></div></div>'+
    '<div class="fw-t-vol"><span>Громкость сигнала</span><input type="range" data-role="sig-vol" min="0" max="100" value="80"><span class="fw-t-vval" data-role="sig-vol-lbl">80%</span></div>'+
    '<div class="fw-t-sets" data-role="flow-sets"><div class="fw-t-srow"><span>Доля отдыха:</span><div class="fw-t-sgrp"><button type="button" data-ratio="6">1/6 (17%)</button><button type="button" data-ratio="5" class="active">1/5 (20%)</button><button type="button" data-ratio="4">1/4 (25%)</button></div></div>'+
    '<div class="fw-t-srow"><span>Стоп-кран:</span><div class="fw-t-sgrp"><button type="button" data-sk="0">Выкл</button><button type="button" data-sk="1800">30м</button><button type="button" data-sk="2700" class="warn-active">45м</button><button type="button" data-sk="3600">60м</button><button type="button" data-sk="5400">90м</button></div></div></div>'+
    '<div class="fw-t-sets" data-role="pomo-sets" style="display:none"><div class="fw-t-srow"><span>Интервалы:</span><div class="fw-t-sgrp"><button type="button" data-pomo-pr="15-3-10">15 / 3 / 10</button><button type="button" data-pomo-pr="25-5-15" class="pomo-active">25 / 5 / 15</button><button type="button" data-pomo-pr="50-10-20">50 / 10 / 20</button></div></div>'+
    '<div class="fw-t-srow"><span>Серия:</span><div class="fw-t-sgrp"><button type="button" data-act="pomo-reset-all">↺ Сбросить круги (1/4)</button></div></div></div>'+
    '<div class="fw-t-log" data-role="log"><div class="fw-t-lempty"><div>Завершённые циклы появятся здесь</div><div class="fw-t-ltip">Удерживайте строку для удаления</div></div></div></div>';

  dom.swFlow=container.querySelector('[data-sw-mode="flow"]');
  dom.swPomo=container.querySelector('[data-sw-mode="pomodoro"]');
  dom.pomoRound=container.querySelector('[data-role="pomo-round"]');
  dom.pomoRstTop=container.querySelector('[data-act="pomo-rst-top"]');
  dom.flowSets=container.querySelector('[data-role="flow-sets"]');
  dom.pomoSets=container.querySelector('[data-role="pomo-sets"]');
  dom.mode=container.querySelector('[data-role="mode"]');
  dom.hint=container.querySelector('[data-role="hint"]');
  dom.dispWrap=container.querySelector('[data-role="disp-wrap"]');
  dom.displaySvg=container.querySelector('[data-role="disp-svg"]');
  dom.display=container.querySelector('[data-role="display"]');
  dom.ctrls=container.querySelector('[data-role="ctrls"]');
  dom.noiseStatus=container.querySelector('[data-role="noise-status"]');
  dom.noiseVol=container.querySelector('[data-role="noise-vol"]');
  dom.noiseVolLabel=container.querySelector('[data-role="noise-vol-lbl"]');
  dom.signalVol=container.querySelector('[data-role="sig-vol"]');
  dom.signalVolLabel=container.querySelector('[data-role="sig-vol-lbl"]');
  dom.log=container.querySelector('[data-role="log"]');

  dom.swFlow.onclick=()=>switchTimerMode('flow');
  dom.swPomo.onclick=()=>switchTimerMode('pomodoro');
  dom.pomoRstTop.onclick=resetPomo;
  container.querySelector('[data-act="pomo-reset-all"]').onclick=resetPomo;
  container.querySelector('[data-act="start"]').onclick=startWork;
  container.querySelector('[data-act="test-sig"]').onclick=()=>playSignal();
  container.querySelectorAll('[data-noise]').forEach(b=>b.onclick=()=>selectNoise(b.dataset.noise));
  container.querySelectorAll('[data-sig]').forEach(b=>b.onclick=()=>selectSignal(b.dataset.sig));
  container.querySelectorAll('[data-ratio]').forEach(b=>b.onclick=()=>setRatio(Number(b.dataset.ratio)));
  container.querySelectorAll('[data-sk]').forEach(b=>b.onclick=()=>setStopKran(Number(b.dataset.sk)));
  container.querySelectorAll('[data-pomo-pr]').forEach(b=>b.onclick=()=>setPomoPreset(b.dataset.pomoPr));
  dom.noiseVol.oninput=e=>updateNoiseVolume(e.target.value);
  dom.signalVol.oninput=e=>updateSignalVolume(e.target.value);

  loadPrefsAndSession();
}

document.addEventListener('pointerdown',unlockRestoredAudio,{passive:true});
document.addEventListener('keydown',unlockRestoredAudio,{passive:true});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'){
    if(state==='work'||state==='rest'||state==='running'){lastRenderedSec=-1;setWakeLock(true);wakeAudio();if(activeBg)scheduleWaveEnvelope(activeBg);tick()}
    updateTabAndProgression();
  }else if(state==='work'||state==='rest'||state==='running')saveSessionState();
});
window.addEventListener('pagehide',()=>{if(state==='work'||state==='rest'||state==='running')saveSessionState()});

window.FlowWorkspace?.registerWidget({
  id:'timer',
  title:'Таймер фокуса',
  defaultSpan:1,
  defaultVisible:true,
  mount,
  onToggle(isVisible){
    if(!isVisible){
      hideToast();
      hidePomoModal();
      if(timerMode==='pomodoro'){
        if(state==='running')pausePomo();
      }else{
        if(state==='work')pauseWork();
        else if(state==='rest')stopAll(false);
      }
    }
  }
});

window.FlowTimer={startWork,pauseWork,resumeWork,finishToRest,endRest,stopAll,playSignal,switchTimerMode,resetPomo};
})();
