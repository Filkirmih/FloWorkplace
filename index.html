<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Flow Workplace</title>
  <style>
    :root {
      --bg-base: #070b14;
      --bg-card: rgba(15, 23, 42, 0.62);
      --bg-card-hover: rgba(20, 30, 54, 0.75);
      --bg-surface: rgba(30, 41, 59, 0.55);
      --border-glass: rgba(148, 163, 184, 0.16);
      --border-accent: rgba(56, 189, 248, 0.45);
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
      --accent: #38bdf8;
      --accent-glow: rgba(56, 189, 248, 0.25);
      --danger: #f43f5e;
      --radius-lg: 20px;
      --radius-md: 12px;
      --radius-sm: 8px;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      min-height: 100vh;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
      color: var(--text-main);
      background-color: var(--bg-base);
      background-image:
        radial-gradient(circle at 15% 20%, rgba(56, 189, 248, 0.14), transparent 40%),
        radial-gradient(circle at 85% 75%, rgba(99, 102, 241, 0.14), transparent 45%);
      line-height: 1.45;
      padding: 20px;
    }

    /* Верхняя панель управления */
    .fw-topbar {
      max-width: 1380px;
      margin: 0 auto 22px;
      padding: 12px 18px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: var(--bg-card);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid var(--border-glass);
      border-radius: var(--radius-lg);
    }

    .fw-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 1.05rem;
      letter-spacing: 0.02em;
    }

    .fw-brand-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--accent);
      box-shadow: 0 0 12px var(--accent);
    }

    .fw-topbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Основная сетка виджетов */
    .fw-grid {
      max-width: 1380px;
      margin: 0 auto;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
      gap: 20px;
      align-items: start;
    }

    .fw-card {
      background: var(--bg-card);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid var(--border-glass);
      border-radius: var(--radius-lg);
      padding: 18px;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
      transition: border-color 0.2s, transform 0.2s, box-shadow 0.2s;
    }

    .fw-card:hover {
      border-color: rgba(148, 163, 184, 0.28);
    }

    .fw-card.is-dragging {
      opacity: 0.5;
      transform: scale(0.98);
    }

    .fw-card.is-drag-over {
      border-color: var(--accent);
      box-shadow: 0 0 0 2px var(--accent-glow);
    }

    .fw-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 14px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border-glass);
    }

    .fw-card-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .fw-drag-handle {
      cursor: grab;
      color: var(--text-muted);
      user-select: none;
      font-size: 1rem;
    }

    .fw-grid.is-locked .fw-drag-handle,
    .fw-grid.is-locked .fw-card-hide {
      display: none;
    }

    .fw-card-title {
      font-size: 0.95rem;
      font-weight: 600;
      color: var(--text-muted);
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }

    /* Общие кнопки и элементы форм */
    .fw-btn {
      border: 1px solid transparent;
      border-radius: var(--radius-sm);
      padding: 8px 14px;
      font-size: 0.88rem;
      font-weight: 500;
      cursor: pointer;
      color: var(--text-main);
      background: var(--bg-surface);
      transition: all 0.15s ease;
    }

    .fw-btn:hover {
      background: rgba(51, 65, 85, 0.8);
    }

    .fw-btn-primary {
      background: var(--accent);
      color: #04101d;
      font-weight: 600;
    }

    .fw-btn-primary:hover {
      background: #7dd3fc;
    }

    .fw-btn-secondary {
      border-color: var(--border-glass);
    }

    .fw-btn-ghost {
      background: transparent;
      color: var(--text-muted);
    }

    .fw-btn-ghost:hover,
    .fw-btn-ghost.is-active {
      color: var(--text-main);
      background: rgba(51, 65, 85, 0.55);
    }

    .fw-btn-sm {
      padding: 5px 10px;
      font-size: 0.8rem;
    }

    .fw-btn-lg {
      padding: 10px 24px;
      font-size: 1rem;
    }

    .fw-btn-icon {
      background: transparent;
      border: none;
      color: var(--text-muted);
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
    }

    .fw-btn-icon:hover {
      color: var(--danger);
      background: rgba(244, 63, 94, 0.15);
    }

    .fw-input,
    .fw-sk-select {
      background: rgba(15, 23, 42, 0.75);
      border: 1px solid var(--border-glass);
      color: var(--text-main);
      border-radius: var(--radius-sm);
      padding: 7px 10px;
      font-size: 0.85rem;
      outline: none;
    }

    .fw-input:focus,
    .fw-sk-select:focus {
      border-color: var(--accent);
    }

    .fw-slider {
      accent-color: var(--accent);
      cursor: pointer;
    }

    /* Виджет Таймера */
    .fw-timer-widget {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .fw-timer-top,
    .fw-mode-switch,
    .fw-presets,
    .fw-timer-adjust,
    .fw-timer-controls {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .fw-timer-top {
      justify-content: space-between;
    }

    .fw-pill-btn,
    .fw-chip-btn {
      background: var(--bg-surface);
      border: 1px solid var(--border-glass);
      color: var(--text-muted);
      border-radius: 999px;
      padding: 5px 12px;
      font-size: 0.8rem;
      cursor: pointer;
    }

    .fw-pill-btn.active,
    .fw-chip-btn:hover {
      color: var(--text-main);
      border-color: var(--accent);
      background: rgba(56, 189, 248, 0.15);
    }

    .fw-timer-display-wrap {
      text-align: center;
      padding: 10px 0;
    }

    .fw-timer-digits {
      font-size: 4rem;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.03em;
      margin-bottom: 10px;
      text-shadow: 0 0 24px rgba(56, 189, 248, 0.25);
    }

    .fw-stopkran-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      border-radius: var(--radius-md);
      background: var(--bg-surface);
      border: 1px solid var(--border-glass);
      font-size: 0.82rem;
      flex-wrap: wrap;
    }

    .fw-sk-label {
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      font-weight: 500;
    }

    .fw-sk-status {
      color: var(--text-muted);
    }

    /* Виджет Радио и Плеера */
    .fw-radio-widget,
    .fw-player-widget {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .fw-radio-header,
    .fw-player-header,
    .fw-radio-toolbar,
    .fw-player-controls-bar,
    .fw-player-progress-wrap {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .fw-radio-title,
    .fw-player-title {
      font-weight: 600;
      font-size: 0.98rem;
    }

    .fw-radio-status,
    .fw-player-status,
    .fw-player-time {
      font-size: 0.8rem;
      color: var(--text-muted);
    }

    .fw-radio-search {
      flex: 1;
      min-width: 120px;
    }

    .fw-radio-vol-wrap,
    .fw-player-vol-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .fw-radio-vol-wrap .fw-slider,
    .fw-player-vol-wrap .fw-slider {
      width: 75px;
    }

    .fw-player-seek {
      flex: 1;
    }

    .fw-radio-add-form {
      flex-direction: column;
      gap: 8px;
      padding: 10px;
      border-radius: var(--radius-md);
      background: var(--bg-surface);
    }

    .fw-radio-list,
    .fw-player-list {
      max-height: 220px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-right: 4px;
    }

    .fw-radio-item,
    .fw-player-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px;
      border-radius: var(--radius-sm);
      background: rgba(15, 23, 42, 0.45);
      border: 1px solid transparent;
      cursor: pointer;
      transition: background 0.15s;
    }

    .fw-radio-item:hover,
    .fw-player-item:hover {
      background: var(--bg-card-hover);
    }

    .fw-radio-item.is-active,
    .fw-player-item.is-active {
      border-color: var(--border-accent);
      background: rgba(56, 189, 248, 0.12);
    }

    .fw-radio-item-main,
    .fw-player-item-left,
    .fw-player-item-right {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .fw-radio-name,
    .fw-player-name {
      font-size: 0.88rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .fw-radio-genre,
    .fw-player-dur,
    .fw-player-idx {
      font-size: 0.76rem;
      color: var(--text-muted);
    }

    .fw-player-drop-hint,
    .fw-radio-empty {
      text-align: center;
      padding: 24px 12px;
      border: 1px dashed var(--border-glass);
      border-radius: var(--radius-md);
      color: var(--text-muted);
      font-size: 0.85rem;
    }

    .fw-player-widget.is-dragover .fw-player-drop-hint {
      border-color: var(--accent);
      color: var(--accent);
    }

    /* Модальное окно настроек */
    .fw-modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(2, 6, 23, 0.72);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 9000;
      padding: 16px;
    }

    .fw-modal-backdrop.is-open {
      display: flex;
    }

    .fw-modal {
      width: 100%;
      max-width: 420px;
      background: #0f172a;
      border: 1px solid var(--border-glass);
      border-radius: var(--radius-lg);
      padding: 20px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    .fw-modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .fw-settings-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .fw-settings-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-radius: var(--radius-sm);
      background: var(--bg-surface);
      cursor: pointer;
    }

    .fw-modal-footer {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      padding-top: 10px;
      border-top: 1px solid var(--border-glass);
    }

    @media (max-width: 480px) {
      body {
        padding: 12px;
      }
      .fw-grid {
        grid-template-columns: 1fr;
      }
      .fw-timer-digits {
        font-size: 3rem;
      }
    }
  </style>
</head>
<body>
  <header class="fw-topbar">
    <div class="fw-brand">
      <span class="fw-brand-dot"></span>
      <span>Flow Workplace</span>
    </div>
    <div class="fw-topbar-actions">
      <button type="button" id="fw-lock-btn" class="fw-btn btn-secondary fw-btn-sm">🔓 Сетка открыта</button>
      <button type="button" id="fw-settings-btn" class="fw-btn fw-btn-secondary fw-btn-sm">⚙️ Модули и бэкап</button>
    </div>
  </header>

  <main id="fw-grid" class="fw-grid"></main>

  <!-- Модальное окно настроек сетки и JSON-бэкапа -->
  <div id="fw-settings-modal" class="fw-modal-backdrop">
    <div class="fw-modal">
      <div class="fw-modal-header">
        <h3>Настройка модулей</h3>
        <button type="button" id="fw-close-modal" class="fw-btn-icon">✕</button>
      </div>
      <div id="fw-settings-widgets" class="fw-settings-list"></div>
      <div class="fw-modal-footer">
        <button type="button" id="fw-export-btn" class="fw-btn fw-btn-secondary fw-btn-sm">Экспорт JSON</button>
        <button type="button" id="fw-import-btn" class="fw-btn fw-btn-secondary fw-btn-sm">Импорт JSON</button>
        <input type="file" id="fw-import-input" accept=".json,application/json" style="display: none;" />
        <button type="button" id="fw-reset-workspace-btn" class="fw-btn fw-btn-ghost fw-btn-sm">Сброс сетки</button>
      </div>
    </div>
  </div>

  <!-- Ядро и модули Этапа 1 -->
  <script src="./workspace.js"></script>
  <script src="./timer.js"></script>
  <script src="./radio.js"></script>
  <script src="./player.js"></script>
</body>
</html>
