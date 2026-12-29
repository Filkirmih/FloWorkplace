/**
 * Интерфейс виджета «Осознанный голосовой чат» (voice-ui.js)
 * Нативный 3-зонный виджет FlowWorkspace: поддержка режимов mini / normal / full,
 * живой визуализатор ситуативной стерео-панорамы (VAD/OSD), профиль качества и отладка.
 */
(() => {
  'use strict';

  let bodyEl = null;
  let footEl = null;
  let micMuted = false;
  let debugOpen = false;
  let serverCfgOpen = false;
  let latestTelemetry = {
    profile: 'standard',
    activeTier: 'eco',
    bitrate: 128000,
    overlapActive: false,
    activeSpeakersCount: 0,
    peers: []
  };

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function injectStyles() {
    if (document.getElementById('fw-voice-styles')) return;
    const st = document.createElement('style');
    st.id = 'fw-voice-styles';
    st.textContent = `
      .fv-wrap { display: flex; flex-direction: column; height: 100%; min-height: 0; gap: 7px; }
      .fv-mini { display: none; align-items: center; justify-content: space-between; gap: 8px; width: 100%; }
      .fw-widget[data-widget-id="voice-chat"][data-size="mini"] .fv-full-ui { display: none !important; }
      .fw-widget[data-widget-id="voice-chat"][data-size="mini"] .fv-mini { display: flex !important; }
      .fw-widget[data-widget-id="voice-chat"][data-size="mini"] .fw-w-foot { display: none !important; }

      .fv-status-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 10px; background: rgba(10, 14, 22, .48);
        border: 1px solid var(--brd); font-size: 11px; flex-shrink: 0;
      }
      .fv-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex-shrink: 0; }
      .fv-dot.on { background: var(--rest); box-shadow: 0 0 8px var(--rest); }
      .fv-dot.err { background: var(--w3); }

      .fv-err {
        padding: 6px 8px; border-radius: 9px; background: rgba(224, 90, 90, .18);
        border: 1px solid rgba(224, 90, 90, .5); color: #ffd6d6; font-size: 11px; text-align: left; flex-shrink: 0;
      }
      .fv-knock-card {
        padding: 8px 10px; border-radius: 12px; background: rgba(229, 192, 91, .16);
        border: 1px solid rgba(229, 192, 91, .55); display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
      }
      .fv-form { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .fv-row { display: flex; gap: 6px; align-items: center; }
      .fv-inp {
        flex: 1; min-width: 0; height: 30px; padding: 0 9px; border-radius: 8px;
        background: rgba(0, 0, 0, .38); border: 1px solid var(--brd);
        color: var(--text); font-size: 12px; outline: none;
      }
      .fv-inp:focus { border-color: var(--work); }

      .fv-prof-grp { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; flex-shrink: 0; }
      .fv-pbtn {
        height: 26px; padding: 0 4px; font-size: 10.5px; font-weight: 500;
        background: rgba(255, 255, 255, .04); border: 1px solid var(--brd); color: var(--muted);
      }
      .fv-pbtn.active {
        background: linear-gradient(180deg, rgba(91, 155, 213, .34), rgba(91, 155, 213, .18));
        border-color: rgba(91, 155, 213, .62); color: #eef5fc; font-weight: 600;
      }

      /* Визуализатор стерео-панорамы «Осознанного чата» */
      .fv-stage {
        padding: 7px 9px; border-radius: 12px; background: rgba(10, 14, 22, .52);
        border: 1px solid rgba(91, 155, 213, .28); display: flex; flex-direction: column; gap: 5px; flex-shrink: 0;
      }
      .fv-stage.is-split {
        border-color: rgba(104, 184, 142, .62);
        box-shadow: 0 0 16px rgba(104, 184, 142, .16);
      }
      .fv-stage-hdr {
        display: flex; justify-content: space-between; align-items: center;
        font-size: 10px; color: var(--muted);
      }
      .fv-pan-track {
        position: relative; height: 22px; border-radius: 8px;
        background: linear-gradient(90deg, rgba(91,155,213,.16) 0%, rgba(255,255,255,.04) 50%, rgba(167,139,250,.16) 100%);
        border: 1px solid rgba(255, 255, 255, .08); overflow: hidden;
      }
      .fv-pan-center {
        position: absolute; left: 50%; top: 2px; bottom: 2px; width: 1px;
        background: rgba(255, 255, 255, .2);
      }
      .fv-pan-node {
        position: absolute; top: 50%; transform: translate(-50%, -50%);
        padding: 1px 6px; border-radius: 6px; font-size: 9.5px; font-weight: 600;
        background: rgba(30, 41, 59, .92); border: 1px solid rgba(255, 255, 255, .22);
        color: var(--text); white-space: nowrap; transition: left .08s linear, border-color .15s;
      }
      .fv-pan-node.spk {
        background: rgba(104, 184, 142, .28); border-color: var(--rest); color: #eaf8f0;
      }

      .fv-peers {
        flex: 1 1 56px; min-height: 48px; overflow-y: auto; display: flex;
        flex-direction: column; gap: 4px; padding-right: 2px;
      }
      .fv-peer {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 9px; background: rgba(255, 255, 255, .035);
        border: 1px solid rgba(255, 255, 255, .05); font-size: 11.5px;
      }
      .fv-peer.spk { border-color: rgba(104, 184, 142, .55); background: rgba(104, 184, 142, .12); }
      .fv-dbg {
        padding: 6px 8px; border-radius: 9px; background: rgba(0, 0, 0, .45);
        border: 1px solid rgba(255, 255, 255, .08); font-size: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #9ac6ee; text-align: left; line-height: 1.4; flex-shrink: 0;
      }
      .fw-widget[data-widget-id="voice-chat"][data-size="normal"] .fv-dbg { display: none; }
    `;
    document.head.appendChild(st);
  }

  function toggleMute() {
    micMuted = !micMuted;
    window.FlowVoiceDSP?.setMicMuted?.(micMuted);
    window.FlowVoiceNet?.broadcastMuteState?.(micMuted);
    render();
  }

  function updateLivePanUI() {
    if (!bodyEl) return;
    const t = latestTelemetry;
    const stage = bodyEl.querySelector('[data-role="pan-stage"]');
    const badge = bodyEl.querySelector('[data-role="pan-badge"]');
    const track = bodyEl.querySelector('[data-role="pan-track"]');
    const dbgEl = bodyEl.querySelector('[data-role="dbg-box"]');

    if (stage) stage.classList.toggle('is-split', Boolean(t.overlapActive));
    if (badge) {
      badge.textContent = t.overlapActive
        ? '🎧 Стерео-разведение (2 голоса)'
        : t.activeSpeakersCount >= 3
          ? 'Центр (≥3 голосов)'
          : 'Центр (Моно-фокус)';
      badge.style.color = t.overlapActive ? '#8ce0b3' : 'var(--muted)';
    }

    if (track) {
      const nodesHtml = t.peers.map((p) => {
        const leftPct = Math.round(50 + p.pan * 38);
        return `<div class="fv-pan-node ${p.speaking ? 'spk' : ''}" style="left:${leftPct}%">${esc(p.name)}</div>`;
      }).join('');
      track.innerHTML = `<div class="fv-pan-center"></div>${nodesHtml}`;
    }

    t.peers.forEach((p) => {
      const row = bodyEl.querySelector(`[data-peer-row="${CSS.escape(p.peerId)}"]`);
      if (row) row.classList.toggle('spk', Boolean(p.speaking));
      const panLbl = bodyEl.querySelector(`[data-peer-pan="${CSS.escape(p.peerId)}"]`);
      if (panLbl) {
        panLbl.textContent = p.pan < -0.15 ? `L ${Math.round(Math.abs(p.pan) * 100)}%`
          : p.pan > 0.15 ? `R ${Math.round(p.pan * 100)}%` : 'C';
      }
    });

    if (dbgEl && debugOpen) {
      const lines = [
        `DSP: ${t.profile} (активен: ${t.activeTier}) · Opus ${Math.round(t.bitrate / 1000)}kbps`,
        `OSD: говорящих=${t.activeSpeakersCount} · стерео=${t.overlapActive ? 'ON (±68%)' : 'CENTER'}`,
        ...t.peers.map((p) => `• ${p.name}: rms=${p.rms.toFixed(3)} vad=${p.speaking ? 1 : 0} pan=${p.pan}`)
      ];
      dbgEl.textContent = lines.join('\n');
    }
  }

  function render() {
    if (!bodyEl) return;
    const net = window.FlowVoiceNet?.getState?.() || {
      status: 'offline', errorText: '', mySlot: -1,
      prefs: { userName: '', roomCode: 'team-flow', profile: 'standard', autoAcceptCalls: true, customHost: '', customPort: 443 },
      incomingKnock: null, peers: []
    };
    const isOnline = net.status === 'online';
    const isConn = net.status === 'connecting';

    // 1. Мини-режим («Пульт»)
    const miniHtml = `
      <div class="fv-mini">
        <div style="display:flex;align-items:center;gap:6px;min-width:0">
          <span class="fv-dot ${isOnline ? 'on' : net.status === 'error' ? 'err' : ''}"></span>
          <span style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
            ${isOnline ? `${esc(net.prefs.roomCode)} (${net.peers.length + 1}/5)` : 'Голос · Не в сети'}
          </span>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0">
          ${isOnline ? `
            <button type="button" class="fw-btn-sec" style="height:26px;padding:0 8px;font-size:11px" data-act="mute">${micMuted ? '🔇' : '🎙'}</button>
            <button type="button" class="fw-btn-pomo" style="height:26px;padding:0 8px;font-size:11px" data-act="leave">Выйти</button>
          ` : `
            <button type="button" class="fw-btn-rest" style="height:26px;padding:0 10px;font-size:11px" data-act="quick-join">Войти</button>
          `}
        </div>
      </div>
    `;

    // 2. Входящий вызов «Тук-тук»
    const knockHtml = net.incomingKnock ? `
      <div class="fv-knock-card">
        <div style="font-size:12px;font-weight:600;color:#fdf6df">🔔 Тук-тук! Входит ${esc(net.incomingKnock.name)}</div>
        <div class="fv-row">
          <button type="button" class="fw-btn-rest" style="flex:1;height:28px;font-size:11.5px" data-act="accept-call">Принять</button>
          <button type="button" class="fw-btn-sec" style="height:28px;padding:0 10px;font-size:11.5px" data-act="reject-call">Отклонить</button>
        </div>
      </div>
    ` : '';

    // 3. Основной интерфейс (Офлайн / Онлайн)
    const profilesHtml = `
      <div class="fv-prof-grp" title="Профиль аудио-движка и кодека Opus">
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'eco' ? 'active' : ''}" data-prof="eco">Эконом</button>
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'standard' ? 'active' : ''}" data-prof="standard">Стандарт</button>
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'max' ? 'active' : ''}" data-prof="max">HD 256k</button>
      </div>
    `;

    const serverBoxHtml = serverCfgOpen ? `
      <div class="fv-form" style="padding:6px 8px;border-radius:10px;background:rgba(10,14,22,.5);border:1px solid var(--brd)">
        <div style="font-size:10.5px;color:var(--muted);text-align:left">Свой PeerServer (пусто = облако PeerJS):</div>
        <div class="fv-row">
          <input type="text" class="fv-inp" id="fv-host" placeholder="peer.company.ru" value="${esc(net.prefs.customHost)}">
          <input type="number" class="fv-inp" id="fv-port" style="max-width:68px" placeholder="443" value="${net.prefs.customPort || 443}">
        </div>
      </div>
    ` : '';

    let mainBodyHtml = '';
    if (!isOnline) {
      mainBodyHtml = `
        <div class="fv-form">
          <div class="fv-row">
            <input type="text" class="fv-inp" id="fv-name" placeholder="Ваше имя (без регистрации)" value="${esc(net.prefs.userName)}">
          </div>
          <div class="fv-row">
            <input type="text" class="fv-inp" id="fv-room" placeholder="Код комнаты (до 5 чел.)" value="${esc(net.prefs.roomCode)}">
            <button type="button" class="fw-w-icon-btn" style="height:30px;width:30px" data-act="toggle-srv" title="Настроить свой сигнальный сервер">⚙</button>
          </div>
          ${serverBoxHtml}
          ${profilesHtml}
        </div>
        <div style="font-size:11px;color:var(--muted);line-height:1.35;text-align:left">
          P2P Mesh без медиасервера · При наложении 2 голосов включается плавное стерео-разведение.
        </div>
      `;
    } else {
      const peersListHtml = net.peers.length
        ? net.peers.map((p) => `
          <div class="fv-peer" data-peer-row="${esc(p.peerId)}">
            <span style="font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              ${p.muted ? '🔇' : '🗣'} ${esc(p.name)}
            </span>
            <span style="font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums" data-peer-pan="${esc(p.peerId)}">C</span>
          </div>
        `).join('')
        : '<div style="font-size:11px;color:var(--muted);text-align:center;padding:8px 0">Вы первый в комнате. Передайте код коллегам.</div>';

      mainBodyHtml = `
        ${profilesHtml}
        <div class="fv-stage" data-role="pan-stage">
          <div class="fv-stage-hdr">
            <span>Стерео-сцена (L / R)</span>
            <span data-role="pan-badge">Центр</span>
          </div>
          <div class="fv-pan-track" data-role="pan-track">
            <div class="fv-pan-center"></div>
          </div>
        </div>
        <div class="fv-peers">${peersListHtml}</div>
        <pre class="fv-dbg" data-role="dbg-box" style="display:${debugOpen ? 'block' : 'none'}"></pre>
      `;
    }

    bodyEl.innerHTML = `
      <div class="fv-wrap">
        ${miniHtml}
        <div class="fv-full-ui" style="display:flex;flex-direction:column;gap:7px;flex:1;min-height:0">
          <div class="fv-status-bar">
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <span class="fv-dot ${isOnline ? 'on' : net.status === 'error' ? 'err' : ''}"></span>
              <span style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${isConn ? 'Подключение...' : isOnline ? `Комната: ${esc(net.prefs.roomCode)} (${net.peers.length + 1}/5)` : 'Готов к эфиру'}
              </span>
            </div>
            <div style="display:flex;gap:4px">
              ${isOnline ? `<button type="button" class="fw-w-icon-btn" data-act="knock" title="Подать сигнал Тук-Тук">🔔</button>` : ''}
              <button type="button" class="fw-w-icon-btn" data-act="toggle-dbg" title="Отладка VAD / WebRTC">📊</button>
            </div>
          </div>
          ${net.errorText ? `<div class="fv-err">${esc(net.errorText)}</div>` : ''}
          ${knockHtml}
          ${mainBodyHtml}
        </div>
      </div>
    `;

    // 4. Нижний футер карточки (Зона 3)
    if (footEl) {
      if (!isOnline) {
        footEl.innerHTML = `
          <button type="button" class="fw-btn-rest" style="flex:1;height:var(--btn-h);font-size:12px" data-act="join" ${isConn ? 'disabled' : ''}>
            ${isConn ? '⏳ Вход в комнату...' : '🎙 Войти в голосовой чат'}
          </button>
        `;
      } else {
        footEl.innerHTML = `
          <button type="button" class="${micMuted ? 'fw-btn-warn' : 'fw-btn-prim'}" style="flex:1;height:var(--btn-h);font-size:11.5px" data-act="mute">
            ${micMuted ? '🔇 Вкл. микрофон' : '🎙 Микрофон вкл.'}
          </button>
          <button type="button" class="fw-btn-pomo" style="height:var(--btn-h);padding:0 12px;font-size:11.5px" data-act="leave">
            Выйти
          </button>
        `;
      }
    }

    // Привязка обработчиков
    const bindJoin = () => {
      const nEl = bodyEl.querySelector('#fv-name');
      const rEl = bodyEl.querySelector('#fv-room');
      const hEl = bodyEl.querySelector('#fv-host');
      const pEl = bodyEl.querySelector('#fv-port');
      if (hEl) {
        window.FlowVoiceNet?.updatePrefs?.({
          customHost: hEl.value.trim(),
          customPort: Number(pEl?.value) || 443
        });
      }
      window.FlowVoiceNet?.joinRoom?.(nEl?.value || net.prefs.userName, rEl?.value || net.prefs.roomCode);
    };

    bodyEl.querySelectorAll('[data-act="quick-join"]').forEach((b) => { b.onclick = bindJoin; });
    footEl?.querySelectorAll('[data-act="join"]').forEach((b) => { b.onclick = bindJoin; });
    bodyEl.querySelectorAll('[data-act="mute"], [data-act="leave"]').forEach((b) => {
      b.onclick = () => (b.dataset.act === 'mute' ? toggleMute() : window.FlowVoiceNet?.leaveRoom?.());
    });
    footEl?.querySelectorAll('[data-act="mute"], [data-act="leave"]').forEach((b) => {
      b.onclick = () => (b.dataset.act === 'mute' ? toggleMute() : window.FlowVoiceNet?.leaveRoom?.());
    });

    bodyEl.querySelector('[data-act="accept-call"]')?.addEventListener('click', () => window.FlowVoiceNet?.acceptIncomingCall?.());
    bodyEl.querySelector('[data-act="reject-call"]')?.addEventListener('click', () => window.FlowVoiceNet?.rejectIncomingCall?.());
    bodyEl.querySelector('[data-act="knock"]')?.addEventListener('click', () => window.FlowVoiceNet?.sendKnockToRoom?.());
    bodyEl.querySelector('[data-act="toggle-dbg"]')?.addEventListener('click', () => {
      debugOpen = !debugOpen;
      if (debugOpen) window.FlowWorkspace?.expandWidget?.('voice-chat');
      render();
    });
    bodyEl.querySelector('[data-act="toggle-srv"]')?.addEventListener('click', () => {
      serverCfgOpen = !serverCfgOpen;
      render();
    });

    bodyEl.querySelectorAll('[data-prof]').forEach((b) => {
      b.onclick = () => window.FlowVoiceNet?.setQualityProfile?.(b.dataset.prof);
    });

    updateLivePanUI();
  }

  window.FlowVoiceDSP?.onTelemetry?.((t) => {
    latestTelemetry = t;
    updateLivePanUI();
  });

  window.FlowVoiceNet?.onStateChange?.(() => render());

  window.FlowWorkspace?.registerWidget({
    id: 'voice-chat',
    title: 'Осознанный чат (P2P Голос)',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 140,
    mount(container, card, foot) {
      injectStyles();
      bodyEl = container;
      footEl = foot || null;
      render();
    },
    onToggle(isVisible) {
      if (!isVisible) window.FlowVoiceNet?.leaveRoom?.();
    }
  });
})();
