/**
 * Модуль «Онлайн-радио» (radio.js)
 * Исправлено: отложенная безопасная проверка потоков через AbortController
 * после полной загрузки страницы (браузер больше не крутит спиннер загрузки).
 */

(function () {
  'use strict';

  const CUSTOM_STATIONS_KEY = 'flow_radio_custom_v2';
  const HIDDEN_STATIONS_KEY = 'flow_radio_hidden_v2';
  const HEALTH_CACHE_KEY = 'flow_radio_health_v2';

  const DEFAULT_STATIONS = [
    { id: 'r1', name: 'Anon.FM', genre: 'anime', country: 'RU', url: 'https://anon.fm' },
    { id: 'r2', name: 'Русское Радио', genre: 'pop', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r3', name: 'DFM Дискач 90-х', genre: '1990s', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r4', name: 'Европа Плюс', genre: 'pop', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r5', name: 'Ретро FM', genre: '1980s', country: 'RU', url: 'https://streamr.ru' },
    { id: 'r6', name: 'Радио Рекорд', genre: 'dance', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r7', name: 'Record Chill-Out', genre: 'chillout', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r8', name: 'Record Lo-Fi', genre: 'lofi', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r9', name: 'Record Synthwave', genre: 'synthwave', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r10', name: 'Наше Радио', genre: 'rock', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r11', name: 'Радио Джаз', genre: 'jazz', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r12', name: 'Радио Классик', genre: 'classical', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r13', name: 'Monte Carlo', genre: 'lounge', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r14', name: 'Радио Шоколад', genre: 'lounge', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r15', name: 'Maximum', genre: 'rock', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r16', name: 'Хит FM', genre: 'hits', country: 'RU', url: 'https://hostingradio.ru' },
    { id: 'r17', name: 'Вести FM', genre: 'news', country: 'RU', url: 'https://cdnvideo.ru' },
    { id: 'r18', name: 'Lofi Girl Radio', genre: 'lofi', country: 'INT', url: 'https://streamafrica.net' },
    { id: 'r19', name: 'SomaFM Groove Salad', genre: 'ambient', country: 'INT', url: 'https://somafm.com' },
    { id: 'r20', name: 'SomaFM Drone Zone', genre: 'ambient', country: 'INT', url: 'https://somafm.com' },
    { id: 'r21', name: 'Nightride FM', genre: 'synthwave', country: 'INT', url: 'https://nightride.fm' },
    { id: 'r22', name: 'Radio Paradise', genre: 'indie', country: 'INT', url: 'https://radioparadise.com' }
  ];

  const GENRES = [
    { id: 'all', label: 'Топ' },
    { id: 'lofi', label: 'Lo-Fi' },
    { id: 'ambient', label: 'Эмбиент' },
    { id: 'chillout', label: 'Чилаут' },
    { id: 'focus', label: 'Фокус' },
    { id: 'jazz', label: 'Джаз' },
    { id: 'classical', label: 'Классика' },
    { id: 'lounge', label: 'Лаунж' },
    { id: 'synthwave', label: 'Синтвейв' },
    { id: '1980s', label: '80-90-е' },
    { id: 'rock', label: 'Рок' },
    { id: 'indie', label: 'Инди' },
    { id: 'dance', label: 'Электроника' },
    { id: 'pop', label: 'Поп' },
    { id: 'hits', label: 'Хит-поп' },
    { id: 'anime', label: 'Аниме' },
    { id: 'news', label: 'Новости' }
  ];

  let customStations = loadJson(CUSTOM_STATIONS_KEY, []);
  let hiddenIds = new Set(loadJson(HIDDEN_STATIONS_KEY, []));
  let healthCache = loadJson(HEALTH_CACHE_KEY, {});
  let selectedCountry = 'RU';
  let selectedGenre = 'all';
  let searchQuery = '';
  let rootEl = null;
  let probeStarted = false;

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

  function getAllStations() {
    return [...DEFAULT_STATIONS, ...customStations].filter((s) => !hiddenIds.has(s.id));
  }

  function getFilteredStations() {
    return getAllStations().filter((st) => {
      if (selectedCountry !== 'ALL' && st.country !== selectedCountry) return false;
      if (selectedGenre !== 'all') {
        if (selectedGenre === '1980s') {
          if (st.genre !== '1980s' && st.genre !== '1990s') return false;
        } else if (selectedGenre === 'focus') {
          if (!['lofi', 'ambient', 'chillout', 'classical'].includes(st.genre)) return false;
        } else if (st.genre !== selectedGenre) {
          return false;
        }
      }
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        if (!st.name.toLowerCase().includes(q) && !st.genre.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }

  // Безопасная фоновая проверка через fetch + AbortController (не вешает загрузку страницы)
  async function probeSingleStation(station) {
    const now = Date.now();
    const cached = healthCache[station.id];
    if (cached && now - cached.ts < 6 * 3600 * 1000) {
      return cached.ok;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    let ok = true;

    try {
      await fetch(station.url, {
        method: 'GET',
        mode: 'no-cors',
        cache: 'no-store',
        signal: controller.signal
      });
      ok = true;
    } catch (err) {
      // Если сработал таймаут или сетевой отказ — помечаем как недоступную
      ok = false;
    } finally {
      clearTimeout(timer);
    }

    healthCache[station.id] = { ok, ts: Date.now() };
    saveJson(HEALTH_CACHE_KEY, healthCache);
    return ok;
  }

  function scheduleBackgroundProbe() {
    if (probeStarted) return;
    probeStarted = true;

    const startProbing = () => {
      // Ждём 4.5 секунды после полной загрузки страницы, чтобы браузер давно закрыл индикатор загрузки
      setTimeout(async () => {
        const stations = getAllStations();
        for (const st of stations) {
          if (document.hidden) continue;
          const ok = await probeSingleStation(st);
          if (!ok && rootEl) {
            const item = rootEl.querySelector(`[data-station-id="${st.id}"]`);
            if (item) item.classList.add('is-offline');
          }
          // Пауза между запросами, чтобы не нагружать сеть
          await new Promise((r) => setTimeout(r, 350));
        }
      }, 4500);
    };

    if (document.readyState === 'complete') {
      startProbing();
    } else {
      window.addEventListener('load', startProbing, { once: true });
    }
  }
  function injectStyles() {
    if (document.getElementById('fw-radio-styles')) return;
    const style = document.createElement('style');
    style.id = 'fw-radio-styles';
    style.textContent = `
      .pc-pane { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--text); }
      .pc-top-slot { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .pc-phdr { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
      .pc-ptitle { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
      .pc-badge { font-size: 10.5px; color: var(--muted); background: rgba(255,255,255,.07); padding: 1px 7px; border-radius: 8px; }
      .r-sbar { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; }
      .r-csel, .r-sinp {
        background: rgba(255,255,255,.06);
        border: 1px solid var(--brd);
        color: var(--text);
        border-radius: 10px;
        height: 28px;
        padding: 0 8px;
        font-size: 11.5px;
        outline: none;
      }
      .r-sinp { flex: 1; min-width: 80px; }
      .r-sinp:focus, .r-csel:focus { border-color: var(--work); }
      .r-sbtn {
        height: 28px;
        padding: 0 10px;
        border-radius: 10px;
        font-size: 11.5px;
        font-weight: 500;
        background: rgba(91,155,213,.22);
        color: #fff;
        border: 1px solid rgba(91,155,213,.45);
        white-space: nowrap;
      }
      .r-sbtn.is-add { background: rgba(255,255,255,.07); border-color: var(--brd); }
      .r-genres { display: flex; flex-wrap: wrap; gap: 4px; }
      .r-gchip {
        background: rgba(255,255,255,.05);
        color: var(--muted);
        border-radius: 9px;
        border: 1px solid transparent;
        font-size: 10.5px;
        padding: 3px 7px;
      }
      .r-gchip:hover { color: var(--text); background: rgba(255,255,255,.09); }
      .r-gchip.active { background: rgba(91,155,213,.22); color: #fff; border-color: rgba(91,155,213,.55); }
      .pc-list {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding-right: 2px;
      }
      .pc-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 9px;
        border-radius: 12px;
        background: rgba(255,255,255,.035);
        border: 1px solid rgba(255,255,255,.06);
        cursor: pointer;
        transition: background .18s, border-color .18s;
      }
      .pc-item:hover { background: rgba(255,255,255,.08); border-color: rgba(255,255,255,.15); }
      .pc-item.is-playing { background: rgba(91,155,213,.18); border-color: rgba(91,155,213,.55); }
      .pc-item.is-offline { opacity: .48; }
      .pc-ileft { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
      .pc-ico {
        width: 24px;
        height: 24px;
        border-radius: 7px;
        background: rgba(91,155,213,.18);
        color: var(--work);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        flex-shrink: 0;
      }
      .pc-meta { min-width: 0; flex: 1; }
      .pc-name { font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pc-sub { font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pc-iacts { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
      .pc-star, .pc-del {
        background: none;
        color: var(--muted);
        font-size: 13px;
        padding: 2px 4px;
        border-radius: 6px;
      }
      .pc-star:hover { color: #facc15; background: rgba(255,255,255,.08); }
      .pc-star.is-fav { color: #facc15; }
      .pc-del:hover { color: var(--w3); background: rgba(224,90,90,.15); }
      .r-add-box {
        display: none;
        flex-direction: column;
        gap: 5px;
        padding: 7px;
        border-radius: 12px;
        background: rgba(0,0,0,.25);
        border: 1px solid var(--brd);
      }
      .r-add-box.open { display: flex; }
      .r-add-row { display: flex; gap: 5px; }
    `;
    document.head.appendChild(style);
  }

  let activeStationId = null;
  let favStationIds = new Set();

  function renderList() {
    if (!rootEl) return;
    const listEl = rootEl.querySelector('#r-list');
    const countEl = rootEl.querySelector('#r-count');
    if (!listEl) return;

    const items = getFilteredStations();
    if (countEl) countEl.textContent = String(items.length);

    if (!items.length) {
      listEl.innerHTML = '<div style="text-align:center;color:var(--muted);font-size:11.5px;padding:18px 8px">Станции не найдены</div>';
      return;
    }

    listEl.innerHTML = items.map((st) => {
      const isPlaying = st.id === activeStationId;
      const isFav = favStationIds.has(st.id);
      const isOffline = healthCache[st.id] && healthCache[st.id].ok === false;
      const isCustom = st.id.startsWith('custom_');
      return `
        <div class="pc-item ${isPlaying ? 'is-playing' : ''} ${isOffline ? 'is-offline' : ''}" data-station-id="${st.id}">
          <div class="pc-ileft">
            <div class="pc-ico">${isPlaying ? '❚❚' : '📻'}</div>
            <div class="pc-meta">
              <div class="pc-name">${escapeHtml(st.name)}</div>
              <div class="pc-sub">${escapeHtml(st.country)} · ${escapeHtml(st.genre)}${isOffline ? ' · нет ответа' : ''}</div>
            </div>
          </div>
          <div class="pc-iacts">
            <button type="button" class="pc-star ${isFav ? 'is-fav' : ''}" data-fav-id="${st.id}" title="В избранное">★</button>
            ${isCustom ? `<button type="button" class="pc-del" data-del-id="${st.id}" title="Удалить">✕</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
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

  function mount(container) {
    rootEl = container;
    injectStyles();

    container.innerHTML = `
      <div class="pc-pane">
        <div class="pc-top-slot">
          <div class="pc-phdr">
            <div class="pc-ptitle"><span>📻 Онлайн-радио</span></div>
            <span id="r-count" class="pc-badge">0</span>
          </div>

          <div class="r-sbar">
            <select id="r-country" class="r-csel" title="Страна">
              <option value="RU" selected>Россия</option>
              <option value="INT">Мир</option>
              <option value="ALL">Все</option>
            </select>
            <input type="text" id="r-search" class="r-sinp" placeholder="Жанр или название..." />
            <button type="button" id="r-find-btn" class="r-sbtn">Найти</button>
            <button type="button" id="r-toggle-add" class="r-sbtn is-add">+ URL</button>
          </div>

          <div id="r-add-box" class="r-add-box">
            <div class="r-add-row">
              <input type="text" id="r-new-name" class="r-sinp" placeholder="Название станции" />
              <input type="text" id="r-new-url" class="r-sinp" placeholder="https://поток..." />
              <button type="button" id="r-save-url" class="r-sbtn">Добавить</button>
            </div>
          </div>

          <div class="r-genres" id="r-genres">
            ${GENRES.map((g) => `<button type="button" class="r-gchip ${g.id === selectedGenre ? 'active' : ''}" data-genre="${g.id}">${g.label}</button>`).join('')}
          </div>
        </div>

        <div id="r-list" class="pc-list"></div>
      </div>
    `;

    const countrySel = container.querySelector('#r-country');
    const searchInp = container.querySelector('#r-search');
    const findBtn = container.querySelector('#r-find-btn');
    const toggleAddBtn = container.querySelector('#r-toggle-add');
    const addBox = container.querySelector('#r-add-box');
    const saveUrlBtn = container.querySelector('#r-save-url');

    countrySel.addEventListener('change', () => {
      selectedCountry = countrySel.value;
      renderList();
    });

    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value.trim();
      renderList();
    });

    findBtn.addEventListener('click', () => {
      searchQuery = searchInp.value.trim();
      renderList();
    });

    toggleAddBtn.addEventListener('click', () => {
      addBox.classList.toggle('open');
    });

    saveUrlBtn.addEventListener('click', () => {
      const nameInp = container.querySelector('#r-new-name');
      const urlInp = container.querySelector('#r-new-url');
      const name = nameInp.value.trim();
      const url = urlInp.value.trim();
      if (!name || !url) return;

      const newSt = {
        id: 'custom_' + Date.now(),
        name,
        genre: 'custom',
        country: selectedCountry === 'INT' ? 'INT' : 'RU',
        url
      };
      customStations.unshift(newSt);
      saveJson(CUSTOM_STATIONS_KEY, customStations);
      nameInp.value = '';
      urlInp.value = '';
      addBox.classList.remove('open');
      renderList();
    });

    container.querySelector('#r-genres').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-genre]');
      if (!chip) return;
      selectedGenre = chip.dataset.genre;
      container.querySelectorAll('.r-gchip').forEach((c) => c.classList.toggle('active', c.dataset.genre === selectedGenre));
      renderList();
    });

    container.querySelector('#r-list').addEventListener('click', (e) => {
      const favBtn = e.target.closest('[data-fav-id]');
      if (favBtn) {
        e.stopPropagation();
        const stId = favBtn.dataset.favId;
        const st = getAllStations().find((s) => s.id === stId);
        if (st && window.FlowWorkspace) {
          window.FlowWorkspace.emit('radio:toggle-fav', st);
        }
        return;
      }

      const delBtn = e.target.closest('[data-del-id]');
      if (delBtn) {
        e.stopPropagation();
        const stId = delBtn.dataset.delId;
        customStations = customStations.filter((s) => s.id !== stId);
        saveJson(CUSTOM_STATIONS_KEY, customStations);
        renderList();
        return;
      }

      const itemEl = e.target.closest('[data-station-id]');
      if (itemEl) {
        const stId = itemEl.dataset.stationId;
        const st = getAllStations().find((s) => s.id === stId);
        if (st && window.FlowWorkspace) {
          window.FlowWorkspace.emit('media:play-radio', st);
        }
      }
    });

    if (window.FlowWorkspace) {
      window.FlowWorkspace.on('media:state', (payload) => {
        activeStationId = payload && payload.source === 'radio' && payload.playing ? payload.id : null;
        renderList();
      });
      window.FlowWorkspace.on('radio:favs-updated', (ids) => {
        favStationIds = new Set(Array.isArray(ids) ? ids : []);
        renderList();
      });
    }

    renderList();
    scheduleBackgroundProbe();
  }

  if (window.FlowWorkspace) {
    window.FlowWorkspace.registerWidget({
      id: 'radio',
      title: 'Онлайн-радио',
      minHeight: 130,
      condenseHeight: 175,
      mount
    });
  }
})();
