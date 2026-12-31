/**
 * Универсальный модуль задач Flow Workplace (tasks.js) — Часть 1/2
 * Парковка мыслей -> Радиальное меню -> Дата/Время -> Матрица Эйзенхауэра + Канбан (Drag-and-Drop)
 * -> Фокус 1-3-5 + Автоматические столбы на дорожке дня (shift-walk.js).
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'flow_tasks_hub_v1';

  const COLORS = [
    { id: 'blue',   label: 'Поток',    hex: '#5b9bd5', bg: 'rgba(91, 155, 213, .16)',  brd: 'rgba(91, 155, 213, .52)' },
    { id: 'mint',   label: 'Мята',     hex: '#68b88e', bg: 'rgba(104, 184, 142, .16)', brd: 'rgba(104, 184, 142, .52)' },
    { id: 'amber',  label: 'Янтарь',   hex: '#e5c05b', bg: 'rgba(229, 192, 91, .16)',  brd: 'rgba(229, 192, 91, .52)' },
    { id: 'orange', label: 'Терракот', hex: '#e09f5a', bg: 'rgba(224, 159, 90, .16)',  brd: 'rgba(224, 159, 90, .52)' },
    { id: 'coral',  label: 'Коралл',   hex: '#e06c75', bg: 'rgba(224, 108, 117, .16)', brd: 'rgba(224, 108, 117, .52)' },
    { id: 'violet', label: 'Фиолет',   hex: '#a78bfa', bg: 'rgba(167, 139, 250, .16)', brd: 'rgba(167, 139, 250, .52)' }
  ];

  const ALERT_MODES = [
    { id: 'remind',    icon: '🔔', label: 'Напоминание' },
    { id: 'countdown', icon: '⏳', label: 'Таймер' },
    { id: 'both',      icon: '🔔⏳', label: 'Оба сразу' },
    { id: 'none',      icon: '🔕', label: 'Без сигнала' }
  ];

  const QUADRANTS = [
    { id: 'do',       title: 'Срочно и важно',     sub: 'Сделать первым',   accent: '#e06c75' },
    { id: 'schedule', title: 'Важно, не срочно',   sub: 'Запланировать',    accent: '#5b9bd5' },
    { id: 'delegate', title: 'Срочно, не важно',   sub: 'Делегировать',     accent: '#e5c05b' },
    { id: 'drop',     title: 'Не срочно, не важно',sub: 'Позже / Отсеять',  accent: '#9aa1b0' }
  ];

  const KANBAN_COLS = [
    { id: 'plan',   label: 'В планах' },
    { id: 'work',   label: 'В работе' },
    { id: 'review', label: 'На согласовании' },
    { id: 'done',   label: 'Готово' }
  ];

  let state = loadState();
  let bodyEl = null;
  let wizardEl = null;
  let tickTimer = null;
  let draggedTaskId = null;

  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      return {
        view: ['stickers', 'matrix', 'kanban', 'focus'].includes(raw?.view) ? raw.view : 'stickers',
        items: Array.isArray(raw?.items) ? raw.items : []
      };
    } catch (e) {
      return { view: 'stickers', items: [] };
    }
  }

  function saveState() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) {}
    window.FlowShiftWalk?.refresh?.();
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function getColorObj(id) {
    return COLORS.find((c) => c.id === id) || COLORS[0];
  }

  function fmtDueShort(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    if (isToday) return `Сегодня ${hh}:${mm}`;
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}.${mo} ${hh}:${mm}`;
  }

  function fmtCountdown(ts) {
    if (!ts) return '';
    const diff = ts - Date.now();
    if (diff <= 0) return 'Время вышло';
    const sec = Math.floor(diff / 1000);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    if (h > 24) return `${Math.floor(h / 24)}д ${h % 24}ч`;
    if (h > 0) return `${h}ч ${String(m).padStart(2, '0')}м`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function injectStyles() {
    if (document.getElementById('fw-tasks-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-tasks-styles';
    st.textContent = `
      .ft-shell { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 7px; }
      .ft-park { display: flex; flex-direction: column; gap: 5px; flex-shrink: 0; }
      .ft-search-row {
        display: flex; align-items: center; gap: 6px; padding: 0 10px; height: 32px;
        border-radius: 11px; background: rgba(10, 14, 22, .56); border: 1px solid rgba(91, 155, 213, .38);
      }
      .ft-search-row:focus-within { border-color: var(--work); box-shadow: 0 0 0 2px rgba(91, 155, 213, .16); }
      .ft-search-inp {
        flex: 1; min-width: 0; background: transparent; border: none; outline: none;
        color: var(--text); font-size: 12px;
      }
      .ft-thoughts { display: flex; gap: 5px; overflow-x: auto; padding-bottom: 2px; min-height: 26px; }
      .ft-thought-chip {
        display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px;
        background: rgba(255, 255, 255, .06); border: 1px dashed rgba(255, 255, 255, .24);
        color: var(--text); font-size: 11px; white-space: nowrap; cursor: pointer; flex-shrink: 0;
        transition: all .16s;
      }
      .ft-thought-chip:hover { background: rgba(91, 155, 213, .22); border-style: solid; border-color: var(--work); }
      .ft-thought-del { color: var(--muted); font-size: 10px; padding: 0 2px; }
      .ft-thought-del:hover { color: var(--w3); }

      .ft-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; flex-shrink: 0; }
      .ft-tab {
        height: var(--btn-sm-h); padding: 0 6px; font-size: 11px; font-weight: 500;
        background: rgba(10, 14, 22, .5); border: 1px solid var(--brd); color: var(--muted);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .ft-tab.active {
        background: linear-gradient(180deg, rgba(91, 155, 213, .34), rgba(91, 155, 213, .18));
        border-color: rgba(91, 155, 213, .62); color: #eef5fc; font-weight: 600;
      }

      .ft-board { flex: 1 1 0; min-height: 0; overflow-y: auto; overflow-x: hidden; padding-right: 2px; }
      .ft-empty {
        height: 100%; min-height: 80px; display: flex; align-items: center; justify-content: center;
        text-align: center; font-size: 11.5px; color: var(--muted); padding: 12px;
      }

      /* Стикеры */
      .ft-stickers { display: grid; grid-template-columns: repeat(auto-fill, minmax(175px, 1fr)); gap: 7px; }
      .ft-stk {
        border-radius: 12px; padding: 8px 10px; border: 1px solid var(--brd);
        display: flex; flex-direction: column; justify-content: space-between; gap: 6px;
        text-align: left; position: relative; transition: transform .15s;
      }
      .ft-stk.is-done { opacity: .55; }
      .ft-stk-txt { font-size: 12px; font-weight: 500; color: var(--text); line-height: 1.35; word-break: break-word; }
      .ft-stk.is-done .ft-stk-txt { text-decoration: line-through; }
      .ft-stk-meta { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; font-size: 10px; color: var(--muted); }
      .ft-pill { padding: 1px 6px; border-radius: 6px; background: rgba(0, 0, 0, .34); border: 1px solid rgba(255, 255, 255, .08); }
      .ft-stk-acts { display: flex; align-items: center; justify-content: space-between; gap: 4px; border-top: 1px solid rgba(255, 255, 255, .07); padding-top: 5px; }
      .ft-mini-act {
        height: 22px; padding: 0 7px; font-size: 10.5px; border-radius: 6px;
        background: rgba(255, 255, 255, .08); border: 1px solid rgba(255, 255, 255, .1); color: var(--text);
      }

      /* Матрица Эйзенхауэра и Канбан с Drag-and-Drop */
      .ft-matrix { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; height: 100%; min-height: 220px; }
      .ft-qbox {
        border-radius: 12px; background: rgba(10, 14, 22, .46); border: 1px solid var(--brd);
        padding: 7px 8px; display: flex; flex-direction: column; gap: 5px; min-height: 100px; overflow: hidden;
        transition: border-color .15s, background .15s;
      }
      .ft-qhdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 600; flex-shrink: 0; }
      .ft-qlist { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }

      .ft-kanban { display: grid; grid-template-columns: repeat(4, minmax(135px, 1fr)); gap: 6px; height: 100%; min-height: 220px; overflow-x: auto; }
      .ft-kcol {
        border-radius: 12px; background: rgba(10, 14, 22, .46); border: 1px solid var(--brd);
        padding: 7px; display: flex; flex-direction: column; gap: 5px; min-width: 0; overflow: hidden;
        transition: border-color .15s, background .15s;
      }
      .ft-qbox.is-drop-target, .ft-kcol.is-drop-target {
        border-color: var(--rest) !important;
        background: rgba(104, 184, 142, .14) !important;
      }
      .ft-khdr { font-size: 11px; font-weight: 600; color: var(--text); display: flex; justify-content: space-between; flex-shrink: 0; }
      .ft-klist { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
      .ft-kcard {
        padding: 6px 8px; border-radius: 9px; border: 1px solid rgba(255, 255, 255, .09);
        font-size: 11.5px; text-align: left; display: flex; flex-direction: column; gap: 4px;
        cursor: grab; transition: opacity .15s, transform .12s;
      }
      .ft-kcard:active { cursor: grabbing; }
      .ft-kcard.is-dragging-card { opacity: .42; }

      /* Фокус 1-3-5 */
      .ft-focus { display: flex; flex-direction: column; gap: 7px; }
      .ft-fsec {
        border-radius: 12px; background: rgba(10, 14, 22, .46); border: 1px solid var(--brd);
        padding: 7px 9px; display: flex; flex-direction: column; gap: 5px; text-align: left;
      }
      .ft-fhdr { font-size: 11px; font-weight: 700; display: flex; justify-content: space-between; }

      /* Модальный мастер */
      .ft-wiz-bg {
        position: fixed; inset: 0; z-index: 98000; background: rgba(6, 9, 15, .78);
        backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 14px;
      }
      .ft-wiz-card {
        width: 100%; max-width: 400px; background: var(--card-solid); border: 1px solid rgba(255, 255, 255, .18);
        border-radius: 22px; padding: 16px; box-shadow: 0 24px 60px rgba(0, 0, 0, .85);
        display: flex; flex-direction: column; gap: 12px; color: var(--text); text-align: center;
      }
      .ft-radial-wrap { position: relative; width: 276px; height: 276px; margin: 0 auto; user-select: none; }
      .ft-rad-seg {
        position: absolute; width: 68px; height: 42px; border-radius: 13px;
        transform: translate(-50%, -50%); display: flex; flex-direction: column;
        align-items: center; justify-content: center; font-size: 10.5px; font-weight: 600;
        border: 1.5px solid rgba(255, 255, 255, .2); cursor: pointer; transition: transform .15s, box-shadow .15s;
      }
      .ft-rad-seg:hover, .ft-rad-seg.active { transform: translate(-50%, -50%) scale(1.1); box-shadow: 0 0 16px rgba(255, 255, 255, .25); }
      .ft-rad-center {
        position: absolute; left: 50%; top: 50%; width: 124px; height: 124px;
        transform: translate(-50%, -50%); border-radius: 50%; background: rgba(15, 20, 30, .96);
        border: 1px solid rgba(255, 255, 255, .16); display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 5px; padding: 8px;
      }
      .ft-alert-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px; width: 100%; }
      .ft-al-btn {
        padding: 5px 4px; border-radius: 9px; font-size: 10px; font-weight: 600;
        background: rgba(255, 255, 255, .07); border: 1px solid var(--brd); color: var(--text);
      }
      .ft-al-btn:hover { background: rgba(104, 184, 142, .25); border-color: var(--rest); }

      .ft-ez-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
      .ft-ez-cell {
        border-radius: 13px; padding: 9px 8px; background: rgba(10, 14, 22, .65);
        border: 1px solid var(--brd); display: flex; flex-direction: column; gap: 6px; text-align: left;
      }
      .ft-ez-kbtns { display: flex; flex-direction: column; gap: 4px; }
      .ft-ez-kbtn {
        height: 24px; padding: 0 7px; border-radius: 7px; font-size: 10.5px; font-weight: 600;
        background: rgba(255, 255, 255, .07); border: 1px solid rgba(255, 255, 255, .12); color: var(--text);
        text-align: left;
      }
      .ft-ez-kbtn:hover { background: rgba(91, 155, 213, .28); border-color: var(--work); }

      .fw-widget[data-widget-id="tasks"][data-size="mini"] .ft-tabs,
      .fw-widget[data-widget-id="tasks"][data-size="mini"] .ft-board { display: none !important; }
    `;
    document.head.appendChild(st);
  }
  // --- 2. Работа с данными, напоминаниями и экспорт в дорожку дня ---
  function addThought(rawText) {
    const text = String(rawText || '').trim();
    if (!text) return;
    state.items.unshift({
      id: 'tsk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5),
      text,
      isThought: true,
      color: 'blue',
      alertMode: 'none',
      dueAt: null,
      notified: false,
      eisenhower: 'do',
      kanban: 'plan',
      createdAt: Date.now()
    });
    saveState();
    render();
  }

  function deleteItem(id, e) {
    if (e) e.stopPropagation();
    state.items = state.items.filter((x) => x.id !== id);
    saveState();
    render();
  }

  function updateItem(id, patch) {
    const it = state.items.find((x) => x.id === id);
    if (!it) return;
    Object.assign(it, patch);
    saveState();
    render();
  }

  function getTodayScheduleItems() {
    const todayStr = new Date().toDateString();
    return state.items
      .filter((it) => !it.isThought && it.kanban !== 'done' && it.dueAt)
      .filter((it) => new Date(it.dueAt).toDateString() === todayStr)
      .map((it) => {
        const d = new Date(it.dueAt);
        const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const qTitle = QUADRANTS.find((q) => q.id === it.eisenhower)?.title || '';
        const kLabel = KANBAN_COLS.find((k) => k.id === it.kanban)?.label || '';
        return {
          id: it.id,
          time,
          title: it.text,
          desc: `Задача из модуля (${qTitle} · ${kLabel})`
        };
      });
  }

  function checkTaskAlerts() {
    const now = Date.now();
    let changed = false;
    state.items.forEach((it) => {
      if (it.isThought || it.kanban === 'done' || !it.dueAt || it.notified) return;
      if ((it.alertMode === 'remind' || it.alertMode === 'both') && now >= it.dueAt) {
        it.notified = true;
        changed = true;
        window.FlowTimerCore?.playSignal?.();
        if ('Notification' in window && Notification.permission === 'granted') {
          try { new Notification('📌 Напоминание по задаче', { body: it.text }); } catch (e) {}
        }
      }
    });
    if (changed) saveState();
    if (bodyEl && state.view === 'stickers') {
      bodyEl.querySelectorAll('[data-cd-id]').forEach((el) => {
        const it = state.items.find((x) => x.id === el.dataset.cdId);
        if (it && it.dueAt) el.textContent = '⏳ ' + fmtCountdown(it.dueAt);
      });
    }
  }

  // --- 3. Трёхшаговый мастер настройки мысли ---
  function closeWizard() {
    if (wizardEl) {
      wizardEl.remove();
      wizardEl = null;
    }
  }

  function openTaskWizard(itemId) {
    const item = state.items.find((x) => x.id === itemId);
    if (!item) return;
    closeWizard();

    const draft = {
      step: 1,
      color: item.color || 'blue',
      alertMode: item.alertMode || 'none',
      dueAt: item.dueAt || (Date.now() + 3600000),
      clockMode: 'h'
    };

    wizardEl = document.createElement('div');
    wizardEl.className = 'ft-wiz-bg';
    wizardEl.onclick = (e) => { if (e.target === wizardEl) closeWizard(); };
    document.body.appendChild(wizardEl);

    const renderStep = () => {
      if (!wizardEl) return;
      const colObj = getColorObj(draft.color);

      if (draft.step === 1) {
        const radHtml = COLORS.map((c, idx) => {
          const angle = (idx * 60 - 90) * (Math.PI / 180);
          const x = 138 + Math.cos(angle) * 106;
          const y = 138 + Math.sin(angle) * 106;
          const act = c.id === draft.color;
          return `<button type="button" class="ft-rad-seg ${act ? 'active' : ''}" data-wcol="${c.id}"
            style="left:${x}px;top:${y}px;background:${c.bg};border-color:${act ? '#fff' : c.brd};color:#f8fafc">
            <span>● ${c.label}</span>
          </button>`;
        }).join('');

        wizardEl.innerHTML = `
          <div class="ft-wiz-card">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:600;color:var(--muted)">Шаг 1/3 · Цвет и оповещение</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <div style="font-size:13px;font-weight:600;color:${colObj.hex}">${esc(item.text)}</div>
            <div class="ft-radial-wrap">
              ${radHtml}
              <div class="ft-rad-center" style="border-color:${colObj.brd}">
                <span style="font-size:9.5px;color:var(--muted)">Оповещение:</span>
                <div class="ft-alert-grid">
                  ${ALERT_MODES.map((m) => `<button type="button" class="ft-al-btn" data-walert="${m.id}" title="${m.label}">${m.icon}</button>`).join('')}
                </div>
              </div>
            </div>
            <div style="font-size:11px;color:var(--muted)">Наведите на цвет сектора и выберите режим сигнала в центре</div>
          </div>
        `;

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        wizardEl.querySelectorAll('[data-wcol]').forEach((btn) => {
          const selectCol = () => {
            if (draft.color !== btn.dataset.wcol) {
              draft.color = btn.dataset.wcol;
              renderStep();
            }
          };
          btn.onmouseenter = selectCol;
          btn.onclick = selectCol;
        });
        wizardEl.querySelectorAll('[data-walert]').forEach((btn) => {
          btn.onclick = () => {
            draft.alertMode = btn.dataset.walert;
            draft.step = draft.alertMode === 'none' ? 3 : 2;
            renderStep();
          };
        });
      } else if (draft.step === 2) {
        const dObj = new Date(draft.dueAt);
        let selH = dObj.getHours();
        let selM = dObj.getMinutes();
        const dateStr = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;

        wizardEl.innerHTML = `
          <div class="ft-wiz-card">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:600;color:var(--muted)">Шаг 2/3 · Дата и время</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <div style="display:flex;gap:5px;justify-content:center">
              <button type="button" class="fw-top-btn" data-qdate="today">Сегодня</button>
              <button type="button" class="fw-top-btn" data-qdate="tomorrow">Завтра</button>
              <button type="button" class="fw-top-btn" data-qdate="plus1h">+1 час</button>
              <input type="date" id="ft-w-date" value="${dateStr}" style="height:27px;border-radius:8px;background:rgba(0,0,0,.4);border:1px solid var(--brd);color:var(--text);padding:0 6px;font-size:11px;color-scheme:dark">
            </div>
            <div style="display:flex;align-items:center;justify-content:center;gap:6px;font-size:24px;font-weight:700">
              <button type="button" id="ft-cp-h" class="fw-top-btn" style="font-size:20px;height:34px">${String(selH).padStart(2, '0')}</button>
              <span>:</span>
              <button type="button" id="ft-cp-m" class="fw-top-btn" style="font-size:20px;height:34px">${String(selM).padStart(2, '0')}</button>
            </div>
            <div id="ft-cp-dial" style="position:relative;width:200px;height:200px;margin:0 auto;border-radius:50%;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);touch-action:none;cursor:pointer"></div>
            <div style="display:flex;gap:8px">
              <button type="button" class="fw-btn-sec" id="ft-w-back" style="flex:1;height:32px">← Назад</button>
              <button type="button" class="fw-btn-rest" id="ft-w-next" style="flex:1;height:32px">Далее к матрице →</button>
            </div>
          </div>
        `;

        const dial = wizardEl.querySelector('#ft-cp-dial');
        const hBtn = wizardEl.querySelector('#ft-cp-h');
        const mBtn = wizardEl.querySelector('#ft-cp-m');
        const dateInp = wizardEl.querySelector('#ft-w-date');

        const drawDial = () => {
          hBtn.textContent = String(selH).padStart(2, '0');
          mBtn.textContent = String(selM).padStart(2, '0');
          hBtn.style.borderColor = draft.clockMode === 'h' ? 'var(--work)' : 'var(--brd)';
          mBtn.style.borderColor = draft.clockMode === 'm' ? 'var(--work)' : 'var(--brd)';
          const isInner = draft.clockMode === 'h' && (selH === 0 || selH > 12);
          const deg = draft.clockMode === 'h' ? (selH % 12) * 30 : selM * 6;
          const len = draft.clockMode === 'h' ? (isInner ? 50 : 78) : 78;
          let html = `<div style="position:absolute;left:50%;bottom:50%;width:2px;height:${len}px;background:var(--work);transform-origin:bottom center;transform:translateX(-50%) rotate(${deg}deg)"></div>`;
          if (draft.clockMode === 'h') {
            for (let i = 1; i <= 12; i++) {
              const a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${100 + Math.cos(a) * 78}px;top:${100 + Math.sin(a) * 78}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selH === i ? 700 : 400};color:${selH === i ? 'var(--work)' : 'var(--text)'}">${i}</div>`;
            }
            for (let i = 0; i < 12; i++) {
              const v = i === 0 ? 0 : i + 12, a = (i * 30 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${100 + Math.cos(a) * 50}px;top:${100 + Math.sin(a) * 50}px;transform:translate(-50%,-50%);font-size:10px;color:${selH === v ? 'var(--work)' : 'var(--muted)'}">${String(v).padStart(2, '0')}</div>`;
            }
          } else {
            for (let i = 0; i < 60; i += 5) {
              const a = (i * 6 - 90) * Math.PI / 180;
              html += `<div style="position:absolute;left:${100 + Math.cos(a) * 78}px;top:${100 + Math.sin(a) * 78}px;transform:translate(-50%,-50%);font-size:11px;font-weight:${selM === i ? 700 : 400};color:${selM === i ? 'var(--work)' : 'var(--text)'}">${String(i).padStart(2, '0')}</div>`;
            }
          }
          dial.innerHTML = html;
        };

        dial.onclick = (e) => {
          const r = dial.getBoundingClientRect();
          const dx = e.clientX - (r.left + r.width / 2);
          const dy = e.clientY - (r.top + r.height / 2);
          let deg = (Math.atan2(dy, dx) * 180 / Math.PI) + 90;
          if (deg < 0) deg += 360;
          if (draft.clockMode === 'h') {
            const idx = Math.round(deg / 30) % 12;
            selH = Math.hypot(dx, dy) < 64 ? (idx === 0 ? 0 : idx + 12) : (idx === 0 ? 12 : idx);
            draft.clockMode = 'm';
          } else {
            selM = Math.round(deg / 6) % 60;
          }
          drawDial();
        };

        hBtn.onclick = () => { draft.clockMode = 'h'; drawDial(); };
        mBtn.onclick = () => { draft.clockMode = 'm'; drawDial(); };
        wizardEl.querySelectorAll('[data-qdate]').forEach((b) => {
          b.onclick = () => {
            const base = new Date();
            if (b.dataset.qdate === 'tomorrow') base.setDate(base.getDate() + 1);
            if (b.dataset.qdate === 'plus1h') {
              base.setHours(base.getHours() + 1);
              selH = base.getHours();
              selM = base.getMinutes();
            }
            dateInp.value = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
            drawDial();
          };
        });
        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        wizardEl.querySelector('#ft-w-back').onclick = () => { draft.step = 1; renderStep(); };
        wizardEl.querySelector('#ft-w-next').onclick = () => {
          const [yy, mm, dd] = (dateInp.value || dateStr).split('-').map(Number);
          const res = new Date(yy, (mm || 1) - 1, dd || 1, selH, selM, 0);
          draft.dueAt = res.getTime();
          draft.step = 3;
          renderStep();
        };
        drawDial();
      } else {
        const PLACE_STATUSES = [
          { id: 'plan',   label: '📋 В планах' },
          { id: 'work',   label: '⚡ В работе' },
          { id: 'review', label: '💬 На согласовании' }
        ];

        wizardEl.innerHTML = `
          <div class="ft-wiz-card" style="max-width:440px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:600;color:var(--muted)">Шаг 3/3 · Куда поместить задачу?</span>
              <button type="button" class="fw-w-icon-btn" id="ft-w-close">✕</button>
            </div>
            <div class="ft-ez-grid">
              ${QUADRANTS.map((q) => `
                <div class="ft-ez-cell" style="border-color:${q.accent}55">
                  <div>
                    <div style="font-size:11.5px;font-weight:700;color:${q.accent}">${q.title}</div>
                    <div style="font-size:10px;color:var(--muted)">${q.sub}</div>
                  </div>
                  <div class="ft-ez-kbtns">
                    ${PLACE_STATUSES.map((st) => `
                      <button type="button" class="ft-ez-kbtn" data-ez="${q.id}" data-kb="${st.id}">${st.label}</button>
                    `).join('')}
                  </div>
                </div>
              `).join('')}
            </div>
            <button type="button" class="fw-btn-sec" id="ft-w-back" style="height:30px">← Назад</button>
          </div>
        `;

        wizardEl.querySelector('#ft-w-close').onclick = closeWizard;
        wizardEl.querySelector('#ft-w-back').onclick = () => {
          draft.step = draft.alertMode === 'none' ? 1 : 2;
          renderStep();
        };
        wizardEl.querySelectorAll('[data-ez]').forEach((btn) => {
          btn.onclick = () => {
            updateItem(item.id, {
              isThought: false,
              color: draft.color,
              alertMode: draft.alertMode,
              dueAt: draft.alertMode === 'none' ? null : draft.dueAt,
              notified: false,
              eisenhower: btn.dataset.ez,
              kanban: btn.dataset.kb
            });
            closeWizard();
          };
        });
      }
    };

    renderStep();
  }

  // --- 4. Отрисовка представлений и Drag-and-Drop ---
  function renderViewContent(tasks) {
    if (!tasks.length) {
      return '<div class="ft-empty">Нажмите на любую мысль сверху, чтобы превратить её в стикер-задачу</div>';
    }

    if (state.view === 'stickers') {
      return `<div class="ft-stickers">${tasks.map((t) => {
        const c = getColorObj(t.color);
        const q = QUADRANTS.find((x) => x.id === t.eisenhower);
        const k = KANBAN_COLS.find((x) => x.id === t.kanban);
        const isDone = t.kanban === 'done';
        const showCd = t.dueAt && (t.alertMode === 'countdown' || t.alertMode === 'both') && !isDone;
        return `
          <div class="ft-stk ${isDone ? 'is-done' : ''}" style="background:${c.bg};border-color:${c.brd}">
            <div class="ft-stk-txt">${esc(t.text)}</div>
            <div class="ft-stk-meta">
              <span class="ft-pill" style="color:${q?.accent || '#fff'}">${q?.title || ''}</span>
              <span class="ft-pill">${k?.label || ''}</span>
              ${t.dueAt ? `<span class="ft-pill" ${showCd ? `data-cd-id="${t.id}"` : ''}>${showCd ? '⏳ ' + fmtCountdown(t.dueAt) : '🔔 ' + fmtDueShort(t.dueAt)}</span>` : ''}
            </div>
            <div class="ft-stk-acts">
              <button type="button" class="ft-mini-act" data-done="${t.id}">${isDone ? '↺ Вернуть' : '✓ Готово'}</button>
              <div style="display:flex;gap:4px">
                <button type="button" class="ft-mini-act" data-edit="${t.id}" title="Настроить">⚙</button>
                <button type="button" class="ft-mini-act" data-del="${t.id}" title="Удалить">✕</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'matrix') {
      return `<div class="ft-matrix">${QUADRANTS.map((q) => {
        const qTasks = tasks.filter((t) => t.eisenhower === q.id);
        return `
          <div class="ft-qbox" data-drop-ez="${q.id}" style="border-color:${q.accent}44">
            <div class="ft-qhdr" style="color:${q.accent}"><span>${q.title}</span><span>${qTasks.length}</span></div>
            <div class="ft-qlist">
              ${qTasks.map((t) => {
                const c = getColorObj(t.color);
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div style="font-weight:500;${t.kanban === 'done' ? 'text-decoration:line-through;opacity:.6' : ''}">${esc(t.text)}</div>
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <span style="font-size:9.5px;color:var(--muted)">${KANBAN_COLS.find((x) => x.id === t.kanban)?.label || ''}</span>
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    if (state.view === 'kanban') {
      return `<div class="ft-kanban">${KANBAN_COLS.map((col, colIdx) => {
        const cTasks = tasks.filter((t) => t.kanban === col.id);
        return `
          <div class="ft-kcol" data-drop-kb="${col.id}">
            <div class="ft-khdr"><span>${col.label}</span><span style="color:var(--muted)">${cTasks.length}</span></div>
            <div class="ft-klist">
              ${cTasks.map((t) => {
                const c = getColorObj(t.color);
                const prevCol = KANBAN_COLS[colIdx - 1];
                const nextCol = KANBAN_COLS[colIdx + 1];
                return `<div class="ft-kcard" draggable="true" data-drag-task="${t.id}" style="background:${c.bg};border-color:${c.brd}">
                  <div>${esc(t.text)}</div>
                  <div style="display:flex;justify-content:space-between;gap:4px">
                    ${prevCol ? `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="${prevCol.id}">←</button>` : '<span></span>'}
                    <button type="button" class="ft-mini-act" data-edit="${t.id}">⚙</button>
                    ${nextCol ? `<button type="button" class="ft-mini-act" data-move="${t.id}" data-to="${nextCol.id}">→</button>` : '<span></span>'}
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      }).join('')}</div>`;
    }

    const active = tasks.filter((t) => t.kanban !== 'done');
    const p1 = active.filter((t) => t.eisenhower === 'do');
    const p2 = active.filter((t) => t.eisenhower === 'schedule');
    const p3 = active.filter((t) => t.eisenhower === 'delegate' || t.eisenhower === 'drop');
    const poolHigh = [...p1, ...p2];
    const big1 = poolHigh.slice(0, 1);
    const med3 = poolHigh.slice(1, 4);
    const sml5 = [...poolHigh.slice(4), ...p3].slice(0, 5);

    const renderFocusSec = (title, accent, list) => `
      <div class="ft-fsec" style="border-color:${accent}44">
        <div class="ft-fhdr" style="color:${accent}"><span>${title}</span><span>${list.length}</span></div>
        ${list.length ? list.map((t) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 7px;border-radius:8px;background:rgba(255,255,255,.04)">
            <span style="font-size:11.5px">${esc(t.text)}</span>
            <button type="button" class="ft-mini-act" data-done="${t.id}">✓</button>
          </div>
        `).join('') : '<div style="font-size:10.5px;color:var(--muted)">Свободный слот</div>'}
      </div>
    `;

    return `<div class="ft-focus">
      ${renderFocusSec('1 · Главная задача дня', '#e06c75', big1)}
      ${renderFocusSec('3 · Важные задачи', '#5b9bd5', med3)}
      ${renderFocusSec('5 · Мелкие дела', '#68b88e', sml5)}
    </div>`;
  }

  function bindDragAndDrop() {
    if (!bodyEl) return;
    bodyEl.querySelectorAll('[data-drag-task]').forEach((card) => {
      card.ondragstart = (e) => {
        e.stopPropagation();
        draggedTaskId = card.dataset.dragTask;
        card.classList.add('is-dragging-card');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', draggedTaskId);
        }
      };
      card.ondragend = () => {
        draggedTaskId = null;
        card.classList.remove('is-dragging-card');
        bodyEl.querySelectorAll('.is-drop-target').forEach((z) => z.classList.remove('is-drop-target'));
      };
    });

    bodyEl.querySelectorAll('[data-drop-ez]').forEach((zone) => {
      zone.ondragover = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add('is-drop-target');
      };
      zone.ondragleave = (e) => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target');
      };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault();
        e.stopPropagation();
        const tid = draggedTaskId;
        draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { eisenhower: zone.dataset.dropEz });
      };
    });

    bodyEl.querySelectorAll('[data-drop-kb]').forEach((zone) => {
      zone.ondragover = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault();
        e.stopPropagation();
        zone.classList.add('is-drop-target');
      };
      zone.ondragleave = (e) => {
        if (!zone.contains(e.relatedTarget)) zone.classList.remove('is-drop-target');
      };
      zone.ondrop = (e) => {
        if (!draggedTaskId) return;
        e.preventDefault();
        e.stopPropagation();
        const tid = draggedTaskId;
        draggedTaskId = null;
        zone.classList.remove('is-drop-target');
        updateItem(tid, { kanban: zone.dataset.dropKb });
      };
    });
  }

  function render() {
    if (!bodyEl) return;
    const prevInp = bodyEl.querySelector('#ft-thought-inp');
    const hadFocus = document.activeElement === prevInp;
    const thoughts = state.items.filter((x) => x.isThought);
    const tasks = state.items.filter((x) => !x.isThought);

    const views = [
      ['stickers', `🗒 Стикеры (${tasks.length})`],
      ['matrix', '⊞ Матрица'],
      ['kanban', '📊 Канбан'],
      ['focus', '🎯 1–3–5']
    ];

    bodyEl.innerHTML = `
      <div class="ft-shell">
        <div class="ft-park">
          <div class="ft-search-row">
            <span style="font-size:13px">💡</span>
            <input type="text" class="ft-search-inp" id="ft-thought-inp" placeholder="Записать мысль и нажать Enter..." autocomplete="off">
            <span style="font-size:10px;color:var(--muted)">${thoughts.length} в парковке</span>
          </div>
          ${thoughts.length ? `<div class="ft-thoughts">${thoughts.map((th) => `
            <div class="ft-thought-chip" data-th-id="${th.id}" title="Нажмите, чтобы превратить в стикер">
              <span>${esc(th.text)}</span>
              <span class="ft-thought-del" data-del="${th.id}">✕</span>
            </div>
          `).join('')}</div>` : ''}
        </div>

        <div class="ft-tabs">
          ${views.map(([vid, vlbl]) => `<button type="button" class="ft-tab ${state.view === vid ? 'active' : ''}" data-view="${vid}">${vlbl}</button>`).join('')}
        </div>

        <div class="ft-board">${renderViewContent(tasks)}</div>
      </div>
    `;

    const inp = bodyEl.querySelector('#ft-thought-inp');
    if (inp) {
      inp.onkeydown = (e) => {
        if (e.key === 'Enter' && inp.value.trim()) {
          e.preventDefault();
          addThought(inp.value);
          bodyEl.querySelector('#ft-thought-inp')?.focus();
        }
      };
      if (hadFocus) inp.focus();
    }

    bodyEl.querySelectorAll('[data-th-id]').forEach((el) => {
      el.onclick = () => openTaskWizard(el.dataset.thId);
    });
    bodyEl.querySelectorAll('[data-del]').forEach((el) => {
      el.onclick = (e) => deleteItem(el.dataset.del, e);
    });
    bodyEl.querySelectorAll('[data-view]').forEach((btn) => {
      btn.onclick = () => { state.view = btn.dataset.view; saveState(); render(); };
    });
    bodyEl.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.onclick = () => openTaskWizard(btn.dataset.edit);
    });
    bodyEl.querySelectorAll('[data-done]').forEach((btn) => {
      btn.onclick = () => {
        const it = state.items.find((x) => x.id === btn.dataset.done);
        if (it) updateItem(it.id, { kanban: it.kanban === 'done' ? 'plan' : 'done' });
      };
    });
    bodyEl.querySelectorAll('[data-move]').forEach((btn) => {
      btn.onclick = () => updateItem(btn.dataset.move, { kanban: btn.dataset.to });
    });

    bindDragAndDrop();
  }

  window.FlowTasks = {
    getTodayScheduleItems,
    getState: () => structuredClone(state)
  };

  window.FlowWorkspace?.registerWidget({
    id: 'tasks',
    title: 'Задачи и Парковка мыслей',
    defaultSpan: 2,
    defaultVisible: true,
    minHeight: 160,
    mount(container) {
      injectStyles();
      bodyEl = container;
      render();
      if (!tickTimer) tickTimer = setInterval(checkTaskAlerts, 1000);
    }
  });
})();
