/**
 * Модуль онлайн-радио для фокуса (radio.js)
 * Регистрируется как виджет 'radio' в FlowWorkspace
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'flow_radio_state_v2';
  const CUSTOM_STATIONS_KEY = 'flow_radio_custom_v2';

  // Базовый набор проверенных потоков для работы и концентрации
  const DEFAULT_STATIONS = [
    {
      id: 'groove-salad',
      name: 'SomaFM: Groove Salad',
      genre: 'Ambient / Downtempo',
      url: 'https://somafm.com'
    },
    {
      id: 'drone-zone',
      name: 'SomaFM: Drone Zone',
      genre: 'Deep Ambient',
      url: 'https://somafm.com'
    },
    {
      id: 'defcon-radio',
      name: 'SomaFM: DEF CON',
      genre: 'Electronic / Focus',
      url: 'https://somafm.com'
    },
    {
      id: 'lofi-girl-synth',
      name: 'Nightride FM',
      genre: 'Synthwave / Chill',
      url: 'https://nightride.fm'
    },
    {
      id: 'chillsky',
      name: 'Chillsky Lo-Fi',
      genre: 'Lo-Fi Beats',
      url: 'https://radioca.st'
    },
    {
      id: 'classic-fm',
      name: 'Venice Classic Radio',
      genre: 'Classical',
      url: 'https://streamingpulse.com'
    }
  ];

  let state = {
    currentStationId: DEFAULT_STATIONS[0].id,
    isPlaying: false,
    wasPlayingBeforeReload: false,
    volume: 0.7,
    searchQuery: ''
  };

  let customStations = [];
  let audio = null;
  let dom = {};
  let pendingResume = false;

  // --- 1. Работа с хранилищем ---
  function loadData() {
    try {
      const rawCustom = localStorage.getItem(CUSTOM_STATIONS_KEY);
      if (rawCustom) {
        const parsedCustom = JSON.parse(rawCustom);
        if (Array.isArray(parsedCustom)) {
          customStations = parsedCustom;
        }
      }

      const rawState = localStorage.getItem(STORAGE_KEY);
      if (rawState) {
        const parsedState = JSON.parse(rawState);
        // Запоминаем, играло ли радио до перезагрузки страницы
        const shouldResume = Boolean(parsedState.isPlaying);
        state = {
          ...state,
          ...parsedState,
          isPlaying: false,
          wasPlayingBeforeReload: shouldResume
        };
      }
    } catch (e) {}
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        currentStationId: state.currentStationId,
        isPlaying: state.isPlaying,
        volume: state.volume
      }));
    } catch (e) {}
  }

  function saveCustomStations() {
    try {
      localStorage.setItem(CUSTOM_STATIONS_KEY, JSON.stringify(customStations));
    } catch (e) {}
  }

  function getAllStations() {
    return [...DEFAULT_STATIONS, ...customStations];
  }

  function getCurrentStation() {
    const all = getAllStations();
    return all.find((s) => s.id === state.currentStationId) || all[0];
  }

  // --- 2. Аудиодвижок и синхронизация с общим плеером ---
  function initAudio() {
    if (audio) return audio;

    audio = new Audio();
    audio.crossOrigin = 'anonymous';
    audio.preload = 'none';
    audio.volume = state.volume;

    audio.addEventListener('playing', () => {
      state.isPlaying = true;
      state.wasPlayingBeforeReload = false;
      pendingResume = false;
      saveState();
      updateMediaSession();
      emitRadioState('playing');
      render();
    });

    audio.addEventListener('pause', () => {
      state.isPlaying = false;
      saveState();
      emitRadioState('paused');
      render();
    });

    audio.addEventListener('waiting', () => {
      if (dom.statusText) {
        dom.statusText.textContent = 'Буферизация потока...';
      }
    });

    audio.addEventListener('error', () => {
      state.isPlaying = false;
      saveState();
      if (dom.statusText) {
        dom.statusText.textContent = 'Ошибка потока (попробуйте другую станцию)';
      }
      emitRadioState('error');
      render();
    });

    // Слушаем события от локального плеера (player.js), чтобы не играть одновременно
    if (window.FlowWorkspace && typeof window.FlowWorkspace.on === 'function') {
      window.FlowWorkspace.on('player:play', () => {
        if (state.isPlaying) {
          stopRadio(false);
        }
      });
    }

    return audio;
  }

  function emitRadioState(status) {
    const station = getCurrentStation();
    if (window.FlowWorkspace && typeof window.FlowWorkspace.emit === 'function') {
      window.FlowWorkspace.emit('radio:state', {
        status,
        isPlaying: state.isPlaying,
        station,
        volume: state.volume
      });
      if (status === 'playing') {
        window.FlowWorkspace.emit('radio:play', { station });
      }
    }
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    const station = getCurrentStation();
    if (!station) return;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: station.name,
        artist: station.genre || 'Flow Radio',
        album: 'Flow Workplace'
      });

      navigator.mediaSession.setActionHandler('play', () => playRadio());
      navigator.mediaSession.setActionHandler('pause', () => stopRadio(true));
      navigator.mediaSession.setActionHandler('nexttrack', () => nextStation());
      navigator.mediaSession.setActionHandler('previoustrack', () => prevStation());
    } catch (e) {}
  }

  function playRadio(stationId) {
    const el = initAudio();
    if (stationId) {
      state.currentStationId = stationId;
    }
    const station = getCurrentStation();
    if (!station) return;

    if (dom.statusText) {
      dom.statusText.textContent = `Подключение: ${station.name}...`;
    }

    // Всегда обновляем src с анти-кэш меткой для живых потоков, если поток был остановлен
    el.pause();
    el.src = station.url;
    el.volume = state.volume;

    const playPromise = el.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => {
        // Браузер заблокировал автовоспроизведение до взаимодействия пользователя
        state.isPlaying = false;
        pendingResume = true;
        if (dom.statusText) {
          dom.statusText.textContent = 'Нажмите в любом месте или Play для запуска эфира';
        }
        render();
      });
    }
  }

  function stopRadio(updateSaved = true) {
    pendingResume = false;
    state.wasPlayingBeforeReload = false;
    if (audio) {
      audio.pause();
      // Сбрасываем src, чтобы браузер не продолжал качать бесконечный поток в фоне
      audio.removeAttribute('src');
      audio.load();
    }
    state.isPlaying = false;
    if (updateSaved) {
      saveState();
    }
    emitRadioState('paused');
    render();
  }

  function toggleRadio() {
    if (state.isPlaying) {
      stopRadio(true);
    } else {
      playRadio();
    }
  }

  function nextStation() {
    const all = getAllStations();
    if (!all.length) return;
    const idx = all.findIndex((s) => s.id === state.currentStationId);
    const nextIdx = (idx + 1) % all.length;
    playRadio(all[nextIdx].id);
  }

  function prevStation() {
    const all = getAllStations();
    if (!all.length) return;
    const idx = all.findIndex((s) => s.id === state.currentStationId);
    const prevIdx = (idx - 1 + all.length) % all.length;
    playRadio(all[prevIdx].id);
  }

  function setVolume(val) {
    const clamped = Math.max(0, Math.min(1, Number(val)));
    state.volume = clamped;
    if (audio) {
      audio.volume = clamped;
    }
    saveState();
    render();
  }

  // --- 3. Добавление и удаление пользовательских станций ---
  function addCustomStation(name, url, genre) {
    const cleanName = name.trim();
    const cleanUrl = url.trim();
    if (!cleanName || !cleanUrl) return;

    const newStation = {
      id: 'custom-' + Date.now(),
      name: cleanName,
      genre: (genre || 'Custom Stream').trim(),
      url: cleanUrl,
      isCustom: true
    };

    customStations.push(newStation);
    saveCustomStations();
    playRadio(newStation.id);
    render();
  }

  function removeCustomStation(id) {
    const wasCurrent = state.currentStationId === id;
    customStations = customStations.filter((s) => s.id !== id);
    saveCustomStations();
    if (wasCurrent) {
      stopRadio(true);
      state.currentStationId = DEFAULT_STATIONS[0].id;
    }
    render();
  }

  // --- 4. Отрисовка интерфейса ---
  function renderStationList() {
    if (!dom.listContainer) return;

    const query = state.searchQuery.toLowerCase().trim();
    const stations = getAllStations().filter((s) => {
      if (!query) return true;
      return (
        s.name.toLowerCase().includes(query) ||
        (s.genre && s.genre.toLowerCase().includes(query))
      );
    });

    if (!stations.length) {
      dom.listContainer.innerHTML = `<div class="fw-radio-empty">Станции не найдены</div>`;
      return;
    }

    dom.listContainer.innerHTML = stations
      .map((station) => {
        const isCurrent = station.id === state.currentStationId;
        const isPlayingThis = isCurrent && state.isPlaying;
        return `
          <div class="fw-radio-item ${isCurrent ? 'is-active' : ''}" data-station-id="${station.id}">
            <div class="fw-radio-item-main">
              <span class="fw-radio-indicator">${isPlayingThis ? '🔊' : isCurrent ? '⏸' : '📻'}</span>
              <div class="fw-radio-meta">
                <div class="fw-radio-name">${escapeHtml(station.name)}</div>
                <div class="fw-radio-genre">${escapeHtml(station.genre || '')}</div>
              </div>
            </div>
            ${
              station.isCustom
                ? `<button type="button" class="fw-btn-icon fw-radio-del" data-del-id="${station.id}" title="Удалить станцию">✕</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    dom.listContainer.querySelectorAll('.fw-radio-item').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-del-id]')) return;
        const id = row.dataset.stationId;
        if (id === state.currentStationId && state.isPlaying) {
          stopRadio(true);
        } else {
          playRadio(id);
        }
      });
    });

    dom.listContainer.querySelectorAll('[data-del-id]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeCustomStation(btn.dataset.delId);
      });
    });
  }

  function render() {
    if (!dom.container) return;

    const current = getCurrentStation();
    if (dom.nowPlayingTitle) {
      dom.nowPlayingTitle.textContent = current ? current.name : 'Станция не выбрана';
    }
    if (dom.statusText) {
      if (state.isPlaying) {
        dom.statusText.textContent = `В эфире • ${current ? current.genre : ''}`;
      } else if (pendingResume || state.wasPlayingBeforeReload) {
        dom.statusText.textContent = 'Ожидает клика для продолжения эфира...';
      } else {
        dom.statusText.textContent = 'Пауза';
      }
    }
    if (dom.playBtn) {
      dom.playBtn.textContent = state.isPlaying ? '⏹ Стоп' : '▶ Эфир';
      dom.playBtn.classList.toggle('is-playing', state.isPlaying);
    }
    if (dom.volumeSlider) {
      dom.volumeSlider.value = String(Math.round(state.volume * 100));
    }

    renderStationList();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function mount(container) {
    dom.container = container;
    loadData();

    container.innerHTML = `
      <div class="fw-radio-widget">
        <div class="fw-radio-header">
          <div class="fw-radio-now">
            <div class="fw-radio-title" data-role="title">SomaFM: Groove Salad</div>
            <div class="fw-radio-status" data-role="status">Пауза</div>
          </div>
          <div class="fw-radio-controls">
            <button type="button" class="fw-btn fw-btn-ghost" data-action="prev" title="Предыдущая станция">⏮</button>
            <button type="button" class="fw-btn fw-btn-primary" data-action="toggle">▶ Эфир</button>
            <button type="button" class="fw-btn fw-btn-ghost" data-action="next" title="Следующая станция">⏭</button>
          </div>
        </div>

        <div class="fw-radio-toolbar">
          <input type="search" class="fw-input fw-radio-search" data-role="search" placeholder="Поиск станции..." />
          <div class="fw-radio-vol-wrap">
            <span>🔈</span>
            <input type="range" min="0" max="100" value="70" class="fw-slider" data-role="volume" title="Громкость радио" />
          </div>
          <button type="button" class="fw-btn fw-btn-secondary fw-btn-sm" data-action="toggle-add" title="Добавить поток">+ Поток</button>
        </div>

        <form class="fw-radio-add-form" data-role="add-form" style="display: none;">
          <input type="text" class="fw-input" name="name" placeholder="Название (например, Lo-Fi)" required />
          <input type="url" class="fw-input" name="url" placeholder="URL потока (https://...)" required />
          <input type="text" class="fw-input" name="genre" placeholder="Жанр (необязательно)" />
          <div class="fw-radio-add-actions">
            <button type="submit" class="fw-btn fw-btn-primary fw-btn-sm">Сохранить</button>
            <button type="button" class="fw-btn fw-btn-ghost fw-btn-sm" data-action="cancel-add">Отмена</button>
          </div>
        </form>

        <div class="fw-radio-list" data-role="list"></div>
      </div>
    `;

    dom.nowPlayingTitle = container.querySelector('[data-role="title"]');
    dom.statusText = container.querySelector('[data-role="status"]');
    dom.playBtn = container.querySelector('[data-action="toggle"]');
    dom.prevBtn = container.querySelector('[data-action="prev"]');
    dom.nextBtn = container.querySelector('[data-action="next"]');
    dom.searchInput = container.querySelector('[data-role="search"]');
    dom.volumeSlider = container.querySelector('[data-role="volume"]');
    dom.addForm = container.querySelector('[data-role="add-form"]');
    dom.listContainer = container.querySelector('[data-role="list"]');

    dom.playBtn.addEventListener('click', toggleRadio);
    dom.prevBtn.addEventListener('click', prevStation);
    dom.nextBtn.addEventListener('click', nextStation);

    dom.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderStationList();
    });

    dom.volumeSlider.addEventListener('input', (e) => {
      setVolume(Number(e.target.value) / 100);
    });

    container.querySelector('[data-action="toggle-add"]').addEventListener('click', () => {
      const isHidden = dom.addForm.style.display === 'none';
      dom.addForm.style.display = isHidden ? 'flex' : 'none';
    });

    container.querySelector('[data-action="cancel-add"]').addEventListener('click', () => {
      dom.addForm.reset();
      dom.addForm.style.display = 'none';
    });

    dom.addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(dom.addForm);
      addCustomStation(fd.get('name'), fd.get('url'), fd.get('genre'));
      dom.addForm.reset();
      dom.addForm.style.display = 'none';
    });

    // Автовозобновление радио после перезагрузки страницы при первом действии пользователя
    if (state.wasPlayingBeforeReload) {
      pendingResume = true;
      const resumeOnInteraction = () => {
        if (pendingResume && !state.isPlaying) {
          playRadio(state.currentStationId);
        }
        window.removeEventListener('pointerdown', resumeOnInteraction);
        window.removeEventListener('keydown', resumeOnInteraction);
      };
      window.addEventListener('pointerdown', resumeOnInteraction);
      window.addEventListener('keydown', resumeOnInteraction);
    }

    render();
  }

  // Публичный API и регистрация виджета
  window.FlowRadioModule = {
    mount,
    playRadio,
    stopRadio,
    toggleRadio,
    nextStation,
    prevStation,
    setVolume
  };

  if (window.FlowWorkspace && typeof window.FlowWorkspace.registerWidget === 'function') {
    window.FlowWorkspace.registerWidget({
      id: 'radio',
      title: 'Радио для фокуса',
      defaultVisible: true,
      mount
    });
  }
})();
