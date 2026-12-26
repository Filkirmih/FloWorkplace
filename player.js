/**
 * Модуль локального аудиоплеера (player.js)
 * Поддержка Drag-and-Drop файлов, плейлиста, прогресс-бара и синхронизации с radio.js
 * Регистрируется как виджет 'player' в FlowWorkspace
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'flow_player_settings_v2';

  let state = {
    volume: 0.8,
    shuffle: false,
    repeatMode: 'all', // 'none' | 'all' | 'one'
    currentIndex: -1,
    isPlaying: false
  };

  // Массив объектов { id, name, url, duration }
  let playlist = [];
  let audio = null;
  let dom = {};
  let isSeeking = false;

  // --- 1. Настройки ---
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed.volume === 'number') state.volume = Math.max(0, Math.min(1, parsed.volume));
      if (typeof parsed.shuffle === 'boolean') state.shuffle = parsed.shuffle;
      if (['none', 'all', 'one'].includes(parsed.repeatMode)) state.repeatMode = parsed.repeatMode;
    } catch (e) {}
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        volume: state.volume,
        shuffle: state.shuffle,
        repeatMode: state.repeatMode
      }));
    } catch (e) {}
  }

  // --- 2. Аудиодвижок и синхронизация с радио ---
  function initAudio() {
    if (audio) return audio;

    audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = state.volume;

    audio.addEventListener('playing', () => {
      state.isPlaying = true;
      updateMediaSession();
      emitPlayerState('playing');
      render();
    });

    audio.addEventListener('pause', () => {
      state.isPlaying = false;
      emitPlayerState('paused');
      render();
    });

    audio.addEventListener('timeupdate', () => {
      if (!isSeeking) {
        updateProgressUI();
      }
    });

    audio.addEventListener('loadedmetadata', () => {
      const track = getCurrentTrack();
      if (track && Number.isFinite(audio.duration)) {
        track.duration = audio.duration;
      }
      updateProgressUI();
      renderPlaylist();
    });

    audio.addEventListener('ended', () => {
      handleTrackEnded();
    });

    audio.addEventListener('error', () => {
      state.isPlaying = false;
      if (dom.statusText) {
        dom.statusText.textContent = 'Не удалось воспроизвести файл';
      }
      render();
    });

    // Ставим локальный плеер на паузу, если пользователь включил онлайн-радио
    if (window.FlowWorkspace && typeof window.FlowWorkspace.on === 'function') {
      window.FlowWorkspace.on('radio:play', () => {
        if (state.isPlaying) {
          pauseTrack();
        }
      });
    }

    return audio;
  }

  function emitPlayerState(status) {
    const track = getCurrentTrack();
    if (window.FlowWorkspace && typeof window.FlowWorkspace.emit === 'function') {
      window.FlowWorkspace.emit('player:state', {
        status,
        isPlaying: state.isPlaying,
        track,
        volume: state.volume
      });
      if (status === 'playing') {
        window.FlowWorkspace.emit('player:play', { track });
      }
    }
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const track = getCurrentTrack();
    if (!track) return;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.name,
        artist: 'Локальный плейлист',
        album: 'Flow Workplace'
      });

      navigator.mediaSession.setActionHandler('play', () => playTrack());
      navigator.mediaSession.setActionHandler('pause', () => pauseTrack());
      navigator.mediaSession.setActionHandler('nexttrack', () => nextTrack());
      navigator.mediaSession.setActionHandler('previoustrack', () => prevTrack());
    } catch (e) {}
  }

  // --- 3. Управление плейлистом и файлами ---
  function getCurrentTrack() {
    if (state.currentIndex < 0 || state.currentIndex >= playlist.length) return null;
    return playlist[state.currentIndex];
  }

  function cleanTrackName(filename) {
    return String(filename).replace(/\.[^/.]+$/, '');
  }

  function addFiles(fileList) {
    const files = Array.from(fileList || []).filter((file) => {
      return file.type.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm)$/i.test(file.name);
    });

    if (!files.length) return;

    const wasEmpty = playlist.length === 0;

    files.forEach((file) => {
      const objectUrl = URL.createObjectURL(file);
      playlist.push({
        id: 'trk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        name: cleanTrackName(file.name),
        url: objectUrl,
        duration: null
      });
    });

    if (wasEmpty) {
      playTrack(0);
    } else {
      render();
    }
  }

  function removeTrack(index) {
    if (index < 0 || index >= playlist.length) return;
    const removed = playlist[index];
    if (removed && removed.url) {
      URL.revokeObjectURL(removed.url);
    }

    const wasCurrent = index === state.currentIndex;
    const wasPlaying = state.isPlaying;

    playlist.splice(index, 1);

    if (!playlist.length) {
      stopAndClearAudio();
      state.currentIndex = -1;
    } else if (wasCurrent) {
      const nextIdx = Math.min(index, playlist.length - 1);
      state.currentIndex = nextIdx;
      if (wasPlaying) {
        playTrack(nextIdx);
      } else {
        loadTrackWithoutPlay(nextIdx);
      }
    } else if (index < state.currentIndex) {
      state.currentIndex -= 1;
    }

    render();
  }

  function clearPlaylist() {
    playlist.forEach((t) => {
      if (t.url) URL.revokeObjectURL(t.url);
    });
    playlist = [];
    state.currentIndex = -1;
    stopAndClearAudio();
    render();
  }

  function stopAndClearAudio() {
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    state.isPlaying = false;
    emitPlayerState('paused');
  }

  function loadTrackWithoutPlay(index) {
    const el = initAudio();
    if (index < 0 || index >= playlist.length) return;
    state.currentIndex = index;
    el.src = playlist[index].url;
    el.volume = state.volume;
    render();
  }

  function playTrack(index) {
    const el = initAudio();
    if (!playlist.length) return;

    if (typeof index === 'number' && index >= 0 && index < playlist.length) {
      state.currentIndex = index;
      el.src = playlist[index].url;
    } else if (state.currentIndex === -1) {
      state.currentIndex = 0;
      el.src = playlist[0].url;
    } else if (!el.src) {
      el.src = playlist[state.currentIndex].url;
    }

    el.volume = state.volume;
    el.play().catch(() => {
      state.isPlaying = false;
      render();
    });
    render();
  }

  function pauseTrack() {
    if (audio) {
      audio.pause();
    }
    state.isPlaying = false;
    render();
  }

  function togglePlay() {
    if (!playlist.length) {
      if (dom.fileInput) dom.fileInput.click();
      return;
    }
    if (state.isPlaying) {
      pauseTrack();
    } else {
      playTrack();
    }
  }

  function handleTrackEnded() {
    if (!playlist.length) return;

    if (state.repeatMode === 'one') {
      playTrack(state.currentIndex);
      return;
    }

    if (state.shuffle && playlist.length > 1) {
      let randIdx = state.currentIndex;
      while (randIdx === state.currentIndex) {
        randIdx = Math.floor(Math.random() * playlist.length);
      }
      playTrack(randIdx);
      return;
    }

    const nextIdx = state.currentIndex + 1;
    if (nextIdx < playlist.length) {
      playTrack(nextIdx);
    } else if (state.repeatMode === 'all') {
      playTrack(0);
    } else {
      state.isPlaying = false;
      render();
    }
  }

  function nextTrack() {
    if (!playlist.length) return;
    if (state.shuffle && playlist.length > 1) {
      let randIdx = state.currentIndex;
      while (randIdx === state.currentIndex) {
        randIdx = Math.floor(Math.random() * playlist.length);
      }
      playTrack(randIdx);
      return;
    }
    const nextIdx = (state.currentIndex + 1) % playlist.length;
    playTrack(nextIdx);
  }

  function prevTrack() {
    if (!playlist.length) return;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const prevIdx = (state.currentIndex - 1 + playlist.length) % playlist.length;
    playTrack(prevIdx);
  }

  function cycleRepeatMode() {
    const order = ['all', 'one', 'none'];
    const idx = order.indexOf(state.repeatMode);
    state.repeatMode = order[(idx + 1) % order.length];
    saveSettings();
    render();
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    saveSettings();
    render();
  }

  function setVolume(val) {
    const clamped = Math.max(0, Math.min(1, Number(val)));
    state.volume = clamped;
    if (audio) {
      audio.volume = clamped;
    }
    saveSettings();
    render();
  }

  // --- 4. Форматирование и отрисовка ---
  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function updateProgressUI() {
    if (!dom.progressSlider || !dom.currentTimeEl || !dom.totalTimeEl) return;
    const cur = audio ? audio.currentTime : 0;
    const dur = audio && Number.isFinite(audio.duration) ? audio.duration : 0;

    dom.currentTimeEl.textContent = formatDuration(cur);
    dom.totalTimeEl.textContent = formatDuration(dur);
    dom.progressSlider.value = dur > 0 ? String(Math.round((cur / dur) * 1000)) : '0';
  }

  function renderPlaylist() {
    if (!dom.playlistEl) return;

    if (!playlist.length) {
      dom.playlistEl.innerHTML = `
        <div class="fw-player-drop-hint">
          Перетащите аудиофайлы сюда или нажмите «+ Файлы»
        </div>
      `;
      return;
    }

    dom.playlistEl.innerHTML = playlist
      .map((track, idx) => {
        const isCurrent = idx === state.currentIndex;
        const isPlayingThis = isCurrent && state.isPlaying;
        return `
          <div class="fw-player-item ${isCurrent ? 'is-active' : ''}" data-track-idx="${idx}">
            <div class="fw-player-item-left">
              <span class="fw-player-idx">${isPlayingThis ? '▶' : idx + 1}</span>
              <span class="fw-player-name">${escapeHtml(track.name)}</span>
            </div>
            <div class="fw-player-item-right">
              <span class="fw-player-dur">${track.duration ? formatDuration(track.duration) : ''}</span>
              <button type="button" class="fw-btn-icon fw-player-del" data-del-idx="${idx}" title="Убрать из списка">✕</button>
            </div>
          </div>
        `;
      })
      .join('');

    dom.playlistEl.querySelectorAll('.fw-player-item').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-del-idx]')) return;
        const idx = Number(row.dataset.trackIdx);
        if (idx === state.currentIndex && state.isPlaying) {
          pauseTrack();
        } else {
          playTrack(idx);
        }
      });
    });

    dom.playlistEl.querySelectorAll('[data-del-idx]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeTrack(Number(btn.dataset.delIdx));
      });
    });
  }

  function render() {
    if (!dom.container) return;

    const current = getCurrentTrack();
    if (dom.trackTitle) {
      dom.trackTitle.textContent = current ? current.name : 'Плейлист пуст';
    }
    if (dom.statusText) {
      if (!playlist.length) {
        dom.statusText.textContent = 'Добавьте MP3, WAV, FLAC или OGG';
      } else {
        dom.statusText.textContent = `${state.currentIndex + 1} из ${playlist.length} • ${state.isPlaying ? 'Играет' : 'Пауза'}`;
      }
    }
    if (dom.playBtn) {
      dom.playBtn.textContent = state.isPlaying ? '⏸' : '▶';
      dom.playBtn.classList.toggle('is-playing', state.isPlaying);
    }
    if (dom.shuffleBtn) {
      dom.shuffleBtn.classList.toggle('is-active', state.shuffle);
    }
    if (dom.repeatBtn) {
      dom.repeatBtn.textContent = state.repeatMode === 'one' ? '🔂' : '🔁';
      dom.repeatBtn.classList.toggle('is-active', state.repeatMode !== 'none');
      dom.repeatBtn.title =
        state.repeatMode === 'one'
          ? 'Повтор одного трека'
          : state.repeatMode === 'all'
          ? 'Повтор всего списка'
          : 'Без повтора';
    }
    if (dom.volumeSlider) {
      dom.volumeSlider.value = String(Math.round(state.volume * 100));
    }

    updateProgressUI();
    renderPlaylist();
  }

  function mount(container) {
    dom.container = container;
    loadSettings();

    container.innerHTML = `
      <div class="fw-player-widget" data-role="dropzone">
        <div class="fw-player-header">
          <div class="fw-player-meta">
            <div class="fw-player-title" data-role="title">Плейлист пуст</div>
            <div class="fw-player-status" data-role="status">Добавьте MP3, WAV, FLAC или OGG</div>
          </div>
          <div class="fw-player-actions-top">
            <input type="file" accept="audio/*" multiple data-role="file-input" style="display: none;" />
            <button type="button" class="fw-btn fw-btn-secondary fw-btn-sm" data-action="add-files">+ Файлы</button>
            <button type="button" class="fw-btn fw-btn-ghost fw-btn-sm" data-action="clear" title="Очистить плейлист">Очистить</button>
          </div>
        </div>

        <div class="fw-player-progress-wrap">
          <span class="fw-player-time" data-role="cur-time">0:00</span>
          <input type="range" min="0" max="1000" value="0" class="fw-slider fw-player-seek" data-role="seek" />
          <span class="fw-player-time" data-role="tot-time">0:00</span>
        </div>

        <div class="fw-player-controls-bar">
          <div class="fw-player-main-btns">
            <button type="button" class="fw-btn fw-btn-ghost" data-action="shuffle" title="Перемешать">🔀</button>
            <button type="button" class="fw-btn fw-btn-ghost" data-action="prev" title="Предыдущий трек">⏮</button>
            <button type="button" class="fw-btn fw-btn-primary" data-action="toggle" title="Старт / Пауза">▶</button>
            <button type="button" class="fw-btn fw-btn-ghost" data-action="next" title="Следующий трек">⏭</button>
            <button type="button" class="fw-btn fw-btn-ghost" data-action="repeat" title="Повтор">🔁</button>
          </div>
          <div class="fw-player-vol-wrap">
            <span>🔊</span>
            <input type="range" min="0" max="100" value="80" class="fw-slider" data-role="volume" title="Громкость плеера" />
          </div>
        </div>

        <div class="fw-player-list" data-role="playlist"></div>
      </div>
    `;

    dom.dropzone = container.querySelector('[data-role="dropzone"]');
    dom.trackTitle = container.querySelector('[data-role="title"]');
    dom.statusText = container.querySelector('[data-role="status"]');
    dom.fileInput = container.querySelector('[data-role="file-input"]');
    dom.currentTimeEl = container.querySelector('[data-role="cur-time"]');
    dom.totalTimeEl = container.querySelector('[data-role="tot-time"]');
    dom.progressSlider = container.querySelector('[data-role="seek"]');
    dom.playBtn = container.querySelector('[data-action="toggle"]');
    dom.shuffleBtn = container.querySelector('[data-action="shuffle"]');
    dom.repeatBtn = container.querySelector('[data-action="repeat"]');
    dom.volumeSlider = container.querySelector('[data-role="volume"]');
    dom.playlistEl = container.querySelector('[data-role="playlist"]');

    // Кнопки управления
    container.querySelector('[data-action="add-files"]').addEventListener('click', () => {
      dom.fileInput.click();
    });

    container.querySelector('[data-action="clear"]').addEventListener('click', clearPlaylist);

    dom.fileInput.addEventListener('change', (e) => {
      addFiles(e.target.files);
      dom.fileInput.value = '';
    });

    dom.playBtn.addEventListener('click', togglePlay);
    container.querySelector('[data-action="prev"]').addEventListener('click', prevTrack);
    container.querySelector('[data-action="next"]').addEventListener('click', nextTrack);
    dom.shuffleBtn.addEventListener('click', toggleShuffle);
    dom.repeatBtn.addEventListener('click', cycleRepeatMode);

    dom.volumeSlider.addEventListener('input', (e) => {
      setVolume(Number(e.target.value) / 100);
    });

    // Перемотка
    dom.progressSlider.addEventListener('pointerdown', () => {
      isSeeking = true;
    });
    dom.progressSlider.addEventListener('input', (e) => {
      if (audio && Number.isFinite(audio.duration)) {
        const previewSec = (Number(e.target.value) / 1000) * audio.duration;
        dom.currentTimeEl.textContent = formatDuration(previewSec);
      }
    });
    dom.progressSlider.addEventListener('change', (e) => {
      if (audio && Number.isFinite(audio.duration)) {
        audio.currentTime = (Number(e.target.value) / 1000) * audio.duration;
      }
      isSeeking = false;
    });

    // Drag-and-Drop аудиофайлов прямо на карточку плеера
    ['dragenter', 'dragover'].forEach((evtName) => {
      dom.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.add('is-dragover');
      });
    });

    ['dragleave', 'drop'].forEach((evtName) => {
      dom.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dom.dropzone.classList.remove('is-dragover');
      });
    });

    dom.dropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        addFiles(e.dataTransfer.files);
      }
    });

    render();
  }

  // Публичный API и регистрация виджета
  window.FlowPlayerModule = {
    mount,
    addFiles,
    playTrack,
    pauseTrack,
    togglePlay,
    nextTrack,
    prevTrack,
    clearPlaylist
  };

  if (window.FlowWorkspace && typeof window.FlowWorkspace.registerWidget === 'function') {
    window.FlowWorkspace.registerWidget({
      id: 'player',
      title: 'Аудиоплеер',
      defaultVisible: true,
      mount
    });
  }
})();
