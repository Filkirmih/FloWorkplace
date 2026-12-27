/**
 * Модуль локального медиаплеера, избранного и управления плейлистами (player.js) — Часть 1/2
 * Стили вынесены в style.css. Поддерживает 3-зонный каркас карточек и закреплённый футер транспорта.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_media_prefs_v1';
  const AUDIO_EXT_RX = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm)$/i;

  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      if (!raw || typeof raw !== 'object') {
        return { volume: 0.75, shuffle: false, repeat: false, favNames: [] };
      }
      return {
        volume: typeof raw.volume === 'number' ? Math.max(0, Math.min(1, raw.volume)) : 0.75,
        shuffle: Boolean(raw.shuffle),
        repeat: Boolean(raw.repeat),
        favNames: Array.isArray(raw.favNames) ? raw.favNames.filter((x) => typeof x === 'string') : []
      };
    } catch (e) {
      return { volume: 0.75, shuffle: false, repeat: false, favNames: [] };
    }
  }

  let prefs = loadPrefs();
  const audio = new Audio();
  audio.preload = 'metadata';
  audio.volume = prefs.volume;

  let playlist = [];
  let currentIndex = -1;
  let isPlaying = false;
  let duckTimer = null;

  const dom = {
    hdrBody: null,
    favBody: null,
    favFoot: null,
    plrBody: null,
    plrFoot: null,
    folderInput: null,
    filesInput: null
  };

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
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

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function paintTrack(el, pct, color = 'rgba(104,184,142,.85)') {
    if (!el) return;
    el.style.setProperty('--track-bg', `linear-gradient(to right,${color} 0%,${color} ${pct}%,rgba(255,255,255,.35) ${pct}%,rgba(255,255,255,.35) 100%)`);
  }

  function cleanTrackName(filename) {
    return String(filename || 'Без названия').replace(/\.[^/.]+$/, '');
  }

  function revokeOldUrls() {
    playlist.forEach((item) => {
      if (item.url) {
        try { URL.revokeObjectURL(item.url); } catch (e) {}
      }
    });
  }

  function loadFileList(fileList, append = false) {
    const files = Array.from(fileList || []).filter((f) => AUDIO_EXT_RX.test(f.name) || (f.type && f.type.startsWith('audio/')));
    if (!files.length) return;

    files.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));

    if (!append) {
      stopPlayback();
      revokeOldUrls();
      playlist = [];
      currentIndex = -1;
    }

    const added = files.map((file, i) => ({
      id: `trk_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanTrackName(file.name),
      rawName: file.name,
      url: URL.createObjectURL(file)
    }));

    playlist = [...playlist, ...added];
    renderAll();

    if (currentIndex === -1 && playlist.length > 0) {
      playTrack(0);
    }
  }

  function playTrack(idx) {
    if (idx < 0 || idx >= playlist.length) return;
    window.FlowRadio?.stopPlayback?.();

    currentIndex = idx;
    const track = playlist[currentIndex];
    audio.src = track.url;
    audio.volume = prefs.volume;
    isPlaying = true;

    audio.play().catch(() => {
      isPlaying = false;
      renderAll();
    });

    renderAll();
  }

  function togglePlay() {
    if (!playlist.length) return;
    if (currentIndex < 0) {
      playTrack(0);
      return;
    }
    if (isPlaying) {
      audio.pause();
      isPlaying = false;
    } else {
      window.FlowRadio?.stopPlayback?.();
      audio.play().catch(() => { isPlaying = false; });
      isPlaying = true;
    }
    renderAll();
  }

  function playNext(auto = false) {
    if (!playlist.length) return;
    if (auto && prefs.repeat && currentIndex >= 0) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    if (prefs.shuffle && playlist.length > 1) {
      let next = currentIndex;
      while (next === currentIndex) {
        next = Math.floor(Math.random() * playlist.length);
      }
      playTrack(next);
      return;
    }
    const nextIdx = (currentIndex + 1) % playlist.length;
    playTrack(nextIdx);
  }

  function playPrev() {
    if (!playlist.length) return;
    if (audio.currentTime > 4) {
      audio.currentTime = 0;
      return;
    }
    const prevIdx = (currentIndex - 1 + playlist.length) % playlist.length;
    playTrack(prevIdx);
  }

  function stopPlayback() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    isPlaying = false;
  }

  function clearPlaylist() {
    stopPlayback();
    revokeOldUrls();
    playlist = [];
    currentIndex = -1;
    renderAll();
  }

  function duck(holdMs = 2000) {
    if (!isPlaying) return;
    clearTimeout(duckTimer);
    audio.volume = Math.max(0.05, prefs.volume * 0.22);
    duckTimer = setTimeout(() => {
      audio.volume = prefs.volume;
    }, holdMs);
  }

  function toggleFavorite(trackName) {
    if (!trackName) return;
    const idx = prefs.favNames.indexOf(trackName);
    if (idx >= 0) prefs.favNames.splice(idx, 1);
    else prefs.favNames.unshift(trackName);
    savePrefs();
    renderAll();
  }

  function isFavorite(trackName) {
    return Boolean(trackName && prefs.favNames.includes(trackName));
  }

  audio.addEventListener('ended', () => playNext(true));
  audio.addEventListener('timeupdate', updateSeekBar);
  audio.addEventListener('loadedmetadata', updateSeekBar);
  window.FlowWorkspace?.on('media:duck', (d) => duck(d?.hold || 2000));

  function updateSeekBar() {
    if (!dom.plrBody) return;
    const seek = dom.plrBody.querySelector('#fwp-seek');
    const curEl = dom.plrBody.querySelector('#fwp-tcur');
    const durEl = dom.plrBody.querySelector('#fwp-tdur');
    const cur = audio.currentTime || 0;
    const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;

    if (curEl) curEl.textContent = fmtTime(cur);
    if (durEl) durEl.textContent = fmtTime(dur);
    if (seek && !seek.dataset.dragging) {
      seek.value = String(Math.round(pct * 10));
      paintTrack(seek, pct);
    }
  }

  // --- Рендер виджета «Управление плейлистами» ---
  function renderHeaderWidget() {
    if (!dom.hdrBody) return;
    dom.hdrBody.innerHTML = `
      <div class="fw-mh-row">
        <button type="button" class="fw-btn-prim fw-mh-btn" id="fwmh-folder">📂 Папка</button>
        <button type="button" class="fw-btn-rest fw-mh-btn" id="fwmh-files">🎵 Файлы</button>
        <button type="button" class="fw-btn-sec fw-mh-clr" id="fwmh-clear" ${playlist.length ? '' : 'disabled'} title="Очистить плейлист">✕</button>
      </div>
      <div class="fw-mh-stat">
        ${playlist.length ? `Загружено треков: <strong>${playlist.length}</strong>` : 'Выберите папку или аудиофайлы с устройства'}
      </div>
    `;

    dom.hdrBody.querySelector('#fwmh-folder').onclick = () => dom.folderInput?.click();
    dom.hdrBody.querySelector('#fwmh-files').onclick = () => dom.filesInput?.click();
    dom.hdrBody.querySelector('#fwmh-clear').onclick = clearPlaylist;
  }

  // --- Рендер виджета «Избранное» ---
  function renderFavoritesWidget() {
    if (!dom.favBody) return;
    const loadedMap = new Map(playlist.map((t, idx) => [t.name, idx]));

    if (!prefs.favNames.length) {
      dom.favBody.innerHTML = `<div class="fw-fv-empty">Нажмите ♥ в плеере, чтобы добавить понравившийся трек в избранное.</div>`;
    } else {
      dom.favBody.innerHTML = `
        <div class="fw-fv-list">
          ${prefs.favNames.map((name) => {
            const trkIdx = loadedMap.has(name) ? loadedMap.get(name) : -1;
            const ready = trkIdx >= 0;
            const active = ready && trkIdx === currentIndex;
            return `<div class="fw-fv-item ${active ? 'active' : ''} ${ready ? '' : 'offline'}" data-fv-name="${esc(name)}">
              <span class="fw-fv-name">${active && isPlaying ? '🔊 ' : (ready ? '♪ ' : '🔒 ')}${esc(name)}</span>
              <button type="button" class="fw-fv-del" data-fv-del="${esc(name)}" title="Убрать из избранного">✕</button>
            </div>`;
          }).join('')}
        </div>
      `;

      dom.favBody.querySelectorAll('[data-fv-name]').forEach((el) => {
        el.onclick = () => {
          const name = el.dataset.fvName;
          if (loadedMap.has(name)) {
            playTrack(loadedMap.get(name));
          } else {
            dom.folderInput?.click();
          }
        };
      });

      dom.favBody.querySelectorAll('[data-fv-del]').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          toggleFavorite(btn.dataset.fvDel);
        };
      });
    }

    if (dom.favFoot) {
      const mode = window.FlowWorkspace?.getWidgetMode?.('favorites') || 'normal';
      if (mode === 'mini' || !prefs.favNames.length) {
        dom.favFoot.innerHTML = '';
      } else {
        dom.favFoot.innerHTML = `
          <button type="button" class="fw-btn-sec fw-fv-foot-btn" id="fwfv-clr-all">Очистить список (${prefs.favNames.length})</button>
        `;
        dom.favFoot.querySelector('#fwfv-clr-all').onclick = () => {
          prefs.favNames = [];
          savePrefs();
          renderAll();
        };
      }
    }
  }
  // --- Рендер нижнего футера транспорта медиаплеера ---
  function renderPlayerFooter() {
    if (!dom.plrFoot) return;
    const mode = window.FlowWorkspace?.getWidgetMode?.('player') || 'normal';
    if (mode === 'mini') {
      dom.plrFoot.innerHTML = '';
      return;
    }

    const curTrack = currentIndex >= 0 ? playlist[currentIndex] : null;
    const fav = curTrack ? isFavorite(curTrack.name) : false;
    const volPct = Math.round(prefs.volume * 100);

    dom.plrFoot.innerHTML = `
      <button type="button" class="fw-btn-sec fw-p-sbtn" id="fwp-prev" ${playlist.length ? '' : 'disabled'} title="Предыдущий трек">⏮</button>
      <button type="button" class="fw-btn-rest fw-p-play" id="fwp-play" ${playlist.length ? '' : 'disabled'} title="Пуск / Пауза">${isPlaying ? '⏸' : '▶'}</button>
      <button type="button" class="fw-btn-sec fw-p-sbtn" id="fwp-next" ${playlist.length ? '' : 'disabled'} title="Следующий трек">⏭</button>
      <button type="button" class="fw-btn-sec fw-p-tog ${prefs.shuffle ? 'on' : ''}" id="fwp-shuf" title="Перемешивать треки">⇄</button>
      <button type="button" class="fw-btn-sec fw-p-tog ${prefs.repeat ? 'on' : ''}" id="fwp-rep" title="Повтор трека">↻</button>
      <button type="button" class="fw-btn-sec fw-p-fav ${fav ? 'on' : ''}" id="fwp-fav" ${curTrack ? '' : 'disabled'} title="В избранное">${fav ? '♥' : '♡'}</button>
      <input type="range" id="fwp-vol" min="0" max="100" value="${volPct}" title="Громкость плеера">
    `;

    dom.plrFoot.querySelector('#fwp-prev').onclick = playPrev;
    dom.plrFoot.querySelector('#fwp-play').onclick = togglePlay;
    dom.plrFoot.querySelector('#fwp-next').onclick = () => playNext(false);
    dom.plrFoot.querySelector('#fwp-shuf').onclick = () => {
      prefs.shuffle = !prefs.shuffle;
      savePrefs();
      renderPlayerFooter();
    };
    dom.plrFoot.querySelector('#fwp-rep').onclick = () => {
      prefs.repeat = !prefs.repeat;
      savePrefs();
      renderPlayerFooter();
    };
    dom.plrFoot.querySelector('#fwp-fav').onclick = () => {
      if (curTrack) toggleFavorite(curTrack.name);
    };

    const volEl = dom.plrFoot.querySelector('#fwp-vol');
    paintTrack(volEl, volPct);
    volEl.oninput = (e) => {
      prefs.volume = Math.max(0, Math.min(1, Number(e.target.value) / 100));
      audio.volume = prefs.volume;
      paintTrack(volEl, Math.round(prefs.volume * 100));
      savePrefs();
    };
  }

  // --- Рендер тела виджета «Медиаплеер» ---
  function renderPlayerWidget() {
    if (!dom.plrBody) return;
    const curTrack = currentIndex >= 0 ? playlist[currentIndex] : null;
    const titleText = curTrack ? curTrack.name : 'Плейлист пуст';
    const subText = curTrack
      ? `Трек ${currentIndex + 1} из ${playlist.length}`
      : 'Добавьте папку или файлы через «Управление плейлистами»';

    dom.plrBody.innerHTML = `
      <div class="fw-p-mini-bar">
        <button type="button" class="fw-btn-rest fw-p-mbtn" id="fwp-m-play" ${playlist.length ? '' : 'disabled'}>${isPlaying ? '⏸' : '▶'}</button>
        <div class="fw-p-mtitle">${esc(titleText)}</div>
        <button type="button" class="fw-btn-sec fw-p-mnext" id="fwp-m-next" ${playlist.length ? '' : 'disabled'}>⏭</button>
      </div>

      <div class="fw-p-now">
        <div class="fw-p-title">${esc(titleText)}</div>
        <div class="fw-p-sub">${esc(subText)}</div>
        <div class="fw-p-seek-row">
          <span class="fw-p-t" id="fwp-tcur">00:00</span>
          <input type="range" class="rest-slider" id="fwp-seek" min="0" max="1000" value="0" ${curTrack ? '' : 'disabled'}>
          <span class="fw-p-t" id="fwp-tdur">00:00</span>
        </div>
      </div>

      <div class="fw-p-list">
        ${playlist.length ? playlist.map((t, idx) => {
          const active = idx === currentIndex;
          const fav = isFavorite(t.name);
          return `<div class="fw-p-item ${active ? 'active' : ''}" data-pidx="${idx}">
            <span class="fw-p-inum">${active && isPlaying ? '▶' : (idx + 1)}</span>
            <span class="fw-p-iname">${esc(t.name)}</span>
            ${fav ? '<span class="fw-p-ifav">♥</span>' : ''}
          </div>`;
        }).join('') : `
          <div class="fw-p-empty">
            <button type="button" class="fw-btn-rest fw-p-load-btn" id="fwp-empty-load">📂 Выбрать папку с музыкой</button>
          </div>
        `}
      </div>
    `;

    dom.plrBody.querySelector('#fwp-m-play').onclick = (e) => {
      e.stopPropagation();
      togglePlay();
    };
    dom.plrBody.querySelector('#fwp-m-next').onclick = (e) => {
      e.stopPropagation();
      playNext(false);
    };

    const emptyLoad = dom.plrBody.querySelector('#fwp-empty-load');
    if (emptyLoad) emptyLoad.onclick = () => dom.folderInput?.click();

    const seek = dom.plrBody.querySelector('#fwp-seek');
    if (seek) {
      seek.oninput = () => {
        seek.dataset.dragging = '1';
        const pct = Number(seek.value) / 10;
        paintTrack(seek, pct);
        if (Number.isFinite(audio.duration)) {
          const curEl = dom.plrBody.querySelector('#fwp-tcur');
          if (curEl) curEl.textContent = fmtTime((pct / 100) * audio.duration);
        }
      };
      seek.onchange = () => {
        delete seek.dataset.dragging;
        if (Number.isFinite(audio.duration)) {
          audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
        }
      };
    }

    dom.plrBody.querySelectorAll('[data-pidx]').forEach((el) => {
      el.onclick = () => playTrack(Number(el.dataset.pidx));
    });

    updateSeekBar();
    renderPlayerFooter();
  }

  function renderAll() {
    renderHeaderWidget();
    renderFavoritesWidget();
    renderPlayerWidget();
  }

  function ensureHiddenInputs() {
    if (dom.folderInput) return;
    const fIn = document.createElement('input');
    fIn.type = 'file';
    fIn.setAttribute('webkitdirectory', '');
    fIn.setAttribute('directory', '');
    fIn.multiple = true;
    fIn.style.display = 'none';
    fIn.onchange = (e) => {
      loadFileList(e.target.files, false);
      fIn.value = '';
    };

    const aIn = document.createElement('input');
    aIn.type = 'file';
    aIn.accept = 'audio/*';
    aIn.multiple = true;
    aIn.style.display = 'none';
    aIn.onchange = (e) => {
      loadFileList(e.target.files, true);
      aIn.value = '';
    };

    document.body.appendChild(fIn);
    document.body.appendChild(aIn);
    dom.folderInput = fIn;
    dom.filesInput = aIn;
  }

  // --- Регистрация трёх виджетов в Workspace ---
  window.FlowWorkspace?.registerWidget({
    id: 'media-header',
    title: 'Управление плейлистами',
    defaultSpan: 1,
    defaultVisible: true,
    isCompact: true,
    minHeight: 74,
    mount(container) {
      ensureHiddenInputs();
      dom.hdrBody = container;
      renderHeaderWidget();
    }
  });

  window.FlowWorkspace?.registerWidget({
    id: 'favorites',
    title: 'Избранное',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 112,
    mount(container, card, foot) {
      ensureHiddenInputs();
      dom.favBody = container;
      dom.favFoot = foot || null;
      renderFavoritesWidget();
    },
    onResize: renderFavoritesWidget
  });

  window.FlowWorkspace?.registerWidget({
    id: 'player',
    title: 'Медиаплеер',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 140,
    mount(container, card, foot) {
      ensureHiddenInputs();
      dom.plrBody = container;
      dom.plrFoot = foot || null;
      renderPlayerWidget();
    },
    onResize: renderPlayerFooter
  });

  window.FlowMedia = { stopPlayback, duck };
})();
