(() => {
const RK='flow_radio_prefs_v1',API=['de1','fi1','nl1','at1'].map(s=>`https://${s}.api.radio-browser.info/json/stations/search`),
COUNTRIES=[['','Весь мир'],['RU','Россия'],['US','США'],['GB','Великобритания'],['DE','Германия'],['FR','Франция'],['JP','Япония'],['BY','Беларусь'],['KZ','Казахстан'],['IT','Италия'],['ES','Испания']],
GENRES=[['top','🔥 Топ',[]],['lofi','Lo-Fi',['lofi','chillhop']],['ambient','Эмбиент',['ambient','drone']],['chillout','Чилаут',['chillout','downtempo']],['focus','Фокус',['instrumental','study']],['jazz','Джаз',['jazz','smooth jazz']],['classical','Классика',['classical','piano']],['lounge','Лаунж',['lounge','bossa nova']],['synthwave','Синтвейв',['synthwave','retrowave']],['retro','80–90-е',['80s','90s']],['rock','Рок',['rock','classic rock']],['indie','Инди',['indie','indie rock']],['electronic','Электроника',['electronic','deep house']],['pop','Поп',['pop','hits']],['hiphop','Хип-хоп',['hiphop','rnb']],['blues','Блюз',['blues','soul']],['folk','Фолк',['folk','acoustic']],['meditation','Релакс',['meditation','sleep']],['news','Новости',['news','talk']]],
DICT={'лоуфай':['lofi','chillhop'],'лофай':['lofi','chillhop'],'эмбиент':['ambient','chillout'],'чилаут':['chillout','downtempo'],'спокойн':['ambient','relax'],'для работы':['lofi','instrumental'],'фокус':['focus','instrumental'],'учеб':['lofi','study'],'сон':['sleep','ambient'],'джаз':['jazz','smooth jazz'],'классик':['classical','piano'],'пианин':['piano','classical'],'ретро':['80s','90s','retro'],'синтвейв':['synthwave','retrowave'],'рок':['rock','indie'],'инди':['indie','indie rock'],'поп':['pop','hits'],'новост':['news','talk'],'электрон':['electronic','house'],'хаус':['house','deep house'],'транс':['trance'],'релакс':['relax','chillout'],'лаунж':['lounge','chillout'],'блюз':['blues','soul'],'фолк':['folk','acoustic'],'рэп':['hiphop','rap'],'рекорд':['record','рекорд'],'европа':['europa plus','европа'],'маяк':['маяк','mayak'],'вести':['вести','vesti'],'энерджи':['energy','nrj'],'дача':['дача','dacha'],'наше':['наше','nashe'],'максимум':['maximum','максимум']};

let prefs={vol:.6,current:null,favorites:[],country:''};
try{
  const s=JSON.parse(localStorage.getItem(RK)||'null');
  if(s){
    if(typeof s.vol==='number')prefs.vol=Math.max(0,Math.min(1,s.vol));
    if(s.current?.url)prefs.current=s.current;
    if(Array.isArray(s.favorites))prefs.favorites=s.favorites;
    if(typeof s.country==='string')prefs.country=s.country;
  }
}catch(e){}

let saveT=0;
const save=()=>{clearTimeout(saveT);saveT=setTimeout(()=>{try{localStorage.setItem(RK,JSON.stringify(prefs))}catch(e){}},250)};

const rAudio=new Audio();rAudio.preload='none';rAudio.volume=prefs.vol;
let rPlaying=false,rBuf=false,genre='',results=[],searching=false,verifying=false,err='',fastMirror=null,runId=0,rShuffle=false,isHidden=document.hidden,cDropOpen=false,addUrlOpen=false,addUrlErr='',wantAutoResume=localStorage.getItem('flow_media_playing')==='radio';
let probeControllers=new Set();
const qCache=new Map(),hCache=new Map();

let headerBox=null,favRadioCol=null,favMusicCol=null,paneRadio=null;

function isMediaUiVisible(){
  const cfg=window.FlowWorkspace?.getConfig?.();
  if(!cfg||!cfg.visible)return true;
  return Boolean(cfg.visible['media-header']||cfg.visible['radio']||cfg.visible['player']);
}

function abortActiveProbes(){
  probeControllers.forEach(c=>{try{c.abort()}catch(e){}});
  probeControllers.clear();
  verifying=false;
}

function attachSafeImgFallback(root){
  if(!root||root.dataset.imgGuard)return;
  root.dataset.imgGuard='1';
  root.addEventListener('error',e=>{
    const img=e.target;
    if(img&&img.tagName==='IMG'){
      img.style.display='none';
      if(img.nextElementSibling)img.nextElementSibling.style.display='block';
    }
  },true);
}

function injectStyles(){
  if(document.getElementById('fw-media-styles'))return;
  const st=document.createElement('style');
  st.id='fw-media-styles';
  st.textContent=[
    'button *{pointer-events:none!important}',
    '.pc-header{display:flex;align-items:center;gap:14px;flex-wrap:wrap}',
    '.pch-id{display:flex;align-items:center;gap:11px;flex:1 1 210px;min-width:180px}',
    '.pch-cov{width:46px;height:46px;border-radius:13px;background:linear-gradient(135deg,rgba(91,155,213,.25),rgba(104,184,142,.22));border:1px solid rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;font-size:21px}',
    '.pch-cov.on{border-color:rgba(104,184,142,.65);box-shadow:0 0 18px rgba(104,184,142,.25)}',
    '.pch-cov img{width:100%;height:100%;object-fit:cover}',
    '.pch-info{flex:1;min-width:0;text-align:left}',
    '.pch-title{font-size:14px;line-height:1.35;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pch-sub{font-size:11px;line-height:1.3;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}',
    '.pch-fav{width:34px;height:36px;padding:0;font-size:15px;border-radius:10px;background:rgba(255,255,255,.05);border:1px solid var(--brd);color:var(--muted);display:flex;align-items:center;justify-content:center;flex-shrink:0;z-index:2}',
    '.pch-fav.saved{color:#e5c05b;border-color:rgba(229,192,91,.45);background:rgba(229,192,91,.12)}',
    '.pch-mid{flex:2 1 260px;min-width:220px;display:flex;flex-direction:column;gap:7px}',
    '.pch-ctrl{display:flex;align-items:center;justify-content:center;gap:7px}',
    '.pch-btn{height:32px;padding:0 12px;font-size:12px;border-radius:10px;background:rgba(255,255,255,.06);border:1px solid var(--brd);color:var(--muted);display:flex;align-items:center;justify-content:center;z-index:2}',
    '.pch-btn.on{border-color:var(--rest);color:var(--text);background:rgba(104,184,142,.22)}',
    '.pch-btn.play{min-width:124px;background:linear-gradient(180deg,rgba(91,155,213,.34),rgba(91,155,213,.18));border-color:rgba(91,155,213,.6);color:#eef5fc;font-weight:600}',
    '.pch-btn.play.on{background:linear-gradient(180deg,rgba(104,184,142,.36),rgba(104,184,142,.18));border-color:rgba(104,184,142,.65);color:#eaf8f0}',
    '.pch-seek{display:flex;align-items:center;gap:9px;font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;height:16px}',
    '.pch-seek input[type="range"]{flex:1;height:14px;cursor:pointer}',
    '.pch-eq{flex:1;height:16px;display:flex;align-items:center;justify-content:center;gap:3px;padding:0 6px}',
    '.pch-eq-b{flex:1;max-width:6px;height:4px;border-radius:3px;background:rgba(255,255,255,.16);transition:height .25s}',
    '.pch-eq.on .pch-eq-b{background:linear-gradient(180deg,var(--rest),var(--work));animation:eqB var(--d,.8s) infinite ease-in-out alternate;animation-delay:var(--dl,0s)}',
    '@keyframes eqB{0%{height:4px;opacity:.5}100%{height:15px;opacity:1}}',
    '.pch-vol{flex:1 1 150px;max-width:230px;display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--muted);background:rgba(10,14,22,.45);border:1px solid var(--brd);border-radius:12px;padding:7px 11px}',
    '.pch-vol input[type="range"]{flex:1;min-width:0;cursor:pointer}',
    '.pc-fav-top{height:132px;display:grid;grid-template-columns:1fr 1fr;gap:10px}',
    '@media(max-width:600px){.pc-fav-top{grid-template-columns:1fr;height:auto}}',
    '.pc-fcol{display:flex;flex-direction:column;min-width:0;min-height:95px;max-height:132px;overflow:hidden;background:rgba(10,14,22,.42);border:1px solid rgba(255,255,255,.05);border-radius:13px;padding:6px 8px}',
    '.pc-fhdr{font-size:11px;line-height:1.3;font-weight:600;color:var(--muted);display:flex;justify-content:space-between;padding-bottom:4px;margin-bottom:4px;border-bottom:1px solid rgba(255,255,255,.06);flex-shrink:0}',
    '.pc-flist{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:4px;padding-right:2px;-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 14px),transparent 100%);mask-image:linear-gradient(to bottom,#000 calc(100% - 14px),transparent 100%)}',
    '.pc-flist::after{content:"";display:block;min-height:14px;flex-shrink:0}',
    '.pc-fitem{height:27px;min-height:27px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:5px;padding:0 8px;border-radius:7px;background:rgba(255,255,255,.035);border:1px solid transparent;font-size:11.5px;color:var(--text);cursor:pointer}',
    '.pc-fitem:hover{background:rgba(255,255,255,.065)}',
    '.pc-fitem.active{border-color:rgba(104,184,142,.55);background:rgba(104,184,142,.15)}',
    '.pc-fname{flex:1;min-width:0;line-height:1.35;padding:1px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:left}',
    '.pc-fdel{padding:3px 6px;font-size:11px;border-radius:5px;background:transparent;border:none;color:#e5c05b;flex-shrink:0;z-index:2}',
    '.pc-fempty{height:100%;display:flex;align-items:center;justify-content:center;font-size:11px;color:var(--muted);opacity:.75}',
    '.pc-pane{display:flex;flex-direction:column;gap:8px;min-width:0;height:100%;min-height:360px;max-height:540px;position:relative}',
    '.pc-pane.drag-over{border-color:var(--rest);box-shadow:0 0 0 2px rgba(104,184,142,.35)}',
    '.pc-phdr{display:flex;align-items:center;justify-content:space-between;font-size:13px;line-height:1.3;font-weight:600;color:var(--text);padding:0 2px;flex-shrink:0}',
    '.pc-pbadge{font-size:11px;font-weight:500;color:var(--muted);background:rgba(255,255,255,.06);padding:2px 8px;border-radius:8px}',
    '.pc-body{flex:1;min-height:0;display:flex;flex-direction:column;gap:7px;overflow:hidden}',
    '.pc-top-slot{min-height:78px;display:flex;flex-direction:column;justify-content:space-between;gap:6px;flex-shrink:0;position:relative;z-index:4}',
    '.pc-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:4px;padding:6px 4px 0 0;border-top:1px solid rgba(255,255,255,.06);-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 22px),transparent 100%);mask-image:linear-gradient(to bottom,#000 calc(100% - 22px),transparent 100%)}',
    '.pc-list::after{content:"";display:block;min-height:24px;flex-shrink:0}',
    '.pc-item{height:42px;min-height:42px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 9px;border-radius:10px;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.04);cursor:pointer}',
    '.pc-item:hover{background:rgba(255,255,255,.06)}',
    '.pc-item.active{border-color:rgba(104,184,142,.55);background:rgba(104,184,142,.15)}',
    '.r-thumb{width:26px;height:26px;border-radius:7px;background:rgba(255,255,255,.06);display:flex;align-items:center;justify-content:center;overflow:hidden;flex-shrink:0;font-size:12px;position:relative}',
    '.r-thumb img{width:100%;height:100%;object-fit:cover}',
    '.r-ok{position:absolute;bottom:-1px;right:-1px;width:7px;height:7px;border-radius:50%;background:var(--rest);border:1px solid #0d1015}',
    '.pc-itxt{flex:1;min-width:0;text-align:left;display:flex;flex-direction:column;justify-content:center;gap:1px}',
    '.pc-iname{font-size:12px;line-height:1.35;font-weight:500;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pc-isub{font-size:10px;line-height:1.3;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pc-star{padding:6px 8px;font-size:14px;border-radius:7px;background:transparent;border:none;color:var(--muted);flex-shrink:0;z-index:2}',
    '.pc-star.saved{color:#e5c05b}',
    '.pc-empty{height:100%;min-height:60px;display:flex;align-items:center;justify-content:center;font-size:12px;line-height:1.4;color:var(--muted);text-align:center;padding:0 12px}',
    '.r-frow{display:flex;gap:5px;align-items:center;flex-shrink:0;position:relative;z-index:5}',
    '.r-cwrap{position:relative;flex-shrink:0}',
    '.r-cbtn{height:30px;background:rgba(0,0,0,.42);border:1px solid var(--brd);border-radius:8px;padding:0 9px;font-size:11.5px;color:var(--text);display:flex;align-items:center;gap:6px;white-space:nowrap;z-index:2}',
    '.r-cbtn:hover{border-color:rgba(255,255,255,.22)}',
    '.r-cmenu{position:absolute;top:34px;left:0;z-index:50;min-width:155px;max-height:240px;overflow-y:auto;background:#151a24;border:1px solid rgba(255,255,255,.16);border-radius:10px;padding:4px;box-shadow:0 10px 28px rgba(0,0,0,.6);display:flex;flex-direction:column;gap:2px}',
    '.r-copt{padding:5px 9px;border-radius:7px;font-size:11.5px;line-height:1.3;color:var(--text);text-align:left;background:transparent;border:none;width:100%}',
    '.r-copt:hover{background:rgba(255,255,255,.08)}',
    '.r-copt.active{background:rgba(91,155,213,.26);color:#eef5fc;font-weight:500}',
    '.r-inp{height:30px;flex:1;min-width:0;background:rgba(0,0,0,.35);border:1px solid var(--brd);border-radius:8px;padding:0 9px;font-size:12px;color:var(--text);outline:none;-webkit-user-select:text;user-select:text}',
    '.r-inp:focus{border-color:var(--work)}',
    '.r-sbtn{height:30px;padding:0 10px;font-size:11.5px;border-radius:8px;background:rgba(91,155,213,.22);border:1px solid rgba(91,155,213,.5);color:var(--text);flex-shrink:0;z-index:2}',
    '.r-ubtn{height:30px;padding:0 9px;font-size:11.5px;font-weight:500;border-radius:8px;background:rgba(104,184,142,.2);border:1px solid rgba(104,184,142,.5);color:#eaf8f0;flex-shrink:0;z-index:2}',
    '.r-ubtn.on{background:rgba(104,184,142,.35);border-color:var(--rest)}',
    '.r-ubox{background:rgba(10,14,22,.62);border:1px solid rgba(104,184,142,.4);border-radius:11px;padding:7px;display:flex;flex-direction:column;gap:5px;flex-shrink:0}',
    '.r-urow{display:flex;gap:5px;align-items:center}',
    '.r-uerr{font-size:11px;color:var(--w2);text-align:left;padding:0 2px}',
    '.r-genres{display:flex;flex-wrap:wrap;gap:4px;flex-shrink:0}',
    '.r-gchip{padding:4px 7px;font-size:10.5px;line-height:1.25;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--brd);color:var(--muted);white-space:nowrap;flex:1 0 auto;text-align:center;z-index:2}',
    '.r-gchip.active{border-color:var(--rest);color:var(--text);background:rgba(104,184,142,.22)}'
  ].join('');
  document.head.appendChild(st);
}

function setHealthCache(u,status){
  if(hCache.size>=200&&!hCache.has(u))hCache.delete(hCache.keys().next().value);
  hCache.set(u,status);
}
function purgeDeadUrl(u){
  if(!u)return;setHealthCache(u,false);
  results=results.filter(x=>x.url!==u);
  for(const[k,list]of qCache.entries())qCache.set(k,list.filter(x=>x.url!==u));
}

let duckMult=1,duckRaf=0,duckTimer=0;
function applyEffVol(){
  const v=Math.max(0,Math.min(1,prefs.vol*duckMult));
  rAudio.volume=v;
  window.FlowMedia?.musicCtrl?.setVol(v);
}
function animDuck(target,ms){
  cancelAnimationFrame(duckRaf);clearTimeout(duckRaf);
  if(document.hidden){duckMult=target;applyEffVol();return}
  const s=duckMult,t0=performance.now();
  const step=now=>{
    const k=Math.min(1,(now-t0)/ms);duckMult=s+(target-s)*(k*(2-k));
    applyEffVol();if(k<1)duckRaf=requestAnimationFrame(step);
  };
  duckRaf=requestAnimationFrame(step);
}
function triggerDuck(hold=2200){
  if(!window.FlowMedia?.isAnyPlaying())return;
  clearTimeout(duckTimer);animDuck(.15,220);
  duckTimer=setTimeout(()=>animDuck(1,500),hold);
}

try{
  const op=HTMLAudioElement.prototype.play;
  HTMLAudioElement.prototype.play=function(){
    if(this!==rAudio&&!this.dataset?.flowMusic)triggerDuck(2200);
    return op.apply(this,arguments);
  };
}catch(e){}

function tryResumeRadio(){
  if(!wantAutoResume||!prefs.current||rPlaying||!isMediaUiVisible())return;
  if(!rAudio.src||rAudio.src===location.href)rAudio.src=prefs.current.url;
  applyEffVol();
  rAudio.play().then(()=>{wantAutoResume=false;rBuf=false;rPlaying=true;err='';renderAll()})
    .catch(e=>{if(e?.name!=='NotAllowedError')wantAutoResume=false});
}
document.addEventListener('click',tryResumeRadio,{passive:true});
document.addEventListener('keydown',tryResumeRadio,{passive:true});

window.FlowMedia={
  activeSource:'radio',
  musicCtrl:null,
  duck:triggerDuck,
  getVol:()=>prefs.vol*duckMult,
  setVol:v=>{prefs.vol=Math.max(0,Math.min(1,v));applyEffVol();save();syncVolUI()},
  isAnyPlaying:()=>rPlaying||(window.FlowMedia.musicCtrl?.isPlaying()||false),
  stopRadio:(keepFlag=false)=>{
    wantAutoResume=false;
    if(!keepFlag)try{localStorage.setItem('flow_media_playing','')}catch(e){}
    if(rPlaying||rBuf){rAudio.pause();rAudio.removeAttribute('src');rAudio.load();rPlaying=false;rBuf=false}
  },
  stopMusic:(keepFlag=false)=>{
    window._wantMusicResume=false;
    if(!keepFlag)try{localStorage.setItem('flow_media_playing','')}catch(e){}
    window.FlowMedia.musicCtrl?.stop();
  },
  stopAll:()=>{
    window.FlowMedia.stopRadio();
    window.FlowMedia.stopMusic();
    renderAll();
  },
  resumeAfterReload:tryResumeRadio,
  refresh:()=>{if(!isHidden)renderAll()}
};

window.FlowWorkspace?.on('media:duck',p=>triggerDuck(p?.hold||2200));
window.FlowWorkspace?.on('workspace:dnd',p=>{if(p?.enabled)window.FlowMedia.stopAll()});

document.addEventListener('visibilitychange',()=>{isHidden=document.hidden;if(!isHidden)renderAll()});
document.addEventListener('click',e=>{
  if(cDropOpen&&!e.target.closest('.r-cwrap')&&paneRadio){
    cDropOpen=false;const m=paneRadio.querySelector('.r-cmenu');if(m)m.remove();
  }
});
document.addEventListener('keydown',e=>{
  if(!isMediaUiVisible())return;
  const tag=document.activeElement?.tagName;
  if(tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA'||tag==='BUTTON'||document.activeElement?.isContentEditable)return;
  const mc=window.FlowMedia.musicCtrl,isM=window.FlowMedia.activeSource==='music'&&mc?.hasTracks();
  if(e.code==='Space'){e.preventDefault();isM?mc.togglePlay():toggleRadioPlay()}
  else if(e.code==='ArrowRight'){e.preventDefault();isM?mc.next():stepRadio(1)}
  else if(e.code==='ArrowLeft'){e.preventDefault();isM?mc.prev():stepRadio(-1)}
});
const esc=s=>String(s||'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])),
safeImg=u=>typeof u==='string'&&u.trim().startsWith('https://')?u.trim():'',
isFav=u=>prefs.favorites.some(s=>s.url===u),
toggleFav=(s,e)=>{
  if(e)e.stopPropagation();if(!s)return;
  const i=prefs.favorites.findIndex(x=>x.url===s.url);
  i>=0?prefs.favorites.splice(i,1):prefs.favorites.unshift({name:s.name,url:s.url,tag:s.tag||'',cc:s.cc||'',logo:s.logo||''});
  save();renderAll();
};

function addCustomStation(rawUrl,rawName){
  const u=(rawUrl||'').trim();
  if(!/^https?:\/\/.+/i.test(u)){addUrlErr='Введите ссылку с http:// или https://';renderRadioPane(false);return}
  let fn='Моё радио';
  try{const h=new URL(u).hostname.replace(/^www\./,'');if(h)fn=h}catch(e){}
  const stObj={name:(rawName||'').trim()||fn,url:u,tag:'Свой поток',cc:'',logo:''},
  ex=prefs.favorites.findIndex(x=>x.url===u);
  if(ex>=0)prefs.favorites.splice(ex,1);
  prefs.favorites.unshift(stObj);save();addUrlOpen=false;addUrlErr='';playSt(stObj);
}

function playSt(s){
  if(!s?.url)return;wantAutoResume=false;
  window.FlowMedia.stopMusic(true);window.FlowMedia.activeSource='radio';
  err='';prefs.current=s;save();
  try{localStorage.setItem('flow_media_playing','radio')}catch(e){}
  rAudio.src=s.url;applyEffVol();rBuf=true;rPlaying=true;renderAll();
  rAudio.play().catch(()=>{
    rPlaying=false;rBuf=false;purgeDeadUrl(s.url);
    try{localStorage.setItem('flow_media_playing','')}catch(e){}
    err='Поток недоступен — удалён';renderAll();
  });
}

function toggleRadioPlay(){
  if(!prefs.current){
    prefs.favorites.length?playSt(prefs.favorites[0]):results.length?playSt(results[0]):loadGenre('top',true);
    return;
  }
  if(rPlaying||rBuf){window.FlowMedia.stopRadio();renderAll()}
  else playSt(prefs.current);
}

function stepRadio(dir){
  const pool=results.length?results:prefs.favorites;if(!pool.length)return;
  if(rShuffle&&pool.length>1){playSt(pool[Math.floor(Math.random()*pool.length)]);return}
  const idx=prefs.current?pool.findIndex(x=>x.url===prefs.current.url):-1;
  playSt(pool[(idx+dir+pool.length)%pool.length]);
}

rAudio.addEventListener('playing',()=>{rBuf=false;rPlaying=true;err='';if(prefs.current)setHealthCache(prefs.current.url,true);renderAll()});
rAudio.addEventListener('waiting',()=>{if(rPlaying){rBuf=true;renderHeader()}});
rAudio.addEventListener('error',()=>{
  if(rPlaying){
    rPlaying=false;rBuf=false;if(prefs.current)purgeDeadUrl(prefs.current.url);
    try{localStorage.setItem('flow_media_playing','')}catch(e){}
    err='Поток недоступен — удалён';renderAll();
  }
});

async function fetchFast(q){
  const ms=fastMirror?[fastMirror]:API;
  try{
    return await Promise.any(ms.map(async m=>{
      const c=new AbortController(),t=setTimeout(()=>c.abort(),4500);
      try{
        const r=await fetch(m+q,{signal:c.signal});clearTimeout(t);
        if(!r.ok)throw 0;const j=await r.json();if(!Array.isArray(j))throw 0;
        fastMirror=m;return j;
      }catch(e){clearTimeout(t);throw e}
    }));
  }catch(e){if(fastMirror){fastMirror=null;return fetchFast(q)}return null}
}

// Сетевая проверка потока без утечки Audio-дескрипторов и скачивания бесконечного трафика
function probe(u,ms=3500){
  if(hCache.has(u))return Promise.resolve(hCache.get(u));
  const ctrl=new AbortController();
  probeControllers.add(ctrl);
  const t=setTimeout(()=>ctrl.abort(),ms);
  return fetch(u,{method:'GET',signal:ctrl.signal,cache:'no-store'})
    .then(res=>{
      const ct=(res.headers.get('content-type')||'').toLowerCase();
      const ok=res.ok&&!ct.includes('text/html');
      ctrl.abort();
      setHealthCache(u,ok);
      return ok;
    })
    .catch(err=>{
      // При блокировке CORS браузером оставляем поток доступным для <audio> тега
      if(err?.name==='TypeError'){
        setHealthCache(u,true);
        return true;
      }
      setHealthCache(u,false);
      return false;
    })
    .finally(()=>{
      clearTimeout(t);
      probeControllers.delete(ctrl);
    });
}

async function verifyBatch(list,id){
  const target=list.slice(0,8);
  if(!target.length){verifying=false;renderHeader();return}
  verifying=true;renderHeader();let i=0;
  await Promise.all(Array.from({length:Math.min(2,target.length)},async()=>{
    while(i<target.length){
      if(id!==runId)return;const s=target[i++],ok=await probe(s.url);if(id!==runId)return;
      if(!ok){purgeDeadUrl(s.url);if(!results.length&&!err)err='Рабочие потоки не найдены';renderRadioPane(false)}
      else if(paneRadio){const dot=paneRadio.querySelector('[data-ok="'+CSS.escape(s.url)+'"]');if(dot)dot.style.opacity='1'}
    }
  }));
  if(id===runId){verifying=false;renderHeader()}
}

function expand(raw){
  const c=raw.toLowerCase().trim(),t=new Set([c]);
  for(const[r,sy]of Object.entries(DICT))if(c.includes(r))sy.forEach(x=>t.add(x));
  c.split(/[\s,.-]+/).filter(w=>w.length>=3).forEach(w=>{t.add(w);for(const[r,sy]of Object.entries(DICT))if(w.includes(r))sy.forEach(x=>t.add(x))});
  return[...t].slice(0,3);
}

function norm(raw,lim=24){
  const seen=new Set(),out=[],bad=/\.(m3u8?|pls|xspf|asx)(\?|$)/i;
  for(const s of raw){
    const u=s.url_resolved||s.url;
    if(!u||!u.startsWith('https://')||bad.test(u)||seen.has(u)||hCache.get(u)===false)continue;
    seen.add(u);
    out.push({name:(s.name||'Без названия').trim(),url:u,tag:(s.tags||'').split(',')[0]||'',cc:s.countrycode||'',logo:safeImg(s.favicon)});
    if(out.length>=lim)break;
  }
  return out;
}

async function loadGenre(gid,rst=true){
  abortActiveProbes();
  const id=++runId;genre=gid;err='';const ck='g:'+prefs.country+':'+gid;
  if(qCache.has(ck)){
    searching=false;results=qCache.get(ck).filter(s=>hCache.get(s.url)!==false);
    renderRadioPane(rst);verifyBatch([...results],id);return;
  }
  searching=true;renderRadioPane(rst);
  const cc=prefs.country?'&countrycode='+encodeURIComponent(prefs.country):'',
  base='?limit=30&hidebroken=true&lastcheckok=1&is_https=true&order=clickcount&reverse=true'+cc,
  goObj=GENRES.find(g=>g[0]===gid),
  reqs=!goObj||gid==='top'?[fetchFast(base)]:goObj[2].slice(0,2).map(t=>fetchFast(base+'&tag='+encodeURIComponent(t))),
  res=await Promise.all(reqs);if(id!==runId)return;searching=false;
  if(res.every(r=>r===null)){err='Нет связи с базой радио';results=[];renderRadioPane(rst);return}
  results=norm(res.flat().filter(Boolean),24);qCache.set(ck,[...results]);
  if(!results.length)err='Станции не найдены';
  renderRadioPane(rst);verifyBatch([...results],id);
}

async function searchSt(q){
  const qt=(q||'').trim();if(!qt){loadGenre('top',true);return}
  abortActiveProbes();
  const id=++runId;genre='';err='';const ck='q:'+prefs.country+':'+qt.toLowerCase();
  if(qCache.has(ck)){
    searching=false;results=qCache.get(ck).filter(s=>hCache.get(s.url)!==false);
    renderRadioPane(true);verifyBatch([...results],id);return;
  }
  searching=true;renderRadioPane(true);
  const cc=prefs.country?'&countrycode='+encodeURIComponent(prefs.country):'',
  base='&limit=20&hidebroken=true&lastcheckok=1&is_https=true&order=clickcount&reverse=true'+cc,
  ts=expand(qt),reqs=[fetchFast('?name='+encodeURIComponent(ts[0])+base),fetchFast('?tag='+encodeURIComponent(ts[0])+base)];
  if(ts[1])reqs.push(fetchFast('?name='+encodeURIComponent(ts[1])+base));
  const res=await Promise.all(reqs);if(id!==runId)return;searching=false;
  if(res.every(r=>r===null)){err='Нет связи с базой радио';results=[];renderRadioPane(true);return}
  results=norm(res.flat().filter(Boolean),24);qCache.set(ck,[...results]);
  if(!results.length)err='Ничего не найдено';
  renderRadioPane(true);verifyBatch([...results],id);
}

function syncVolUI(){
  if(!headerBox)return;
  const p=Math.round(prefs.vol*100),
  bg='linear-gradient(to right,rgba(91,155,213,.85) 0%,rgba(91,155,213,.85) '+p+'%,rgba(255,255,255,.35) '+p+'%,rgba(255,255,255,.35) 100%)',
  s=headerBox.querySelector('#rVolSlider'),l=headerBox.querySelector('#rVolLabel');
  if(s){s.value=p;s.style.setProperty('--track-bg',bg)}if(l)l.textContent=p+'%';
}

const EQ_HTML=Array.from({length:24},(_,i)=>'<span class="pch-eq-b" style="--d:'+(0.55+(i%5)*0.14).toFixed(2)+'s;--dl:'+((i*0.08)%0.8).toFixed(2)+'s"></span>').join('');

function renderHeader(){
  if(!headerBox)return;
  attachSafeImgFallback(headerBox);
  const mc=window.FlowMedia.musicCtrl,isM=window.FlowMedia.activeSource==='music'&&mc?.hasTracks(),ms=isM?mc.getState():null;
  let hTitle='Музыка и Радио',hSub='Выберите трек или станцию',hLogo='',hPlaying=false,hFav=false,hCanFav=false,hShuf=false,hRep='all';
  if(isM&&ms){
    hTitle=esc(ms.name);hPlaying=ms.playing;
    hSub=hPlaying?'<span style="color:var(--rest)">Музыка · В эфире</span>':'Музыка · На паузе';
    hFav=ms.isFav;hCanFav=true;hShuf=ms.shuffle;hRep=ms.rep;
  }else{
    const cur=prefs.current;if(cur){hTitle=esc(cur.name);hLogo=safeImg(cur.logo);hFav=isFav(cur.url);hCanFav=true}
    hPlaying=rPlaying;hShuf=rShuffle;
    if(err)hSub='<span style="color:var(--w2)">'+esc(err)+'</span>';
    else if(rBuf)hSub='Радио · Подключение...';
    else if(rPlaying)hSub='<span style="color:var(--rest)">Радио · В эфире</span>';
    else if(verifying)hSub='Проверка потоков...';
    else if(cur)hSub='Радио · На паузе';
  }
  const seekHtml=isM&&ms
    ?'<div class="pch-seek"><span id="mpCur">'+ms.curStr+'</span><input type="range" id="mpSeek" min="0" max="100" step=".2" value="'+ms.pct+'"><span id="mpDur">'+ms.durStr+'</span></div>'
    :'<div class="pch-seek"><span>LIVE</span><div class="pch-eq '+(rPlaying?'on':'')+'">'+EQ_HTML+'</div><span>RADIO</span></div>',
  vp=Math.round(prefs.vol*100),
  logoHtml=hLogo?'<img src="'+esc(hLogo)+'" alt="">':'',
  favBtnHtml=hCanFav?'<button type="button" class="pch-fav '+(hFav?'saved':'')+'" id="uFavBtn">'+(hFav?'★':'☆')+'</button>':'';

  headerBox.innerHTML='<div class="pch-id"><div class="pch-cov '+(hPlaying?'on':'')+'">'+logoHtml+'<span style="display:'+(hLogo?'none':'block')+'">'+(isM?'🎵':'📻')+'</span></div>'+
    '<div class="pch-info"><div class="pch-title">'+hTitle+'</div><div class="pch-sub">'+hSub+'</div></div>'+favBtnHtml+'</div>'+
    '<div class="pch-mid"><div class="pch-ctrl"><button type="button" class="pch-btn '+(hShuf?'on':'')+'" id="uShufBtn" title="Перемешать">🔀</button>'+
    '<button type="button" class="pch-btn" id="uPrevBtn">⏮</button>'+
    '<button type="button" class="pch-btn play '+(hPlaying?'on':'')+'" id="uPlayBtn">'+(hPlaying?'⏸ Пауза':'▶ Играть')+'</button>'+
    '<button type="button" class="pch-btn" id="uNextBtn">⏭</button>'+
    '<button type="button" class="pch-btn '+(isM&&hRep==='one'?'on':'')+'" id="uRepBtn">'+(isM&&hRep==='one'?'🔂':'🔁')+'</button></div>'+
    seekHtml+'</div><div class="pch-vol"><span>🔊</span><input type="range" id="rVolSlider" min="0" max="100" value="'+vp+'"><span class="vol-val" id="rVolLabel">'+vp+'%</span></div>';

  headerBox.querySelector('#uPlayBtn').onclick=()=>isM?mc.togglePlay():toggleRadioPlay();
  headerBox.querySelector('#uPrevBtn').onclick=()=>isM?mc.prev():stepRadio(-1);
  headerBox.querySelector('#uNextBtn').onclick=()=>isM?mc.next():stepRadio(1);
  headerBox.querySelector('#uShufBtn').onclick=()=>{if(isM)mc.toggleShuffle();else{rShuffle=!rShuffle;renderHeader()}};
  headerBox.querySelector('#uRepBtn').onclick=()=>{if(isM)mc.toggleRepeat()};
  const uFav=headerBox.querySelector('#uFavBtn');
  if(uFav)uFav.onclick=e=>{if(isM)mc.toggleCurrentFav(e);else if(prefs.current)toggleFav(prefs.current,e)};
  if(isM&&ms){
    const sk=headerBox.querySelector('#mpSeek');
    if(sk){
      sk.style.setProperty('--track-bg','linear-gradient(to right,rgba(104,184,142,.85) 0%,rgba(104,184,142,.85) '+ms.pct+'%,rgba(255,255,255,.35) '+ms.pct+'%,rgba(255,255,255,.35) 100%)');
      const clr=()=>{delete sk.dataset.d};
      sk.onpointerdown=()=>{sk.dataset.d='1'};
      sk.onpointerup=sk.onpointercancel=clr;
      sk.oninput=e=>mc.seek(+e.target.value);
    }
  }
  headerBox.querySelector('#rVolSlider').oninput=e=>window.FlowMedia.setVol((+e.target.value||0)/100);
  syncVolUI();
}

function renderRadioFavTop(){
  if(!favRadioCol)return;
  const pfr=favRadioCol.querySelector('#favRadioList'),sfr=pfr?pfr.scrollTop:0,
  isM=window.FlowMedia.activeSource==='music'&&window.FlowMedia.musicCtrl?.hasTracks(),
  frHtml=!prefs.favorites.length?'<div class="pc-fempty">Нажмите ☆ или + URL</div>':
    prefs.favorites.map((s,i)=>'<div class="pc-fitem '+(!isM&&prefs.current?.url===s.url&&rPlaying?'active':'')+'" data-fi="'+i+'" title="'+esc(s.name)+'"><span class="pc-fname">'+esc(s.name)+'</span><button type="button" class="pc-fdel" data-fd="'+i+'">★</button></div>').join('');
  favRadioCol.innerHTML='<div class="pc-fhdr"><span>★ Любимое радио</span><span>'+prefs.favorites.length+'</span></div><div class="pc-flist" id="favRadioList">'+frHtml+'</div>';
  const nfr=favRadioCol.querySelector('#favRadioList');if(nfr&&sfr>0)nfr.scrollTop=sfr;
  favRadioCol.querySelectorAll('[data-fi]').forEach(el=>{
    const s=prefs.favorites[+el.dataset.fi];el.onclick=()=>playSt(s);
    el.querySelector('[data-fd]').onclick=e=>toggleFav(s,e);
  });
}

function renderRadioPane(rst=false){
  if(!paneRadio)return;
  attachSafeImgFallback(paneRadio);
  const pl=paneRadio.querySelector('#rList'),sl=!rst&&pl?pl.scrollTop:0,
  inp=paneRadio.querySelector('#rSearchInput'),sq=inp?inp.value:'',hf=document.activeElement===inp,
  unInp=paneRadio.querySelector('#rCustName'),uuInp=paneRadio.querySelector('#rCustUrl'),
  unVal=unInp?unInp.value:'',uuVal=uuInp?uuInp.value:'',
  isM=window.FlowMedia.activeSource==='music'&&window.FlowMedia.musicCtrl?.hasTracks(),
  curCN=(COUNTRIES.find(x=>x[0]===prefs.country)||COUNTRIES[0])[1],
  lHtml=searching?'<div class="pc-empty">Быстрый поиск...</div>':
    !results.length?'<div class="pc-empty">Выберите жанр или введите запрос</div>':
    results.map((s,i)=>{
      const act=!isM&&prefs.current?.url===s.url&&rPlaying,st=isFav(s.url),ok=hCache.get(s.url)===true,lg=safeImg(s.logo),
      sub=[s.cc?s.cc.toUpperCase():'',s.tag].filter(Boolean).join(' · ')||'Онлайн-поток',
      imgH=lg?'<img src="'+esc(lg)+'" loading="lazy" alt="">':'';
      return'<div class="pc-item '+(act?'active':'')+'" data-i="'+i+'"><div class="r-thumb">'+imgH+'<span style="display:'+(lg?'none':'block')+'">📻</span><span class="r-ok" data-ok="'+esc(s.url)+'" style="opacity:'+(ok?'1':'.2')+'"></span></div><div class="pc-itxt"><div class="pc-iname">'+esc(s.name)+'</div><div class="pc-isub">'+esc(sub)+'</div></div><button type="button" class="pc-star '+(st?'saved':'')+'" data-st="'+i+'">'+(st?'★':'☆')+'</button></div>';
    }).join(''),
  addBox=addUrlOpen?'<div class="r-ubox"><div class="r-urow"><input type="text" class="r-inp" id="rCustName" placeholder="Название станции" value="'+esc(unVal)+'"></div><div class="r-urow"><input type="text" class="r-inp" id="rCustUrl" placeholder="https://... ссылка на поток" value="'+esc(uuVal)+'"><button type="button" class="r-ubtn on" id="rCustSave">Добавить</button></div>'+(addUrlErr?'<div class="r-uerr">'+esc(addUrlErr)+'</div>':'')+'</div>':'',
  gHtml=GENRES.map(([id,l])=>'<button type="button" class="r-gchip '+(genre===id?'active':'')+'" data-g="'+id+'">'+esc(l)+'</button>').join('');

  paneRadio.innerHTML='<div class="pc-phdr"><span>📻 Онлайн-радио</span><span class="pc-pbadge">'+results.length+'</span></div><div class="pc-body"><div class="pc-top-slot">'+
    '<div class="r-frow"><div class="r-cwrap"><button type="button" class="r-cbtn" id="rCountryBtn"><span>'+esc(curCN)+'</span><span>▾</span></button></div>'+
    '<input type="text" class="r-inp" id="rSearchInput" placeholder="Жанр или название..." value="'+esc(sq)+'">'+
    '<button type="button" class="r-sbtn" id="rSearchBtn">Найти</button><button type="button" class="r-ubtn '+(addUrlOpen?'on':'')+'" id="rAddUrlBtn">+ URL</button></div>'+
    addBox+'<div class="r-genres">'+gHtml+'</div></div><div class="pc-list" id="rList">'+lHtml+'</div></div>';

  const cWrap=paneRadio.querySelector('.r-cwrap'),cBtn=paneRadio.querySelector('#rCountryBtn'),
  si=paneRadio.querySelector('#rSearchInput'),sb=paneRadio.querySelector('#rSearchBtn'),ub=paneRadio.querySelector('#rAddUrlBtn');

  cBtn.onclick=e=>{
    e.stopPropagation();const old=cWrap.querySelector('.r-cmenu');if(old){old.remove();cDropOpen=false;return}
    cDropOpen=true;const menu=document.createElement('div');menu.className='r-cmenu';
    menu.innerHTML=COUNTRIES.map(([c,l])=>'<button type="button" class="r-copt '+(prefs.country===c?'active':'')+'" data-cc="'+c+'">'+esc(l)+'</button>').join('');
    menu.querySelectorAll('.r-copt').forEach(opt=>{
      opt.onclick=ev=>{ev.stopPropagation();cDropOpen=false;prefs.country=opt.dataset.cc;save();si.value.trim()?searchSt(si.value):loadGenre(genre||'top',true)};
    });
    cWrap.appendChild(menu);
  };
  ub.onclick=()=>{addUrlOpen=!addUrlOpen;addUrlErr='';renderRadioPane(false);if(addUrlOpen)paneRadio.querySelector('#rCustUrl')?.focus()};
  if(addUrlOpen){
    const nIn=paneRadio.querySelector('#rCustName'),uIn=paneRadio.querySelector('#rCustUrl'),sB=paneRadio.querySelector('#rCustSave'),
    sub=()=>addCustomStation(uIn.value,nIn.value);
    sB.onclick=sub;uIn.onkeydown=e=>{if(e.key==='Enter')sub()};nIn.onkeydown=e=>{if(e.key==='Enter')uIn.focus()};
  }
  sb.onclick=()=>searchSt(si.value);si.onkeydown=e=>{if(e.key==='Enter')searchSt(si.value)};
  if(hf){si.focus();si.setSelectionRange(si.value.length,si.value.length)}
  paneRadio.querySelectorAll('.r-gchip').forEach(b=>b.onclick=()=>{si.value='';loadGenre(b.dataset.g,true)});
  paneRadio.querySelectorAll('.pc-item').forEach(el=>{
    const s=results[+el.dataset.i];el.onclick=()=>playSt(s);
    el.querySelector('[data-st]').onclick=e=>toggleFav(s,e);
  });
  const nl=paneRadio.querySelector('#rList');if(nl&&sl>0)nl.scrollTop=sl;
}

function renderAll(){
  renderHeader();
  renderRadioFavTop();
  window.FlowMedia.musicCtrl?.renderFavTop(favMusicCol);
  renderRadioPane(false);
}

window.FlowWorkspace?.registerWidget({
  id:'media-header',
  title:'Медиацентр (Плеер и Радио)',
  defaultSpan:1,
  defaultVisible:true,
  mount(container){
    injectStyles();
    headerBox=document.createElement('div');
    headerBox.className='pc-header';
    container.appendChild(headerBox);
    renderHeader();
  },
  onToggle(isVisible){
    if(!isVisible)window.FlowMedia.stopAll();
  }
});

window.FlowWorkspace?.registerWidget({
  id:'favorites',
  title:'Избранное (Радио и Музыка)',
  defaultSpan:1,
  defaultVisible:true,
  mount(container){
    injectStyles();
    const wrap=document.createElement('div');
    wrap.className='pc-fav-top';
    favRadioCol=document.createElement('div');favRadioCol.className='pc-fcol';
    favMusicCol=document.createElement('div');favMusicCol.className='pc-fcol';
    wrap.append(favRadioCol,favMusicCol);
    container.appendChild(wrap);
    renderRadioFavTop();
    window.FlowMedia.musicCtrl?.renderFavTop(favMusicCol);
  }
});

window.FlowWorkspace?.registerWidget({
  id:'radio',
  title:'Онлайн-радио',
  defaultSpan:1,
  defaultVisible:true,
  mount(container){
    injectStyles();
    paneRadio=document.createElement('div');
    paneRadio.className='pc-pane';
    container.appendChild(paneRadio);
    renderRadioPane(false);
  },
  onToggle(isVisible){
    if(!isVisible){
      runId++;
      abortActiveProbes();
      window.FlowMedia.stopRadio();
      renderHeader();
    }else if(!results.length){
      loadGenre(genre||'top',true);
    }
  }
});

setTimeout(()=>{
  const cfg=window.FlowWorkspace?.getConfig?.();
  if(!cfg||cfg.visible?.radio!==false)loadGenre('top',true);
},300);
if(wantAutoResume&&prefs.current)setTimeout(tryResumeRadio,200);
})();
