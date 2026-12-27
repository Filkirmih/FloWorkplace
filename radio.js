/**
 * Модуль «Онлайн-радио» (radio.js)
 * Стили вынесены в style.css. Кнопки управления и громкость закреплены в нижнем футере карточки.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_radio_state_v1';

    const ILOVE = 'https://www.streams.ilovemusic.de/';
  const SOMA = 'https://www.somafm.com';

  const DEFAULT_STATIONS = [
    { id: 'def_1', name: 'Lofi Hip Hop Radio',   tag: 'Chill · Beats', url: ILOVE + 'iloveradio17.mp3' },
    { id: 'def_2', name: 'Deep House Lounge',    tag: 'Deep · Club',   url: ILOVE + 'iloveradio2.mp3' },
    { id: 'def_3', name: 'Chillout & Ambient',   tag: 'Space · Relax', url: SOMA + 'groovesalad-128-mp3' },
    { id: 'def_4', name: 'Drone Zone Ambient',   tag: 'Deep Focus',    url: SOMA + 'dronezone-128-mp3' },
    { id: 'def_5', name: 'Synthwave 80s',        tag: 'Retro · Synth', url: SOMA + 'seventies-128-mp3' },
    { id: 'def_6', name: 'Jazz & Coffee',        tag: 'Smooth Jazz',   url: SOMA + 'sonicuniverse-128-mp3' }
  ];


  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') {
        return { stationId: 'def_1', volume: 0.65, custom: [] };
      }
      return {
        stationId: typeof raw.stationId === 'string' ? raw.stationId : 'def_1',
        volume: typeof raw.volume === 'number' ? Math.max(0, Math.min(1, raw.volume)) : 0.65,
        custom: Array.isArray(raw.custom) ? raw.custom.filter((x) => x && x.id && x.url) : []
      };
    } catch (e) {
      return { stationId: 'def_1', volume: 0.65, custom: [] };
    }
  }

  let st = loadState();
  const audio = new Audio();
  audio.crossOrigin = 'anonymous';
  audio.preload = 'none';
  audio.volume = st.volume;

  let isPlaying = false;
  let isBuffering = false;
  let hasError = false;
  let addOpen = false;
  let duckTimer = null;
  let dom = {};

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
    } catch (e) {}
  }

  function getStations() {
    return [...st.custom, ...DEFAULT_STATIONS];
  }

  function getCurrentStation() {
    const all = getStations();
    return all.find((s) => s.id === st.stationId) || all[0];
  }

  function paintTrack(el, pct) {
    if (!el) return;
    el.style.setProperty('--track-bg', `linear-gradient(to right,rgba(91,155,213,.85) 0%,rgba(91,155,213,.85) ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
  }

  function playStation(id) {
    if (id) st.stationId = id;
    saveState();
    const cur = getCurrentStation();
    if (!cur) return;

    window.FlowMedia?.stopPlayback?.();
    hasError = false;
    isBuffering = true;
    isPlaying = true;
    audio.src = cur.url;
    audio.volume = st.volume;
    audio.play().catch(() => {
      isPlaying = false;
      isBuffering = false;
      hasError = true;
      render();
    });
    render();
  }

  function togglePlay() {
    if (isPlaying) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      isPlaying = false;
      isBuffering = false;
      render();
    } else {
      playStation(st.stationId);
    }
  }

  function stepStation(dir) {
    const all = getStations();
    if (!all.length) return;
    const idx = all.findIndex((s) => s.id === st.stationId);
    const next = all[(idx + dir + all.length) % all.length];
    playStation(next.id);
  }

  function stopPlayback() {
    if (!isPlaying) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    isPlaying = false;
    isBuffering = false;
    render();
  }

  function duck(holdMs = 2000) {
    if (!isPlaying) return;
    clearTimeout(duckTimer);
    audio.volume = Math.max(0.05, st.volume * 0.22);
    duckTimer = setTimeout(() => {
      audio.volume = st.volume;
    }, holdMs);
  }

  audio.addEventListener('playing', () => {
    isBuffering = false;
    hasError = false;
    render();
  });

  audio.addEventListener('waiting', () => {
    isBuffering = true;
    render();
  });

  audio.addEventListener('error', () => {
    isPlaying = false;
    isBuffering = false;
    hasError = true;
    render();
  });

  window.FlowWorkspace?.on('media:duck', (d) => duck(d?.hold || 2000));

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function renderFooter() {
    if (!dom.foot) return;
    const mode = window.FlowWorkspace?.getWidgetMode?.('radio') || 'normal';
    if (mode === 'mini') {
      dom.foot.innerHTML = '';
      return;
    }

    const volPct = Math.round(st.volume * 100);
    dom.foot.innerHTML = `
      <button type="button" class="fw-btn-sec fw-r-sbtn" id="fwr-prev" title="Предыдущая станция">⏮</button>
      <button type="button" class="fw-btn-prim fw-r-play" id="fwr-play" title="Эфир / Пауза">${isPlaying ? '⏸' : '▶'}</button>
      <button type="button" class="fw-btn-sec fw-r-sbtn" id="fwr-next" title="Следующая станция">⏭</button>
      <input type="range" id="fwr-vol" min="0" max="100" value="${volPct}" title="Громкость радио">
      <button type="button" class="fw-btn-sec fw-r-add-btn" id="fwr-add-tog" title="Добавить поток по URL">${addOpen ? '✕' : '+ URL'}</button>
    `;

    dom.foot.querySelector('#fwr-prev').onclick = () => stepStation(-1);
    dom.foot.querySelector('#fwr-play').onclick = togglePlay;
    dom.foot.querySelector('#fwr-next').onclick = () => stepStation(1);
    dom.foot.querySelector('#fwr-add-tog').onclick = () => {
      addOpen = !addOpen;
      render();
    };

    const volEl = dom.foot.querySelector('#fwr-vol');
    paintTrack(volEl, volPct);
    volEl.oninput = (e) => {
      st.volume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      audio.volume = st.volume;
      paintTrack(volEl, Math.round(st.volume * 100));
      saveState();
    };
  }

  function render() {
    if (!dom.body) return;
    const cur = getCurrentStation();
    const all = getStations();

    let statusText = 'Остановлено';
    if (hasError) statusText = 'Ошибка потока';
    else if (isBuffering) statusText = 'Буферизация…';
    else if (isPlaying) statusText = 'В эфире';

    dom.body.innerHTML = `
      <div class="fw-r-mini-bar">
        <button type="button" class="fw-btn-prim fw-r-mbtn" id="fwr-m-play">${isPlaying ? '⏸' : '▶'}</button>
        <div class="fw-r-mtitle">${esc(cur?.name || 'Онлайн-радио')}</div>
        <span class="fw-r-mstat">${statusText}</span>
      </div>

      <div class="fw-r-now ${isPlaying ? 'live' : ''}">
        <div class="fw-r-now-info">
          <div class="fw-r-name">${esc(cur?.name || 'Выберите станцию')}</div>
          <div class="fw-r-tag">${esc(cur?.tag || 'Онлайн-поток')} · ${statusText}</div>
        </div>
        <div class="fw-r-eq"><span></span><span></span><span></span></div>
      </div>

      ${addOpen ? `
        <div class="fw-r-add-box">
          <input type="text" class="fw-r-inp" id="fwr-in-name" placeholder="Название станции">
          <input type="url" class="fw-r-inp" id="fwr-in-url" placeholder="https://... (MP3 / AAC поток)">
          <button type="button" class="fw-btn-prim fw-r-save-btn" id="fwr-in-save">Добавить станцию</button>
        </div>
      ` : ''}

      <div class="fw-r-list">
        ${all.map((s) => {
          const active = s.id === cur?.id;
          return `<div class="fw-r-item ${active ? 'active' : ''}" data-rid="${esc(s.id)}">
            <div class="fw-r-item-txt">
              <div class="fw-r-item-name">${active && isPlaying ? '🔊 ' : ''}${esc(s.name)}</div>
              <div class="fw-r-item-tag">${esc(s.tag || 'Свой поток')}</div>
            </div>
            ${s.isCustom ? `<button type="button" class="fw-r-del" data-rdel="${esc(s.id)}" title="Удалить">✕</button>` : ''}
          </div>`;
        }).join('')}
      </div>
    `;

    dom.body.querySelector('#fwr-m-play').onclick = (e) => {
      e.stopPropagation();
      togglePlay();
    };

    if (addOpen) {
      dom.body.querySelector('#fwr-in-save').onclick = () => {
        const name = dom.body.querySelector('#fwr-in-name').value.trim();
        const url = dom.body.querySelector('#fwr-in-url').value.trim();
        if (!name || !/^https?:\/\//i.test(url)) return;
        const id = 'cust_' + Date.now();
        st.custom.unshift({ id, name, tag: 'Свой поток', url, isCustom: true });
        addOpen = false;
        saveState();
        playStation(id);
      };
    }

    dom.body.querySelectorAll('[data-rid]').forEach((el) => {
      el.onclick = () => playStation(el.dataset.rid);
    });

    dom.body.querySelectorAll('[data-rdel]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.rdel;
        st.custom = st.custom.filter((x) => x.id !== id);
        if (st.stationId === id) st.stationId = 'def_1';
        saveState();
        render();
      };
    });

    renderFooter();
  }

  window.FlowWorkspace?.registerWidget({
    id: 'radio',
    title: 'Онлайн-радио',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 120,
    mount(container, card, foot) {
      dom.body = container;
      dom.foot = foot || null;
      render();
    },
    onResize: renderFooter
  });

  window.FlowRadio = { stopPlayback, duck };
})();
