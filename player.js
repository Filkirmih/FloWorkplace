/**
 * Медиа-ядро Flow Workplace (player.js)
 * Регистрирует и связывает 3 модуля:
 * 1. media-header — «Медиацентр (плеер и радио)»
 * 2. favorites    — «Избранное (радио и музыка)»
 * 3. player       — «Моя музыка (локальный плеер)»
 */

(function () {
  'use strict';

  const FAV_RADIO_KEY = 'flow_fav_radio_v2';
  const FAV_MUSIC_KEY = 'flow_fav_music_v2';
  const VOL_KEY = 'flow_media_vol_v2';

  let favRadios = loadJson(FAV_RADIO_KEY, []); // [{ id, name, genre, country, url }]
  let favMusicNames = new Set(loadJson(FAV_MUSIC_KEY, [])); // [fileName]
  let localTracks = []; // [{ id, name, artist, duration, url, file }]

  // Состояние единого аудиоплеера
  const audio = new Audio();
  audio.preload = 'none';
  audio.crossOrigin = 'anonymous';

  let savedVol = Number(localStorage.getItem(VOL_KEY));
  if (Number.isNaN(savedVol) || savedVol < 0 || savedVol > 1) savedVol = 0.65;
  audio.volume = savedVol;

  let currentSource = null; // 'radio' | 'music' | null
  let currentItem = null;   // объект станции или локального трека
  let isPlaying = false;
  let isShuffle = false;
  let repeatMode = 'all';   // 'all' | 'one' | 'none'

  let headerRoot = null;
  let favRoot = null;
  let playerRoot = null;
  let musicSearchQuery = '';

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function saveJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[m]));
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  // --- 1. Стили всех трёх медиа-модулей ---
  function injectStyles() {
    if (document.getElementById('fw-player-full-styles')) return;
    const style = document.createElement('style');
    style.id = 'fw-player-full-styles';
    style.textContent = `
      /* Медиацентр (media-header) */
      .pch-wrap {
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 6px;
        height: 100%;
        color: var(--text);
      }
      .pch-main {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-width: 0;
      }
      .pch-info {
        display: flex;
        align-items: center;
        gap: 9px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .pch-art {
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: rgba(91, 155, 213, .2);
        border: 1px solid rgba(91, 155, 213, .4);
        color: var(--work);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        flex-shrink: 0;
      }
      .pch-art.is-music {
        background: rgba(104, 184, 142, .2);
        border-color: rgba(104, 184, 142, .45);
        color: var(--rest);
      }
      .pch-titles {
        min-width: 0;
        flex: 1;
      }
      .pch-title {
        font-size: 12.5px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pch-sub {
        font-size: 10.5px;
        color: var(--muted);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .pch-ctrls {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
      }
      .pch-cbtn {
        height: 28px;
        min-width: 28px;
        padding: 0 7px;
        border-radius: 9px;
        background: rgba(255, 255, 255, .06);
        border: 1px solid var(--brd);
        color: var(--muted);
        font-size: 12px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .pch-cbtn:hover {
        color: var(--text);
        background: rgba(255, 255, 255, .12);
      }
      .pch-cbtn.active {
        color: #fff;
        background: rgba(91, 155, 213, .25);
        border-color: rgba(91, 155, 213, .55);
      }
      .pch-play {
        height: 30px;
        padding: 0 13px;
        border-radius: 10px;
        background: var(--work);
        color: #0b111b;
        font-size: 12px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .pch-play.is-music {
        background: var(--rest);
      }
      .pch-bottom {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .pch-seek {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 1 1 auto;
        min-width: 0;
        font-size: 10px;
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .pch-vol {
        display: flex;
        align-items: center;
        gap: 5px;
        width: 115px;
        flex-shrink: 0;
        font-size: 10.5px;
        color: var(--muted);
      }

      /* Избранное (favorites) */
      .pc-fav-top {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        height: 100%;
        min-height: 0;
      }
      .pc-fcol {
        background: rgba(0, 0, 0, .2);
        border: 1px solid var(--brd);
        border-radius: 12px;
        padding: 6px 8px;
        display: flex;
        flex-direction: column;
        min-height: 0;
        overflow: hidden;
      }
      .pc-fhdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--muted);
        margin-bottom: 4px;
        flex-shrink: 0;
      }
      .pc-flist {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .pc-fitem {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 5px;
        padding: 3px 6px;
        border-radius: 7px;
        background: rgba(255, 255, 255, .04);
        font-size: 11px;
        cursor: pointer;
      }
      .pc-fitem:hover {
        background: rgba(255, 255, 255, .1);
      }
      .pc-fitem.is-playing {
        background: rgba(91, 155, 213, .22);
        color: #fff;
      }
      .pc-fname {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        flex: 1;
      }
      .pc-fdel {
        background: none;
        color: var(--muted);
        font-size: 10px;
        padding: 0 3px;
      }
      .pc-fdel:hover {
        color: var(--w3);
      }
      .pc-fempty {
        flex: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        font-size: 10.5px;
        color: var(--muted);
        opacity: .75;
      }

      /* Локальный плеер (player) */
      .mp-drop {
        border: 1px dashed rgba(255, 255, 255, .16);
        border-radius: 12px;
        padding: 12px 10px;
        text-align: center;
        font-size: 11.5px;
        color: var(--muted);
        margin-top: 4px;
        transition: border-color .2s, background .2s;
      }
      .mp-drop.is-over {
        border-color: var(--rest);
        background: rgba(104, 184, 142, .14);
        color: #eaf8f0;
      }
    `;
    document.head.appendChild(style);
  }

  // --- 2. Логика воспроизведения радио и локальной музыки ---
  function broadcastMediaState() {
    if (window.FlowWorkspace) {
      window.FlowWorkspace.emit('media:state', {
        source: currentSource,
        id: currentItem ? currentItem.id : null,
        name: currentItem ? currentItem.name : '',
        playing: isPlaying
      });
      window.FlowWorkspace.emit('radio:favs-updated', favRadios.map((r) => r.id));
    }
    updateHeaderUI();
    renderFavorites();
    renderMusicList();
  }

  function playRadio(station) {
    if (!station || !station.url) return;
    if (currentSource === 'radio' && currentItem && currentItem.id === station.id) {
      togglePlayPause();
      return;
    }

    audio.pause();
    currentSource = 'radio';
    currentItem = station;
    audio.src = station.url;
    audio.play().then(() => {
      isPlaying = true;
      broadcastMediaState();
    }).catch(() => {
      isPlaying = false;
      broadcastMediaState();
    });
    broadcastMediaState();
  }

  function playTrack(track) {
    if (!track || !track.url) return;
    if (currentSource === 'music' && currentItem && currentItem.id === track.id) {
      togglePlayPause();
      return;
    }

    audio.pause();
    currentSource = 'music';
    currentItem = track;
    audio.src = track.url;
    audio.play().then(() => {
      isPlaying = true;
      broadcastMediaState();
    }).catch(() => {
      isPlaying = false;
      broadcastMediaState();
    });
    broadcastMediaState();
  }

  function togglePlayPause() {
    if (!currentItem) {
      if (localTracks.length) playTrack(localTracks[0]);
      else if (favRadios.length) playRadio(favRadios[0]);
      return;
    }
    if (isPlaying) {
      audio.pause();
      isPlaying = false;
    } else {
      audio.play().then(() => {
        isPlaying = true;
        broadcastMediaState();
      }).catch(() => {});
    }
    broadcastMediaState();
  }

  function playNext(step = 1) {
    if (currentSource === 'music' && localTracks.length > 0) {
      if (isShuffle && localTracks.length > 1) {
        const randIdx = Math.floor(Math.random() * localTracks.length);
        playTrack(localTracks[randIdx]);
        return;
      }
      const idx = localTracks.findIndex((t) => currentItem && t.id === currentItem.id);
      const nextIdx = idx === -1 ? 0 : (idx + step + localTracks.length) % localTracks.length;
      playTrack(localTracks[nextIdx]);
    } else if (currentSource === 'radio' && favRadios.length > 0) {
      const idx = favRadios.findIndex((r) => currentItem && r.id === currentItem.id);
      const nextIdx = idx === -1 ? 0 : (idx + step + favRadios.length) % favRadios.length;
      playRadio(favRadios[nextIdx]);
    }
  }

  audio.addEventListener('ended', () => {
    if (currentSource === 'music') {
      if (repeatMode === 'one') {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } else if (repeatMode === 'all' || isShuffle) {
        playNext(1);
      } else {
        isPlaying = false;
        broadcastMediaState();
      }
    }
  });

  audio.addEventListener('timeupdate', () => {
    if (!headerRoot || currentSource !== 'music') return;
    const seek = headerRoot.querySelector('#uSeekSlider');
    const curEl = headerRoot.querySelector('#uCurTime');
    const durEl = headerRoot.querySelector('#uDurTime');
    if (seek && Number.isFinite(audio.duration) && audio.duration > 0) {
      seek.value = String(Math.round((audio.currentTime / audio.duration) * 100));
    }
    if (curEl) curEl.textContent = formatTime(audio.currentTime);
    if (durEl) durEl.textContent = formatTime(audio.duration);
  });
  // --- 3. Избранное (радио и локальная музыка) ---
  function toggleFavRadio(station) {
    if (!station || !station.id) return;
    const idx = favRadios.findIndex((r) => r.id === station.id);
    if (idx !== -1) {
      favRadios.splice(idx, 1);
    } else {
      favRadios.unshift({
        id: station.id,
        name: station.name,
        genre: station.genre || 'radio',
        country: station.country || 'RU',
        url: station.url
      });
    }
    saveJson(FAV_RADIO_KEY, favRadios);
    broadcastMediaState();
  }

  function toggleFavMusic(fileName) {
    if (!fileName) return;
    if (favMusicNames.has(fileName)) {
      favMusicNames.delete(fileName);
    } else {
      favMusicNames.add(fileName);
    }
    saveJson(FAV_MUSIC_KEY, [...favMusicNames]);
    broadcastMediaState();
  }

  // --- 4. Отрисовка модуля 1: Медиацентр (media-header) ---
  function updateHeaderUI() {
    if (!headerRoot) return;
    const artEl = headerRoot.querySelector('#uArt');
    const titleEl = headerRoot.querySelector('#uTitle');
    const subEl = headerRoot.querySelector('#uSub');
    const playBtn = headerRoot.querySelector('#uPlayBtn');
    const shufBtn = headerRoot.querySelector('#uShufBtn');
    const repBtn = headerRoot.querySelector('#uRepBtn');
    const seekEl = headerRoot.querySelector('#uSeekSlider');
    const curEl = headerRoot.querySelector('#uCurTime');
    const durEl = headerRoot.querySelector('#uDurTime');

    if (artEl) {
      artEl.textContent = currentSource === 'music' ? '🎵' : '📻';
      artEl.classList.toggle('is-music', currentSource === 'music');
    }

    if (titleEl) {
      titleEl.textContent = currentItem ? currentItem.name : 'Выберите радио или трек';
    }

    if (subEl) {
      if (!currentItem) {
        subEl.textContent = 'Готов к воспроизведению';
      } else if (currentSource === 'radio') {
        subEl.textContent = isPlaying ? 'Радио · В эфире' : 'Радио · На паузе';
      } else {
        subEl.textContent = isPlaying ? 'Моя музыка · Играет' : 'Моя музыка · На паузе';
      }
    }

    if (playBtn) {
      playBtn.innerHTML = isPlaying ? '❚❚ Пауза' : '▶ Играть';
      playBtn.classList.toggle('is-music', currentSource === 'music');
    }

    if (shufBtn) shufBtn.classList.toggle('active', isShuffle);
    if (repBtn) {
      repBtn.classList.toggle('active', repeatMode !== 'none');
      repBtn.textContent = repeatMode === 'one' ? '🔂' : '🔁';
    }

    if (seekEl) {
      seekEl.disabled = currentSource !== 'music';
      if (currentSource !== 'music') {
        seekEl.value = '0';
        if (curEl) curEl.textContent = 'LIVE';
        if (durEl) durEl.textContent = 'RADIO';
      }
    }
  }

  function mountHeader(container) {
    headerRoot = container;
    injectStyles();

    container.innerHTML = `
      <div class="pch-wrap">
        <div class="pch-main">
          <div class="pch-info">
            <div id="uArt" class="pch-art">📻</div>
            <div class="pch-titles">
              <div id="uTitle" class="pch-title">Выберите радио или трек</div>
              <div id="uSub" class="pch-sub">Готов к воспроизведению</div>
            </div>
          </div>

          <div class="pch-ctrls">
            <button type="button" id="uShufBtn" class="pch-cbtn" title="Случайный порядок">🔀</button>
            <button type="button" id="uPrevBtn" class="pch-cbtn" title="Предыдущий">⏮</button>
            <button type="button" id="uPlayBtn" class="pch-play">▶ Играть</button>
            <button type="button" id="uNextBtn" class="pch-cbtn" title="Следующий">⏭</button>
            <button type="button" id="uRepBtn" class="pch-cbtn active" title="Повтор">🔁</button>
          </div>
        </div>

        <div class="pch-bottom">
          <div class="pch-seek">
            <span id="uCurTime">00:00</span>
            <input type="range" id="uSeekSlider" min="0" max="100" step="1" value="0" disabled />
            <span id="uDurTime">00:00</span>
          </div>
          <div class="pch-vol">
            <span>🔊</span>
            <input type="range" id="uVolSlider" min="0" max="1" step="0.02" value="${savedVol}" />
            <span id="uVolPct">${Math.round(savedVol * 100)}%</span>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#uPlayBtn').addEventListener('click', togglePlayPause);
    container.querySelector('#uPrevBtn').addEventListener('click', () => playNext(-1));
    container.querySelector('#uNextBtn').addEventListener('click', () => playNext(1));

    container.querySelector('#uShufBtn').addEventListener('click', () => {
      isShuffle = !isShuffle;
      updateHeaderUI();
    });

    container.querySelector('#uRepBtn').addEventListener('click', () => {
      repeatMode = repeatMode === 'all' ? 'one' : repeatMode === 'one' ? 'none' : 'all';
      updateHeaderUI();
    });

    container.querySelector('#uSeekSlider').addEventListener('input', (e) => {
      if (currentSource === 'music' && Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = (Number(e.target.value) / 100) * audio.duration;
      }
    });

    container.querySelector('#uVolSlider').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      audio.volume = v;
      savedVol = v;
      localStorage.setItem(VOL_KEY, String(v));
      const pct = container.querySelector('#uVolPct');
      if (pct) pct.textContent = `${Math.round(v * 100)}%`;
    });

    updateHeaderUI();
  }

  // --- 5. Отрисовка модуля 2: Избранное (favorites) ---
  function renderFavorites() {
    if (!favRoot) return;
    const rList = favRoot.querySelector('#fav-radio-list');
    const mList = favRoot.querySelector('#fav-music-list');
    const rCnt = favRoot.querySelector('#fav-radio-cnt');
    const mCnt = favRoot.querySelector('#fav-music-cnt');

    if (rCnt) rCnt.textContent = String(favRadios.length);
    if (mCnt) mCnt.textContent = String(favMusicNames.size);

    if (rList) {
      if (!favRadios.length) {
        rList.innerHTML = '<div class="pc-fempty">Нажмите ★ у станции в радио</div>';
      } else {
        rList.innerHTML = favRadios.map((st) => {
          const active = currentSource === 'radio' && currentItem && currentItem.id === st.id && isPlaying;
          return `
            <div class="pc-fitem ${active ? 'is-playing' : ''}" data-fav-radio="${st.id}">
              <span class="pc-fname">${escapeHtml(st.name)}</span>
              <button type="button" class="pc-fdel" data-del-fradio="${st.id}" title="Убрать">✕</button>
            </div>
          `;
        }).join('');
      }
    }

    if (mList) {
      const favTracks = localTracks.filter((t) => favMusicNames.has(t.name));
      if (!favTracks.length) {
        mList.innerHTML = '<div class="pc-fempty">Нажмите ★ у трека</div>';
      } else {
        mList.innerHTML = favTracks.map((tr) => {
          const active = currentSource === 'music' && currentItem && currentItem.id === tr.id && isPlaying;
          return `
            <div class="pc-fitem ${active ? 'is-playing' : ''}" data-fav-track="${tr.id}">
              <span class="pc-fname">${escapeHtml(tr.name)}</span>
              <button type="button" class="pc-fdel" data-del-fmusic="${escapeHtml(tr.name)}" title="Убрать">✕</button>
            </div>
          `;
        }).join('');
      }
    }
  }

  function mountFavorites(container) {
    favRoot = container;
    injectStyles();

    container.innerHTML = `
      <div class="pc-fav-top">
        <div class="pc-fcol">
          <div class="pc-fhdr"><span>★ Любимое радио</span><span id="fav-radio-cnt">0</span></div>
          <div id="fav-radio-list" class="pc-flist"></div>
        </div>
        <div class="pc-fcol">
          <div class="pc-fhdr"><span>★ Любимая музыка</span><span id="fav-music-cnt">0</span></div>
          <div id="fav-music-list" class="pc-flist"></div>
        </div>
      </div>
    `;

    container.addEventListener('click', (e) => {
      const delR = e.target.closest('[data-del-fradio]');
      if (delR) {
        e.stopPropagation();
        const id = delR.dataset.delFradio;
        favRadios = favRadios.filter((r) => r.id !== id);
        saveJson(FAV_RADIO_KEY, favRadios);
        broadcastMediaState();
        return;
      }

      const delM = e.target.closest('[data-del-fmusic]');
      if (delM) {
        e.stopPropagation();
        toggleFavMusic(delM.dataset.delFmusic);
        return;
      }

      const playR = e.target.closest('[data-fav-radio]');
      if (playR) {
        const st = favRadios.find((r) => r.id === playR.dataset.favRadio);
        if (st) playRadio(st);
        return;
      }

      const playM = e.target.closest('[data-fav-track]');
      if (playM) {
        const tr = localTracks.find((t) => t.id === playM.dataset.favTrack);
        if (tr) playTrack(tr);
      }
    });

    renderFavorites();
  }

  // --- 6. Отрисовка модуля 3: Моя музыка (локальный плеер) ---
  function addFilesToPlaylist(fileList) {
    if (!fileList || !fileList.length) return;
    const audioExts = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm)$/i;
    const files = Array.from(fileList).filter((f) => f.type.startsWith('audio/') || audioExts.test(f.name));

    files.forEach((file) => {
      if (localTracks.some((t) => t.name === file.name && t.size === file.size)) return;
      const cleanName = file.name.replace(/\.[^/.]+$/, '');
      localTracks.push({
        id: 'tr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        name: cleanName,
        fileName: file.name,
        size: file.size,
        url: URL.createObjectURL(file)
      });
    });

    renderMusicList();
    renderFavorites();
  }

  function renderMusicList() {
    if (!playerRoot) return;
    const listEl = playerRoot.querySelector('#mp-list');
    const countEl = playerRoot.querySelector('#mp-count');
    if (!listEl) return;

    const q = musicSearchQuery.toLowerCase();
    const filtered = q
      ? localTracks.filter((t) => t.name.toLowerCase().includes(q))
      : localTracks;

    if (countEl) countEl.textContent = String(localTracks.length);

    if (!filtered.length) {
      listEl.innerHTML = `
        <div class="mp-drop" id="mp-drop-hint">
          Перетащите сюда файлы или папку с музыкой<br>либо выберите кнопками выше
        </div>
      `;
      return;
    }

    listEl.innerHTML = filtered.map((tr) => {
      const active = currentSource === 'music' && currentItem && currentItem.id === tr.id && isPlaying;
      const isFav = favMusicNames.has(tr.name);
      return `
        <div class="pc-item ${active ? 'is-playing' : ''}" data-track-id="${tr.id}">
          <div class="pc-ileft">
            <div class="pc-ico" style="color:var(--rest);background:rgba(104,184,142,.18)">${active ? '❚❚' : '🎵'}</div>
            <div class="pc-meta">
              <div class="pc-name">${escapeHtml(tr.name)}</div>
              <div class="pc-sub">${(tr.size / (1024 * 1024)).toFixed(1)} МБ</div>
            </div>
          </div>
          <div class="pc-iacts">
            <button type="button" class="pc-star ${isFav ? 'is-fav' : ''}" data-fav-music="${escapeHtml(tr.name)}" title="В избранное">★</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function mountPlayer(container) {
    playerRoot = container;
    injectStyles();

    container.innerHTML = `
      <div class="pc-pane">
        <div class="pc-top-slot">
          <div class="pc-phdr">
            <div class="pc-ptitle"><span>🎵 Моя музыка</span></div>
            <span id="mp-count" class="pc-badge">0</span>
          </div>

          <div class="r-sbar">
            <button type="button" id="mp-add-files" class="r-sbtn">+ Файлы</button>
            <button type="button" id="mp-add-dir" class="r-sbtn is-add">📁 Папка</button>
            <span class="mp-hint" style="font-size:10.5px;color:var(--muted);margin-left:auto">Можно перетащить мышью</span>
            <input type="file" id="mp-file-inp" accept="audio/*" multiple style="display:none" />
            <input type="file" id="mp-dir-inp" webkitdirectory directory multiple style="display:none" />
          </div>

          <input type="text" id="mp-search" class="r-sinp" placeholder="Поиск по музыке..." style="width:100%" />
        </div>

        <div id="mp-list" class="pc-list"></div>
      </div>
    `;

    const fileInp = container.querySelector('#mp-file-inp');
    const dirInp = container.querySelector('#mp-dir-inp');
    const searchInp = container.querySelector('#mp-search');

    container.querySelector('#mp-add-files').addEventListener('click', () => fileInp.click());
    container.querySelector('#mp-add-dir').addEventListener('click', () => dirInp.click());

    fileInp.addEventListener('change', (e) => {
      addFilesToPlaylist(e.target.files);
      fileInp.value = '';
    });

    dirInp.addEventListener('change', (e) => {
      addFilesToPlaylist(e.target.files);
      dirInp.value = '';
    });

    searchInp.addEventListener('input', () => {
      musicSearchQuery = searchInp.value.trim();
      renderMusicList();
    });

    // Drag-and-Drop аудиофайлов с рабочего стола
    container.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
        const hint = container.querySelector('#mp-drop-hint');
        if (hint) hint.classList.add('is-over');
      }
    });

    container.addEventListener('dragleave', () => {
      const hint = container.querySelector('#mp-drop-hint');
      if (hint) hint.classList.remove('is-over');
    });

    container.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        addFilesToPlaylist(e.dataTransfer.files);
      }
    });

    container.querySelector('#mp-list').addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav-music]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavMusic(favBtn.dataset.favMusic);
        return;
      }

      const itemEl = e.target.closest('[data-track-id]');
      if (itemEl) {
        const tr = localTracks.find((t) => t.id === itemEl.dataset.trackId);
        if (tr) playTrack(tr);
      }
    });

    renderMusicList();
  }

  // --- 7. Подписка на события и регистрация всех 3 виджетов ---
  if (window.FlowWorkspace) {
    window.FlowWorkspace.on('media:play-radio', playRadio);
    window.FlowWorkspace.on('radio:toggle-fav', toggleFavRadio);

    window.FlowWorkspace.registerWidget({
      id: 'media-header',
      title: 'Медиацентр (плеер и радио)',
      isCompactBar: true,
      minHeight: 68,
      condenseHeight: 62,
      mount: mountHeader
    });

    window.FlowWorkspace.registerWidget({
      id: 'favorites',
      title: 'Избранное (радио и музыка)',
      isCompactBar: true,
      minHeight: 92,
      condenseHeight: 82,
      mount: mountFavorites
    });

    window.FlowWorkspace.registerWidget({
      id: 'player',
      title: 'Моя музыка (локальный плеер)',
      minHeight: 130,
      condenseHeight: 175,
      mount: mountPlayer
    });

    setTimeout(broadcastMediaState, 100);
  }
})();
