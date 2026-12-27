(() => {
const POMO_KEY='flow_pomodoro_v1',
PRESETS={
  '15-3-10':{work:900,short:180,long:600,label:'15 / 3 / 10'},
  '25-5-15':{work:1500,short:300,long:900,label:'25 / 5 / 15'},
  '50-10-20':{work:3000,short:600,long:1200,label:'50 / 10 / 20'}
};

let preset='25-5-15',phase='work',round=1,totalRounds=4,
state='idle',remMs=1500000,endAt=0,workStartedSec=1500,
useBgNoise=true,sessions=[],lastSec=-1,tickId=null,
modalEl=null,activeNotif=null,dom={},logClearArmed=false,logClearT=null;

function injectStyles(){
  if(document.getElementById('fw-pomo-styles'))return;
  const st=document.createElement('style');
  st.id='fw-pomo-styles';
  st.textContent=[
    '.pm-wrap{display:flex;flex-direction:column;height:100%;text-align:center;gap:8px}',
    '.pm-top{display:flex;align-items:center;justify-content:center;gap:8px;min-height:20px}',
    '.pm-pill{font-size:11px;font-weight:600;padding:2px 8px;border-radius:7px;background:rgba(224,108,117,.18);border:1px solid rgba(224,108,117,.45);color:#f28b93}',
    '.pm-rst-mini{padding:2px 7px;font-size:10.5px;border-radius:7px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted)}',
    '.pm-rst-mini:hover{color:var(--text);border-color:rgba(255,255,255,.22)}',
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

const HAPPY_TOMATO_SVG=`<svg class="pomo-hero" viewBox="0 0 140 140" xmlns="http://w3.org">
  <defs>
    <radialGradient id="tomBody2" cx="38%" cy="32%" r="65%">
      <stop offset="0%" stop-color="#ff8a80"/>
      <stop offset="55%" stop-color="#e05a5a"/>
      <stop offset="100%" stop-color="#a83232"/>
    </radialGradient>
  </defs>
  <ellipse cx="70" cy="128" rx="36" ry="6" fill="rgba(0,0,0,.35)"/>
  <circle cx="70" cy="76" r="46" fill="url(#tomBody2)"/>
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
let tomatoIconUrl='';
function getTomatoIcon(){
  if(tomatoIconUrl)return tomatoIconUrl;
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
  tomatoIconUrl=c.toDataURL('image/png');
  return tomatoIconUrl;
}

function fmt(ms){
  const s=Math.max(0,Math.ceil(ms/1000)),m=Math.floor(s/60),sec=s%60;
  return String(m).padStart(2,'0')+':'+String(sec).padStart(2,'0');
}
function phaseSec(p=phase){
  const pr=PRESETS[preset]||PRESETS['25-5-15'];
  return p==='work'?pr.work:p==='long'?pr.long:pr.short;
}

function closeBrowserNotif(){
  if(activeNotif){try{activeNotif.close()}catch(e){}activeNotif=null}
}

function sendTomatoNotification(title,body){
  if(!('Notification'in window)||Notification.permission!=='granted')return;
  const icon=getTomatoIcon();
  try{
    closeBrowserNotif();
    const n=new Notification(title,{
      body,icon,badge:icon,tag:'flow-pomo-done',renotify:true,requireInteraction:true
    });
    activeNotif=n;
    n.onclick=()=>{
      try{window.parent?.focus?.()}catch(e){}
      window.focus();
      n.close();
      activeNotif=null;
    };
    n.onclose=()=>{if(activeNotif===n)activeNotif=null};
  }catch(e){}
}

function hideModal(){
  if(modalEl)modalEl.classList.remove('open');
  closeBrowserNotif();
}

function showCompleteModal(doneRound,nextPh){
  if(!modalEl){
    modalEl=document.createElement('div');
    modalEl.className='pomo-modal-bg';
    modalEl.addEventListener('click',e=>{if(e.target===modalEl)hideModal()});
    document.body.appendChild(modalEl);
  }
  const restMin=Math.round(phaseSec(nextPh)/60);
  const isLong=nextPh==='long';
  const title=isLong?'Отличная серия! Все 4 помидора готовы':'Помидор завершён! Время отдохнуть';
  const desc=isLong
    ?`Вы провели 4 фокуса подряд. Заслуженный длинный перерыв на ${restMin} мин.`
    :`Отличная работа! Сделайте паузу на ${restMin} мин, разомнитесь и выпейте воды.`;

  modalEl.innerHTML=`<div class="pomo-modal">
    <button type="button" class="pomo-modal-close" data-pm="close">✕</button>
    ${HAPPY_TOMATO_SVG}
    <span class="pomo-modal-badge">🍅 Круг ${doneRound} из ${totalRounds} завершён</span>
    <div class="pomo-modal-title">${title}</div>
    <div class="pomo-modal-desc">${desc}</div>
    <div class="pomo-modal-acts">
      <button type="button" class="fw-btn-rest" data-pm="rest">☕ Отдых (${restMin} мин)</button>
      <button type="button" class="fw-btn-sec" data-pm="close">Позже</button>
    </div>
  </div>`;

  modalEl.querySelectorAll('[data-pm="close"]').forEach(b=>b.onclick=hideModal);
  modalEl.querySelector('[data-pm="rest"]').onclick=()=>{hideModal();start()};
  modalEl.classList.add('open');
  sendTomatoNotification('🍅 '+title,desc);
}

function save(){
  try{localStorage.setItem(POMO_KEY,JSON.stringify({preset,phase,round,state,remMs,endAt,workStartedSec,useBgNoise,sessions,savedAt:Date.now()}))}catch(e){}
}

function renderLog(){
  if(!dom.log)return;
  if(!sessions.length){
    logClearArmed=false;clearTimeout(logClearT);
    dom.log.innerHTML='<div class="fw-t-lempty"><div>Завершённые помидоры появятся здесь</div></div>';
    return;
  }
  const totW=sessions.reduce((a,s)=>a+(s.workSec||0),0);
  dom.log.innerHTML=`<div class="fw-t-lhdr"><div class="fw-t-lstats">`+
    `<span>🍅 Готово: <span class="st-c">${sessions.length}</span></span>`+
    `<span>· Фокус: <span class="st-w">${Math.round(totW/60)} мин</span></span>`+
    `</div><button type="button" class="fw-t-mini ${logClearArmed?'warn':''}" data-pm-clr="1">${logClearArmed?'Точно?':'Очистить'}</button></div>`+
    `<div class="fw-t-llist">`+sessions.map((s,i)=>`<div class="fw-t-litem"><span>🍅 Помидор #${sessions.length-i}</span><span>${s.work} → отдых ${s.rest}</span></div>`).join('')+`</div>`;

  const clr=dom.log.querySelector('[data-pm-clr]');
  if(clr)clr.onclick=()=>{
    if(!logClearArmed){
      logClearArmed=true;renderLog();clearTimeout(logClearT);
      logClearT=setTimeout(()=>{logClearArmed=false;if(sessions.length)renderLog()},3000);
      return;
    }
    logClearArmed=false;sessions=[];renderLog();save();
  };
}
function renderUI(){
  if(!dom.mode)return;
  const isRest=phase!=='work';
  if(dom.round)dom.round.textContent=`🍅 ${round} / ${totalRounds}`;
  if(dom.dispWrap){
    dom.dispWrap.classList.toggle('rest-glow',isRest);
    dom.dispWrap.classList.toggle('pomo-glow',!isRest);
  }
  if(dom.display)dom.display.textContent=fmt(remMs);

  const label=phase==='work'?'Фокус Помидоро':phase==='long'?'Длинный перерыв':'Короткий перерыв';
  dom.mode.textContent=state==='paused'?`${label} · Пауза`:label;
  dom.mode.className='fw-t-mode '+(isRest?'rest':'pomo');

  if(dom.ctrls){
    if(state==='idle'){
      const cls=isRest?'fw-btn-rest':'fw-btn-pomo';
      const txt=isRest?'Начать перерыв':'Старт Помидоро';
      dom.ctrls.innerHTML=`<button type="button" class="${cls}" data-act="start">${txt}</button>`+
        (isRest?'<button type="button" class="fw-btn-sec" data-act="skip">Пропустить</button>':'');
      dom.ctrls.querySelector('[data-act="start"]').onclick=start;
      const sk=dom.ctrls.querySelector('[data-act="skip"]');
      if(sk)sk.onclick=()=>completePhase(false);
    }else if(state==='running'){
      dom.ctrls.innerHTML='<button type="button" class="fw-btn-sec" data-act="pause">Пауза</button>'+
        '<button type="button" class="fw-btn-sec" data-act="skip">Завершить шаг</button>';
      dom.ctrls.querySelector('[data-act="pause"]').onclick=pause;
      dom.ctrls.querySelector('[data-act="skip"]').onclick=()=>completePhase(false);
    }else if(state==='paused'){
      const cls=isRest?'fw-btn-rest':'fw-btn-pomo';
      dom.ctrls.innerHTML=`<button type="button" class="${cls}" data-act="resume">Продолжить</button>`+
        '<button type="button" class="fw-btn-sec" data-act="reset">Сброс</button>';
      dom.ctrls.querySelector('[data-act="resume"]').onclick=start;
      dom.ctrls.querySelector('[data-act="reset"]').onclick=resetAll;
    }
  }

  if(dom.container){
    Object.keys(PRESETS).forEach(k=>dom.container.querySelector('[data-pr="'+k+'"]')?.classList.toggle('pomo-active',k===preset));
    const nb=dom.container.querySelector('[data-act="bg-toggle"]');
    if(nb)nb.classList.toggle('rest-active',useBgNoise);
  }

  if(window.FlowTimer?.getState?.()==='idle'){
    document.title=state==='running'?`${fmt(remMs)} — ${isRest?'Перерыв':'Помидоро'}`:'Flow Workplace';
    window.FlowTimer?.setFavicon?.(isRest?'rest':'crit');
  }
}

function stopTicker(){if(tickId){clearInterval(tickId);tickId=null}}
function startTicker(){if(!tickId)tickId=setInterval(tick,500)}

function completePhase(record=true){
  stopTicker();
  if(phase==='work')window.FlowTimer?.stopBg?.();
  const wasWork=phase==='work';
  const doneRound=round;
  let nextPh='work';

  if(wasWork){
    nextPh=round>=totalRounds?'long':'short';
    if(record){
      const wSec=workStartedSec||phaseSec('work');
      const rSec=phaseSec(nextPh);
      sessions.unshift({work:fmt(wSec*1000),rest:fmt(rSec*1000),workSec:wSec,restSec:rSec});
      if(sessions.length>50)sessions.length=50;
      renderLog();
    }
    phase=nextPh;
  }else{
    round=phase==='long'?1:Math.min(totalRounds,round+1);
    phase='work';
  }
  state='idle';endAt=0;remMs=phaseSec(phase)*1000;lastSec=-1;
  renderUI();save();

  if(wasWork&&record){
    showCompleteModal(doneRound,nextPh);
  }
}

function tick(){
  if(state!=='running')return;
  const now=Date.now();
  remMs=Math.max(0,endAt-now);
  const sec=Math.max(0,Math.ceil(remMs/1000));
  if(sec!==lastSec){
    lastSec=sec;
    if(sec%5===0)save();
    if(document.visibilityState==='visible')renderUI();
  }
  if(remMs<=0){
    window.FlowTimer?.playSignal?.();
    window.FlowTimer?.triggerVibe?.([260,120,260,120,380]);
    completePhase(true);
  }
}

function start(){
  if(state==='running')return;
  hideModal();
  if(window.FlowTimer?.getState?.()==='work')window.FlowTimer?.pauseWork?.();
  window.FlowTimer?.wakeAudio?.();
  if(remMs<=0)remMs=phaseSec(phase)*1000;
  if(phase==='work')workStartedSec=Math.round(remMs/1000);
  endAt=Date.now()+remMs;
  state='running';lastSec=-1;
  if(phase==='work'&&useBgNoise){
    const noise=window.FlowTimer?.getNoise?.();
    if(noise&&noise!=='none')window.FlowTimer?.startBg?.(noise);
  }else{
    window.FlowTimer?.stopBg?.();
  }
  startTicker();renderUI();save();
}

function pause(){
  if(state==='running')remMs=Math.max(0,endAt-Date.now());
  state='paused';stopTicker();
  if(phase==='work')window.FlowTimer?.stopBg?.();
  renderUI();save();
}

function resetAll(){
  hideModal();stopTicker();
  if(phase==='work')window.FlowTimer?.stopBg?.();
  state='idle';phase='work';round=1;endAt=0;remMs=phaseSec('work')*1000;lastSec=-1;
  renderUI();save();
}

function testComplete(){
  window.FlowTimer?.wakeAudio?.();
  window.FlowTimer?.playSignal?.();
  window.FlowTimer?.triggerVibe?.([260,120,260,120,380]);
  const nextPh=round>=totalRounds?'long':'short';
  showCompleteModal(round,nextPh);
}

function setPreset(k){
  if(!PRESETS[k])return;
  preset=k;
  if(state==='idle')remMs=phaseSec(phase)*1000;
  renderUI();save();
}

function load(){
  try{
    const d=JSON.parse(localStorage.getItem(POMO_KEY)||'null');
    if(!d)return;
    if(d.preset&&PRESETS[d.preset])preset=d.preset;
    if(['work','short','long'].includes(d.phase))phase=d.phase;
    if(typeof d.round==='number')round=Math.max(1,Math.min(totalRounds,d.round));
    if(typeof d.useBgNoise==='boolean')useBgNoise=d.useBgNoise;
    if(Array.isArray(d.sessions))sessions=d.sessions.slice(0,50);
    workStartedSec=Number(d.workStartedSec)||phaseSec('work');
    const now=Date.now();
    if(d.state==='running'){
      endAt=Number(d.endAt)||0;
      const rem=endAt-now;
      if(rem>1000){remMs=rem;state='running';startTicker()}
      else completePhase(phase==='work');
    }else if(d.state==='paused'){
      remMs=Math.max(1000,Number(d.remMs)||phaseSec(phase)*1000);
      state='paused';
    }else{
      remMs=phaseSec(phase)*1000;
    }
  }catch(e){}
}

function mount(container){
  injectStyles();dom.container=container;
  container.innerHTML='<div class="pm-wrap">'+
    '<div class="pm-top"><div data-role="mode" class="fw-t-mode pomo">Фокус Помидоро</div><span data-role="round" class="pm-pill">🍅 1 / 4</span><button type="button" class="pm-rst-mini" data-act="rst-top" title="Обнулить круги">↺ 1/4</button></div>'+
    '<div class="fw-t-disp-wrap pomo-glow" data-role="disp-wrap"><svg class="fw-t-svg" viewBox="0 0 278 96"><text data-role="display" x="139" y="88" text-anchor="middle">25:00</text></svg></div>'+
    '<div class="fw-t-ctrls" data-role="ctrls"></div>'+
    '<div class="fw-t-sets">'+
      '<div class="fw-t-srow"><span>Интервалы:</span><div class="fw-t-sgrp"><button type="button" data-pr="15-3-10">15 / 3 / 10</button><button type="button" data-pr="25-5-15" class="pomo-active">25 / 5 / 15</button><button type="button" data-pr="50-10-20">50 / 10 / 20</button></div></div>'+
      '<div class="fw-t-srow"><span>Опции:</span><div class="fw-t-sgrp"><button type="button" data-act="bg-toggle" class="rest-active">🌊 Шум потока</button><button type="button" data-act="rst-all">↺ Сброс кругов</button><button type="button" data-act="test">👁 Тест финала</button></div></div>'+
    '</div>'+
    '<div class="fw-t-log" data-role="log"></div></div>';

  dom.mode=container.querySelector('[data-role="mode"]');
  dom.round=container.querySelector('[data-role="round"]');
  dom.dispWrap=container.querySelector('[data-role="disp-wrap"]');
  dom.display=container.querySelector('[data-role="display"]');
  dom.ctrls=container.querySelector('[data-role="ctrls"]');
  dom.log=container.querySelector('[data-role="log"]');

  container.querySelector('[data-act="rst-top"]').onclick=resetAll;
  container.querySelector('[data-act="rst-all"]').onclick=resetAll;
  container.querySelector('[data-act="test"]').onclick=testComplete;
  container.querySelector('[data-act="bg-toggle"]').onclick=()=>{useBgNoise=!useBgNoise;renderUI();save()};
  container.querySelectorAll('[data-pr]').forEach(b=>b.onclick=()=>setPreset(b.dataset.pr));

  load();renderLog();renderUI();
}

window.FlowWorkspace?.registerWidget({
  id:'pomodoro',
  title:'🍅 Таймер Помидоро',
  defaultSpan:1,
  defaultVisible:false,
  mount,
  onToggle(isVisible){
    if(!isVisible){
      hideModal();
      if(state==='running')pause();
    }
  }
});

window.FlowPomodoro={start,pause,resetAll,testComplete};
})();
