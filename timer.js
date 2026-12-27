(() => {
const PREFS_KEY='flow_timer_prefs_v1',
UNIFIED_LOG_KEY='flow_unified_sessions_v1',
LEGACY_FLOW_KEY='flow_timer_session_v1',
LEGACY_POMO_KEY='flow_pomodoro_v1',
BG_BASE_GAIN={brown:.34,rain:.28,drone:.075},
NOISE_LABELS={none:'Без шума',brown:'Водопад',rain:'Дождь',drone:'Эмбиент'},
NOISE_TYPES=['none','brown','rain','drone'],SIGNAL_TYPES=['gong','bowl','chime','pulse'];

let activeMode='flow',currentNoise='none',currentSignal='gong',
maxNoiseVolume=.5,signalVolume=.8;

let audioCtx=null,bgBusNode=null,signalBusNode=null,signalLimiterNode=null,
workletLoaded=false,workletLoadPromise=null,activeBg=null,
closingSessions=new Set(),previewTimer=null,audioSleepTimer=null,
wakeLock=null,manualSignalNodes=[],scheduledSignalNodes=[],
scheduledDeadlineMs=0;

let dom={},cardEl=null;const modes=new Map();

function injectStyles(){
  if(document.getElementById('fw-timer-styles'))return;
  const st=document.createElement('style');
  st.id='fw-timer-styles';
  st.textContent=[
    '.fw-t-shell{display:flex;flex-direction:column;height:100%;gap:8px}',
    '.fw-t-switch{display:flex;gap:4px;padding:3px;border-radius:11px;background:rgba(10,14,22,.55);border:1px solid var(--brd);flex-shrink:0}',
    '.fw-t-swbtn{flex:1;padding:4px 8px;font-size:11px;font-weight:600;border-radius:8px;background:transparent;color:var(--muted);border:1px solid transparent;transition:all .2s}',
    '.fw-t-swbtn.active{background:rgba(91,155,213,.24);border-color:rgba(91,155,213,.55);color:var(--text)}',
    '.fw-t-swbtn.pomo-active{background:rgba(224,108,117,.24);border-color:rgba(224,108,117,.58);color:#fdebec}',
    '.fw-t-slot{flex:1;min-height:0;display:flex;flex-direction:column}',
    '.fw-t-wrap{display:flex;flex-direction:column;height:100%;text-align:center;gap:8px}',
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
    '.fw-t-ltag{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;padding:1px 6px;border-radius:6px}',
    '.fw-t-ltag.flow{background:rgba(91,155,213,.16);color:#9ac6ee}',
    '.fw-t-ltag.pomo{background:rgba(224,108,117,.16);color:#f29aa1}',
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
    '@keyframes pomoBounce{0%,100%{transform:translateY(0) rotate(-2deg)}50%{transform:translateY(-6px) rotate(2deg)}}',
    '.fw-t-chip.pomo-active{border-color:#e06c75;color:#fdebec;background:rgba(224,108,117,.24)}',
    'input[type="range"].pomo-slider::-webkit-slider-thumb{background:#e06c75}',
    '.fw-t-confirm-bg{position:fixed;inset:0;z-index:98500;background:rgba(6,9,15,.78);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);display:flex;align-items:center;justify-content:center;padding:16px}',
    '.fw-t-confirm{width:100%;max-width:360px;background:rgba(21,26,36,.98);border:1px solid rgba(229,192,91,.55);border-radius:20px;padding:20px;box-shadow:0 20px 54px rgba(0,0,0,.82);display:flex;flex-direction:column;gap:12px;text-align:center}',
    '.fw-t-confirm-title{font-size:15px;font-weight:600;color:var(--text)}',
    '.fw-t-confirm-desc{font-size:12.5px;color:var(--muted);line-height:1.45}',
    '.fw-t-confirm-acts{display:flex;gap:8px;margin-top:4px}',
    '.fw-t-confirm-acts button{flex:1;height:36px;border-radius:11px;font-size:12.5px;font-weight:600}'
  ].join('');
  document.head.appendChild(st);
}
const iconCache={};
function makeIconData(p){
  const c=document.createElement('canvas');c.width=c.height=64;
  const x=c.getContext('2d');x.fillStyle='#181a1f';x.beginPath();x.roundRect(0,0,64,64,16);x.fill();
  const g=x.createLinearGradient(8,56,56,8);g.addColorStop(0,p[0]);g.addColorStop(.55,p[1]);g.addColorStop(1,p[2]);
  x.strokeStyle=g;x.shadowColor=p[0];x.shadowBlur=6;
  [[23,2.6,.85],[17,3,1],[11.5,2.4,.8]].forEach(([r,w,a])=>{x.globalAlpha=a;x.lineWidth=w;x.beginPath();x.arc(32,32,r,0,Math.PI*2);x.stroke()});
  return c.toDataURL('image/png');
}
const PALETTES={work:['#6d5dfc','#a29bfe','#ffffff'],rest:['#2ecc71','#68b88e','#eafff3'],warn:['#e5c05b','#f39c12','#fff8e1'],crit:['#e06c75','#ff7675','#ffecee']};
for(const k in PALETTES)iconCache[k]=makeIconData(PALETTES[k]);

let favLink=document.querySelector("link[rel*='icon']");
if(!favLink){favLink=document.createElement('link');favLink.rel='icon';document.head.appendChild(favLink)}
favLink.type='image/png';favLink.href=iconCache.work;
let lastIconKey='work';
function setFavicon(mode){const k=iconCache[mode]?mode:'work';if(k!==lastIconKey){lastIconKey=k;favLink.href=iconCache[k]}}

document.addEventListener('click',()=>{if('Notification'in window&&Notification.permission==='default')Notification.requestPermission()},{once:true});
function makeTimerBanner(hits,title){
  const pal=hits===1?{bg:'#10291e',ac:'#68b88e',lbl:'СИГНАЛ ПОТОКА #1'}:hits===2?{bg:'#2a1f10',ac:'#e5c05b',lbl:'НАПОМИНАНИЕ #2'}:{bg:'#2c1216',ac:'#e05a5a',lbl:'КРИТИЧЕСКИЙ СТОП-КРАН'};
  const c=document.createElement('canvas');c.width=360;c.height=180;
  const x=c.getContext('2d');
  x.fillStyle=pal.bg;x.fillRect(0,0,360,180);
  x.fillStyle=pal.ac;x.fillRect(0,0,8,180);
  x.font='bold 11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  x.fillStyle=pal.ac;x.fillText(pal.lbl,26,42);
  x.font='bold 20px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  x.fillStyle='#f4f7fb';x.fillText(title.replace(/^⚓\s*/,'').slice(0,28),26,82);
  x.font='500 14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  x.fillStyle='#9aa1b0';x.fillText('Flow Workplace · Таймер фокуса',26,120);
  return c.toDataURL('image/png');
}
function sendNotif(hits,title,body){
  if(!('Notification'in window)||Notification.permission!=='granted')return;
  const icon=hits===1?iconCache.rest:hits===2?iconCache.warn:iconCache.crit;
  const image=makeTimerBanner(hits,title);
  try{const n=new Notification(title,{body,icon,image,tag:'flow-anchor',renotify:true,requireInteraction:true});n.onclick=()=>{window.focus();n.close()}}catch(e){}
}
function triggerVibe(pat){try{if('vibrate'in navigator)navigator.vibrate(pat)}catch(e){}}
function formatTime(ms){
  const s=Math.max(0,Math.floor(ms/1000)),h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;
  return h>0?`${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`:`${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;
}
function formatSpan(sec){
  const s=Math.max(0,Math.round(Number(sec)||0));
  if(s<=0)return'0 мин';
  const h=Math.floor(s/3600),m=Math.floor((s%3600)/60);
  return h>0?h+' ч'+(m>0?' '+m+' мин':''):(m>0?m+' мин':s+' сек');
}

function wakeAudio(){
  clearTimeout(audioSleepTimer);
  if(!audioCtx){
    const C=window.AudioContext||window.webkitAudioContext;if(!C)return;
    audioCtx=new C();bgBusNode=audioCtx.createGain();bgBusNode.gain.setValueAtTime(.85,audioCtx.currentTime);bgBusNode.connect(audioCtx.destination);
    signalLimiterNode=audioCtx.createDynamicsCompressor();signalLimiterNode.threshold.setValueAtTime(-6,audioCtx.currentTime);signalLimiterNode.knee.setValueAtTime(3,audioCtx.currentTime);signalLimiterNode.ratio.setValueAtTime(20,audioCtx.currentTime);signalLimiterNode.attack.setValueAtTime(.002,audioCtx.currentTime);signalLimiterNode.release.setValueAtTime(.12,audioCtx.currentTime);
    signalBusNode=audioCtx.createGain();signalBusNode.gain.setValueAtTime(2.6,audioCtx.currentTime);signalBusNode.connect(signalLimiterNode);signalLimiterNode.connect(audioCtx.destination);
  }
  if(audioCtx.state==='suspended')audioCtx.resume().catch(()=>{});
}
function scheduleSleep(d=1500){
  clearTimeout(audioSleepTimer);
  audioSleepTimer=setTimeout(()=>{if(!activeBg&&!closingSessions.size&&!manualSignalNodes.length&&!scheduledSignalNodes.length&&audioCtx&&audioCtx.state==='running')audioCtx.suspend().catch(()=>{})},d);
}
function ensureNoiseWorklet(){
  if(workletLoaded)return Promise.resolve(true);if(workletLoadPromise)return workletLoadPromise;if(!audioCtx||!audioCtx.audioWorklet)return Promise.resolve(false);
  const code='class FlowNoiseProcessor extends AudioWorkletProcessor{constructor(o){super();this.mode=(o.processorOptions&&o.processorOptions.mode)||"brown";this.last=0;this.b0=this.b1=this.b2=this.b3=this.b4=this.b5=this.b6=0;this.alive=true;this.port.onmessage=e=>{if(e.data==="stop")this.alive=false}}process(i,o){if(!this.alive)return false;const out=o[0][0];if(!out)return true;if(this.mode==="brown"){for(let k=0;k<out.length;k++){const w=Math.random()*2-1;this.last=(this.last+.035*w)/1.035;out[k]=this.last*2.4+w*.025}}else{for(let k=0;k<out.length;k++){const w=Math.random()*2-1;this.b0=.99886*this.b0+w*.0555179;this.b1=.99332*this.b1+w*.0750759;this.b2=.969*this.b2+w*.153852;this.b3=.8665*this.b3+w*.3104856;this.b4=.55*this.b4+w*.5329522;this.b5=-.7616*this.b5-w*.016898;out[k]=(this.b0+this.b1+this.b2+this.b3+this.b4+this.b5+this.b6+w*.5362)*.07;this.b6=w*.115926}}return true}}registerProcessor("flow-noise-processor",FlowNoiseProcessor);';
  const u=URL.createObjectURL(new Blob([code],{type:'application/javascript'}));
  workletLoadPromise=audioCtx.audioWorklet.addModule(u).then(()=>{URL.revokeObjectURL(u);workletLoaded=true;return true}).catch(()=>{URL.revokeObjectURL(u);workletLoadPromise=null;return false});
  return workletLoadPromise;
}
function createFallbackStreamNode(type){
  const p=audioCtx.createScriptProcessor(4096,0,1);
  if(type==='brown'){let l=0;p.onaudioprocess=e=>{const o=e.outputBuffer.getChannelData(0);for(let i=0;i<o.length;i++){const w=Math.random()*2-1;l=(l+.035*w)/1.035;o[i]=l*2.4+w*.025}}}
  else{let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0;p.onaudioprocess=e=>{const o=e.outputBuffer.getChannelData(0);for(let i=0;i<o.length;i++){const w=Math.random()*2-1;b0=.99886*b0+w*.0555179;b1=.99332*b1+w*.0750759;b2=.969*b2+w*.153852;b3=.8665*b3+w*.3104856;b4=.55*b4+w*.5329522;b5=-.7616*b5-w*.016898;o[i]=(b0+b1+b2+b3+b4+b5+b6+w*.5362)*.07;b6=w*.115926}}}
  return p;
}
function nextWaveLevel(cur,step=.35){let n=Math.random();if(Math.abs(n-cur)<step)n=cur>=.5?Math.random()*Math.max(0,cur-step):Math.min(1,cur+step)+Math.random()*(1-Math.min(1,cur+step));return n}
function keepWave(){
  const s=activeBg;if(!s||s.stopping||!audioCtx||!s.waveGain)return;const now=audioCtx.currentTime;if(s.waveEndTime&&s.waveEndTime-now>900)return;
  const g=s.waveGain.gain;let t,cur;if(s.waveEndTime&&s.waveEndTime>now){t=s.waveEndTime;cur=s.waveLastLevel}else{g.cancelScheduledValues(now);t=now;cur=s.waveLastLevel}
  const horizon=now+2700;while(t<horizon){const dur=15+Math.random()*75,nxt=nextWaveLevel(cur,.35),steps=Math.max(8,Math.ceil(dur*2)),curve=new Float32Array(steps+1);for(let i=0;i<=steps;i++){const u=i/steps,ease=.5-.5*Math.cos(Math.PI*u),lv=cur+(nxt-cur)*ease;curve[i]=Math.max(.00001,lv*lv)}g.setValueCurveAtTime(curve,t,dur);t+=dur;cur=nxt}
  s.waveEndTime=t;s.waveLastLevel=cur;
}
function destroyBgSession(s){
  clearTimeout(s.stopTimer);closingSessions.delete(s);
  if(s.streamNode){try{s.streamNode.port.postMessage('stop')}catch(e){}try{s.streamNode.onaudioprocess=null}catch(e){}try{s.streamNode.disconnect()}catch(e){}}
  s.nodes.forEach(n=>{try{n.stop()}catch(e){}try{n.disconnect()}catch(e){}});[s.waveGain,s.userGain,s.fadeGain].forEach(g=>{if(g)try{g.disconnect()}catch(e){}});scheduleSleep(1500);
}
function stopBg(f=.45){
  clearTimeout(previewTimer);previewTimer=null;closingSessions.forEach(destroyBgSession);if(!activeBg){scheduleSleep(1500);return}
  const s=activeBg;activeBg=null;s.stopping=true;closingSessions.add(s);
  if(audioCtx&&s.fadeGain){const now=audioCtx.currentTime,d=Math.max(.12,f);s.fadeGain.gain.cancelScheduledValues(now);s.fadeGain.gain.setValueAtTime(s.fadeGain.gain.value,now);s.fadeGain.gain.linearRampToValueAtTime(.00001,now+d);s.stopTimer=setTimeout(()=>destroyBgSession(s),(d+.05)*1000)}else destroyBgSession(s);
}
async function startBg(f=.6){
  const type=currentNoise;stopBg(.25);if(type==='none'){scheduleSleep(1500);return}wakeAudio();if(!audioCtx)return;
  const now=audioCtx.currentTime,base=BG_BASE_GAIN[type]||0,wg=audioCtx.createGain(),ug=audioCtx.createGain(),fg=audioCtx.createGain(),iw=.8+Math.random()*.2;
  wg.gain.setValueAtTime(iw*iw,now);ug.gain.setValueAtTime(Math.max(.00001,base*maxNoiseVolume),now);fg.gain.setValueAtTime(.00001,now);fg.gain.linearRampToValueAtTime(1,now+Math.max(.2,f));
  wg.connect(ug);ug.connect(fg);fg.connect(bgBusNode);const s={type,waveGain:wg,userGain:ug,fadeGain:fg,streamNode:null,nodes:[],stopping:false,waveEndTime:0,waveLastLevel:iw,stopTimer:null};
  activeBg=s;keepWave();
  if(type==='brown'||type==='rain'){const ok=await ensureNoiseWorklet();if(activeBg!==s||s.stopping){destroyBgSession(s);return}const sn=ok?new AudioWorkletNode(audioCtx,'flow-noise-processor',{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{mode:type}}):createFallbackStreamNode(type);const hp=audioCtx.createBiquadFilter(),lp=audioCtx.createBiquadFilter();hp.type='highpass';hp.frequency.setValueAtTime(type==='rain'?260:140,audioCtx.currentTime);lp.type='lowpass';lp.frequency.setValueAtTime(type==='rain'?2400:950,audioCtx.currentTime);sn.connect(hp);hp.connect(lp);lp.connect(wg);s.streamNode=sn;s.nodes.push(hp,lp)}
  else if(type==='drone'){[261.63,392,523.25].forEach(fr=>{const o=audioCtx.createOscillator();o.type='sine';o.frequency.setValueAtTime(fr,now);o.connect(wg);o.start(now);s.nodes.push(o)})}
}
function previewBg(isStillWorkingFn){
  startBg(.4);
  previewTimer=setTimeout(()=>{if(!isStillWorkingFn?.())stopBg(.45)},2500);
}

function stopSignalNodeList(list){
  list.forEach(({osc,gain})=>{try{osc.onended=null}catch(e){}try{if(audioCtx){const now=audioCtx.currentTime;gain.gain.cancelScheduledValues(now);gain.gain.setValueAtTime(Math.max(.00001,gain.gain.value),now);gain.gain.linearRampToValueAtTime(.000001,now+.03);osc.stop(now+.04)}else osc.stop()}catch(e){}setTimeout(()=>{try{osc.disconnect()}catch(e){}try{gain.disconnect()}catch(e){}},60)});
}
function clearManualSignal(){if(manualSignalNodes.length){stopSignalNodeList(manualSignalNodes);manualSignalNodes=[]}}
function clearScheduledSignal(){if(scheduledSignalNodes.length){stopSignalNodeList(scheduledSignalNodes);scheduledSignalNodes=[]}scheduledDeadlineMs=0}
function isDeadlineMatched(now=Date.now()){return scheduledDeadlineMs>0&&Math.abs(now-scheduledDeadlineMs)<1200}

function playSignal(delaySec=0,sched=false){
  if(!sched&&previewTimer)stopBg(.2);
  sched?clearScheduledSignal():clearManualSignal();if(signalVolume<=0)return;
  if(delaySec<=.05){window.FlowWorkspace?.emit('media:duck',{hold:2200});window.FlowMedia?.duck?.(2200)}
  wakeAudio();if(!audioCtx)return;const bt=audioCtx.currentTime+Math.max(0,delaySec),sc=signalVolume*signalVolume,cr=[];
  const trig=(fr,tp,off,amp,att,dur)=>{const o=audioCtx.createOscillator(),g=audioCtx.createGain(),t=bt+off,a=Math.max(.05,att),re=t+dur;o.type=tp;o.frequency.setValueAtTime(fr,t);g.gain.setValueAtTime(.00001,t);g.gain.linearRampToValueAtTime(Math.max(.0001,amp*sc),t+a);g.gain.exponentialRampToValueAtTime(.0001,re);g.gain.linearRampToValueAtTime(.000001,re+.04);o.connect(g);g.connect(signalBusNode);const en={osc:o,gain:g};cr.push(en);o.onended=()=>{if(sched)scheduledSignalNodes=scheduledSignalNodes.filter(x=>x!==en);else manualSignalNodes=manualSignalNodes.filter(x=>x!==en);try{o.disconnect()}catch(e){}try{g.disconnect()}catch(e){}if(!manualSignalNodes.length&&!scheduledSignalNodes.length&&!activeBg)scheduleSleep(1500)};o.start(t);o.stop(re+.06)};
  if(currentSignal==='gong')[220,277.18,329.63,440].forEach((f,i)=>trig(f,'sine',i*.14,.24,.08,2.8));
  else if(currentSignal==='bowl')[[174,.42,5],[175.4,.28,4.8],[478.5,.18,3.4],[922,.08,2]].forEach(([f,a,d])=>trig(f,'sine',0,a,.18,d));
  else if(currentSignal==='chime')[659.25,783.99,987.77,1318.5].forEach((f,i)=>trig(f,'sine',i*.2,.28,.05,1.6));
  else if(currentSignal==='pulse')[0,.36,.72].forEach(o=>trig(440,'sine',o,.38,.05,.32));
  if(sched){scheduledSignalNodes=cr;scheduledDeadlineMs=Date.now()+Math.max(0,delaySec)*1000}else manualSignalNodes=cr;
}

async function setWakeLock(a){
  try{
    if(a&&'wakeLock'in navigator&&!wakeLock){wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>wakeLock=null)}
    else if(!a&&wakeLock){wakeLock.release();wakeLock=null}
  }catch(e){}
}

let unifiedSessions=[],logContainers=new Set(),
logClearArmed=false,logClearT=null,armedLogId='',rowArmT=null,holdT=null,holdX=0,holdY=0;

function parseLegacySec(str){
  if(typeof str!=='string')return 0;
  const p=str.split(':').map(Number);
  if(p.length===3)return(p[0]||0)*3600+(p[1]||0)*60+(p[2]||0);
  if(p.length===2)return(p[0]||0)*60+(p[1]||0);
  return 0;
}

function loadUnifiedSessions(){
  try{
    const raw=localStorage.getItem(UNIFIED_LOG_KEY);
    if(raw){
      const arr=JSON.parse(raw);
      if(Array.isArray(arr)){unifiedSessions=arr.slice(0,80);return}
    }
    const migrated=[];
    const flRaw=JSON.parse(localStorage.getItem(LEGACY_FLOW_KEY)||'null');
    if(flRaw&&Array.isArray(flRaw.sessions)){
      flRaw.sessions.forEach((s,idx)=>{
        const ws=typeof s.workSec==='number'?s.workSec:parseLegacySec(s.work);
        const rs=typeof s.restSec==='number'?s.restSec:parseLegacySec(s.rest);
        migrated.push({id:'mig_f_'+idx+'_'+Date.now(),mode:'flow',workSec:ws,restSec:rs,restPending:false,ts:Date.now()-idx*60000});
      });
    }
    const pmRaw=JSON.parse(localStorage.getItem(LEGACY_POMO_KEY)||'null');
    if(pmRaw&&Array.isArray(pmRaw.sessions)){
      pmRaw.sessions.forEach((s,idx)=>{
        const ws=typeof s.workSec==='number'?s.workSec:parseLegacySec(s.work);
        const rs=typeof s.restSec==='number'?s.restSec:parseLegacySec(s.rest);
        migrated.push({id:'mig_p_'+idx+'_'+Date.now(),mode:'pomodoro',workSec:ws,restSec:rs,restPending:false,ts:Date.now()-(idx+100)*60000});
      });
    }
    unifiedSessions=migrated.slice(0,80);
    saveUnifiedSessions();
  }catch(e){}
}

function saveUnifiedSessions(){
  try{localStorage.setItem(UNIFIED_LOG_KEY,JSON.stringify(unifiedSessions.slice(0,80)))}catch(e){}
}

function addSessionEntry({mode='flow',workSec=0,restSec=0,restPending=false}){
  const id='s_'+Date.now()+'_'+Math.random().toString(36).slice(2,6);
  unifiedSessions.unshift({
    id,
    mode:mode==='pomodoro'?'pomodoro':'flow',
    workSec:Math.max(0,Math.round(Number(workSec)||0)),
    restSec:Math.max(0,Math.round(Number(restSec)||0)),
    restPending:Boolean(restPending),
    ts:Date.now()
  });
  if(unifiedSessions.length>80)unifiedSessions.length=80;
  saveUnifiedSessions();
  renderAllLogs();
  return id;
}

function updateSessionRest(id,restSec,restPending=false){
  if(!id)return;
  const item=unifiedSessions.find(x=>x.id===id);
  if(!item)return;
  item.restSec=Math.max(0,Math.round(Number(restSec)||0));
  item.restPending=Boolean(restPending);
  saveUnifiedSessions();
  renderAllLogs();
}

function renderLogInto(box){
  if(!box)return;
  if(!unifiedSessions.length){
    box.innerHTML='<div class="fw-t-lempty"><div>Завершённые сессии появятся здесь</div><div class="fw-t-ltip">Удерживайте строку для удаления</div></div>';
    return;
  }
  const totW=unifiedSessions.reduce((a,s)=>a+(s.workSec||0),0);
  const totR=unifiedSessions.reduce((a,s)=>a+(s.restSec||0),0);
  const rowsHtml=unifiedSessions.map(s=>{
    const armed=s.id===armedLogId;
    const isPomo=s.mode==='pomodoro';
    const tag=`<span class="fw-t-ltag ${isPomo?'pomo':'flow'}">${isPomo?'🍅 Помидоро':'🌊 Поток'}</span>`;
    const wStr=formatTime(s.workSec*1000);
    const rStr=s.restPending?'идёт отдых...':(s.restSec>0?formatTime(s.restSec*1000):'без отдыха');
    const right=armed
      ?`<button type="button" class="fw-t-mini del" data-del-sid="${s.id}">Удалить</button>`
      :`<span>Фокус: ${wStr} → Отдых: ${rStr}</span>`;
    return`<div class="fw-t-litem${armed?' armed':''}" data-sid="${s.id}">${tag}${right}</div>`;
  }).join('');

  box.innerHTML=`<div class="fw-t-lhdr"><div class="fw-t-lstats">`+
    `<span>Сессий: <span class="st-c">${unifiedSessions.length}</span></span>`+
    `<span>· Фокус: <span class="st-w">${formatSpan(totW)}</span></span>`+
    `<span>· Отдых: <span class="st-r">${formatSpan(totR)}</span></span>`+
    `</div><button type="button" class="fw-t-mini ${logClearArmed?'warn':''}" data-ulog-clr="1">${logClearArmed?'Точно?':'Очистить'}</button></div>`+
    `<div class="fw-t-llist">${rowsHtml}<div class="fw-t-ltip">Удерживайте строку для удаления</div></div>`;

  const clrBtn=box.querySelector('[data-ulog-clr]');
  if(clrBtn)clrBtn.onclick=()=>{
    clearTimeout(holdT);clearTimeout(rowArmT);armedLogId='';
    if(!logClearArmed){
      logClearArmed=true;renderAllLogs();clearTimeout(logClearT);
      logClearT=setTimeout(()=>{logClearArmed=false;if(unifiedSessions.length)renderAllLogs()},3000);
      return;
    }
    logClearArmed=false;unifiedSessions=[];saveUnifiedSessions();renderAllLogs();
  };
  const listEl=box.querySelector('.fw-t-llist');
  if(listEl)listEl.addEventListener('scroll',()=>{clearTimeout(holdT);holdT=null});
  box.querySelectorAll('[data-del-sid]').forEach(btn=>{
    btn.onclick=e=>{
      e.stopPropagation();
      const sid=btn.dataset.delSid;
      clearTimeout(rowArmT);armedLogId='';
      unifiedSessions=unifiedSessions.filter(x=>x.id!==sid);
      saveUnifiedSessions();renderAllLogs();
    };
  });
  box.querySelectorAll('[data-sid]').forEach(row=>{
    const sid=row.dataset.sid;
    row.addEventListener('pointerdown',e=>{
      if(e.target.closest('button')||sid===armedLogId)return;
      clearTimeout(holdT);holdX=e.clientX;holdY=e.clientY;
      holdT=setTimeout(()=>{
        holdT=null;logClearArmed=false;armedLogId=sid;triggerVibe(45);renderAllLogs();
        clearTimeout(rowArmT);rowArmT=setTimeout(()=>{if(armedLogId===sid){armedLogId='';renderAllLogs()}},3500);
      },550);
    });
    row.addEventListener('pointermove',e=>{if(holdT&&(Math.abs(e.clientX-holdX)>10||Math.abs(e.clientY-holdY)>10)){clearTimeout(holdT);holdT=null}});
    row.addEventListener('pointerup',()=>{clearTimeout(holdT);holdT=null});
    row.addEventListener('pointercancel',()=>{clearTimeout(holdT);holdT=null});
    row.addEventListener('contextmenu',e=>e.preventDefault());
  });
}

function renderAllLogs(){logContainers.forEach(renderLogInto)}
function attachLogContainer(el){
  if(!el)return;
  logContainers.add(el);
  renderLogInto(el);
}
function renderTabs(){
  if(!dom.switchBar)return;
  dom.switchBar.innerHTML=[...modes.values()].map(m=>{
    const act=m.id===activeMode,cls=act?(m.id==='pomodoro'?'pomo-active':'active'):'';
    return`<button type="button" class="fw-t-swbtn ${cls}" data-sw-mode="${m.id}">${m.label}</button>`;
  }).join('');
  dom.switchBar.querySelectorAll('[data-sw-mode]').forEach(b=>b.onclick=()=>switchMode(b.dataset.swMode));
}

function showActiveSlot(){
  if(!dom.slot)return;
  modes.forEach(m=>{
    if(m.slotEl)m.slotEl.style.display=m.id===activeMode?'flex':'none';
  });
}

function confirmModeSwitch(info,onConfirm){
  const old=document.getElementById('fw-t-confirm-modal');
  if(old)old.remove();

  const bg=document.createElement('div');
  bg.id='fw-t-confirm-modal';
  bg.className='fw-t-confirm-bg';
  bg.innerHTML=`<div class="fw-t-confirm">
    <div class="fw-t-confirm-title">${info.title||'Таймер сейчас запущен'}</div>
    <div class="fw-t-confirm-desc">${info.desc||'Остановить текущий таймер и перейти на другую вкладку?'}</div>
    <div class="fw-t-confirm-acts">
      <button type="button" class="fw-btn-sec" data-act="cancel">Остаться</button>
      <button type="button" class="fw-btn-warn" data-act="ok">${info.okLabel||'Переключить'}</button>
    </div>
  </div>`;

  const close=()=>bg.remove();
  bg.onclick=e=>{if(e.target===bg)close()};
  bg.querySelector('[data-act="cancel"]').onclick=close;
  bg.querySelector('[data-act="ok"]').onclick=()=>{close();onConfirm()};
  document.body.appendChild(bg);
}

function applySwitchMode(id,silent=false){
  modes.get(activeMode)?.onDeactivate?.();
  activeMode=id;
  if(!silent){
    try{const p=JSON.parse(localStorage.getItem(PREFS_KEY)||'{}');p.activeMode=id;localStorage.setItem(PREFS_KEY,JSON.stringify(p))}catch(e){}
  }
  renderTabs();
  showActiveSlot();
  modes.get(activeMode)?.onActivate?.();
}

function switchMode(id,silent=false){
  if(!modes.has(id)||id===activeMode)return;
  const cur=modes.get(activeMode);
  const check=!silent&&typeof cur?.canDeactivate==='function'?cur.canDeactivate():null;
  if(check){
    confirmModeSwitch(check,()=>applySwitchMode(id,silent));
    return;
  }
  applySwitchMode(id,silent);
}

function mountModeSlot(def){
  if(!dom.slot||def.mounted)return;
  def.mounted=true;
  const box=document.createElement('div');
  box.className='fw-t-slot';
  box.style.display=def.id===activeMode?'flex':'none';
  dom.slot.appendChild(box);
  def.slotEl=box;
  def.mount(box,cardEl);
}

function registerMode(def){
  if(!def||!def.id||typeof def.mount!=='function')return;
  modes.set(def.id,def);
  if(dom.slot){
    mountModeSlot(def);
    renderTabs();
    if(def.id===activeMode)def.onActivate?.();
  }
}

function mount(container,card){
  injectStyles();cardEl=card;dom.container=container;
  loadUnifiedSessions();
  try{
    const p=JSON.parse(localStorage.getItem(PREFS_KEY)||'null');
    if(p&&typeof p.activeMode==='string')activeMode=p.activeMode;
  }catch(e){}

  container.innerHTML='<div class="fw-t-shell">'+
    '<div class="fw-t-switch" data-role="switch"></div>'+
    '<div class="fw-t-slot" data-role="slot"></div>'+
  '</div>';

  dom.switchBar=container.querySelector('[data-role="switch"]');
  dom.slot=container.querySelector('[data-role="slot"]');

  modes.forEach(mountModeSlot);
  if(!modes.has(activeMode)&&modes.size)activeMode=[...modes.keys()][0];
  renderTabs();
  showActiveSlot();
  modes.get(activeMode)?.onActivate?.();
}

const unlockAll=()=>{modes.forEach(m=>m.onUnlockAudio?.());window.FlowMedia?.resumeAfterReload?.()};
document.addEventListener('pointerdown',unlockAll,{passive:true});
document.addEventListener('keydown',unlockAll,{passive:true});
document.addEventListener('visibilitychange',()=>{modes.forEach(m=>m.onVisibility?.(document.visibilityState==='visible'))});
window.addEventListener('pagehide',()=>{modes.forEach(m=>m.onPageHide?.())});

window.FlowWorkspace?.registerWidget({
  id:'timer',title:'Таймер фокуса',defaultSpan:1,defaultVisible:true,mount,
  onToggle(isVisible){if(!isVisible)modes.forEach(m=>m.onDeactivate?.())}
});

window.FlowTimerCore={
  registerMode,switchMode,getActiveMode:()=>activeMode,
  getNoise:()=>currentNoise,setNoise:v=>{currentNoise=v},
  getSignal:()=>currentSignal,setSignal:v=>{currentSignal=v},
  getNoiseVol:()=>maxNoiseVolume,setNoiseVol:v=>{
    maxNoiseVolume=v;
    if(activeBg&&activeBg.userGain&&audioCtx)activeBg.userGain.gain.setTargetAtTime(Math.max(.00001,(BG_BASE_GAIN[activeBg.type]||0)*maxNoiseVolume),audioCtx.currentTime,.04);
  },
  getSignalVol:()=>signalVolume,setSignalVol:v=>{signalVolume=v},
  wakeAudio,scheduleSleep,startBg,stopBg,previewBg,keepWave,
  playSignal,clearManualSignal,clearScheduledSignal,isDeadlineMatched,
  setWakeLock,triggerVibe,setFavicon,formatTime,formatSpan,sendNotif,
  addSessionEntry,updateSessionRest,attachLogContainer,
  paintSlider:(el,pct,c)=>{if(el)el.style.setProperty('--track-bg',`linear-gradient(to right,${c} 0%,${c} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`)}
};
})();
