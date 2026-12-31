/**
 * Интерфейс виджета «Осознанный голосовой чат» (voice-ui.js) — Часть 1/2
 * Список пользователей онлайн без комнат, мгновенное подключение по клику на человека,
 * 4 профиля качества (Эконом 64k / Стандарт 98k / Максимум 128k / Ультра 192k),
 * переключатель AQC на лету, живая стерео-сцена и диагностика канала (RTT, P2P/TURN, буфер, авто-битрейт).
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
    activeTier: 'webrtc-native-3a',
    aqcEnabled: false,
    bitrate: 98000,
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
      .fv-dot.call { background: var(--work); box-shadow: 0 0 8px var(--work); }
      .fv-dot.err { background: var(--w3); }

      .fv-err {
        padding: 6px 8px; border-radius: 9px; background: rgba(224, 90, 90, .18);
        border: 1px solid rgba(224, 90, 90, .5); color: #ffd6d6; font-size: 11px; text-align: left; flex-shrink: 0;
      }
      .fv-form { display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .fv-row { display: flex; gap: 6px; align-items: center; }
      .fv-inp {
        flex: 1; min-width: 0; height: 30px; padding: 0 9px; border-radius: 8px;
        background: rgba(0, 0, 0, .38); border: 1px solid var(--brd);
        color: var(--text); font-size: 12px; outline: none;
      }
      .fv-inp:focus { border-color: var(--work); }

      .fv-prof-grp { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; flex-shrink: 0; }
      .fv-pbtn {
        height: 25px; padding: 0 3px; font-size: 10px; font-weight: 500;
        background: rgba(255, 255, 255, .04); border: 1px solid var(--brd); color: var(--muted);
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .fv-pbtn.active {
        background: linear-gradient(180deg, rgba(91, 155, 213, .34), rgba(91, 155, 213, .18));
        border-color: rgba(91, 155, 213, .62); color: #eef5fc; font-weight: 600;
      }

      .fv-aqc-toggle {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 8px; background: rgba(255, 255, 255, .03);
        border: 1px solid rgba(255, 255, 255, .07); font-size: 10.5px; color: var(--muted);
        cursor: pointer; user-select: none; flex-shrink: 0; transition: all .15s;
      }
      .fv-aqc-toggle.active {
        background: rgba(104, 184, 142, .15);
        border-color: rgba(104, 184, 142, .48);
        color: #d7f5e5;
      }

      .fv-stage {
        padding: 6px 8px; border-radius: 11px; background: rgba(10, 14, 22, .52);
        border: 1px solid rgba(91, 155, 213, .32); display: flex; flex-direction: column; gap: 4px; flex-shrink: 0;
      }
      .fv-stage.is-split {
        border-color: rgba(104, 184, 142, .65);
        box-shadow: 0 0 14px rgba(104, 184, 142, .16);
      }
      .fv-stage-hdr {
        display: flex; justify-content: space-between; align-items: center;
        font-size: 10px; color: var(--muted);
      }
      .fv-pan-track {
        position: relative; height: 20px; border-radius: 7px;
        background: linear-gradient(90deg, rgba(91,155,213,.16) 0%, rgba(255,255,255,.04) 50%, rgba(167,139,250,.16) 100%);
        border: 1px solid rgba(255, 255, 255, .08); overflow: hidden;
      }
      .fv-pan-center {
        position: absolute; left: 50%; top: 2px; bottom: 2px; width: 1px;
        background: rgba(255, 255, 255, .2);
      }
      .fv-pan-node {
        position: absolute; top: 50%; transform: translate(-50%, -50%);
        padding: 1px 6px; border-radius: 5px; font-size: 9.5px; font-weight: 600;
        background: rgba(30, 41, 59, .92); border: 1px solid rgba(255, 255, 255, .22);
        color: var(--text); white-space: nowrap; transition: left .08s linear, border-color .15s;
      }
      .fv-pan-node.spk {
        background: rgba(104, 184, 142, .28); border-color: var(--rest); color: #eaf8f0;
      }

      .fv-users {
        flex: 1 1 64px; min-height: 54px; overflow-y: auto; display: flex;
        flex-direction: column; gap: 4px; padding-right: 2px;
      }
      .fv-user {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 6px 9px; border-radius: 10px; background: rgba(255, 255, 255, .04);
        border: 1px solid rgba(255, 255, 255, .06); font-size: 12px;
        cursor: pointer; text-align: left; transition: background .15s, border-color .15s;
      }
      .fv-user:hover {
        background: rgba(91, 155, 213, .14);
        border-color: rgba(91, 155, 213, .45);
      }
      .fv-user.in-my-call {
        background: rgba(104, 184, 142, .14);
        border-color: rgba(104, 184, 142, .45);
        cursor: default;
      }
      .fv-user.spk {
        border-color: var(--rest);
        box-shadow: 0 0 10px rgba(104, 184, 142, .22);
      }
      .fv-u-main { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; }
      .fv-u-name { font-weight: 600; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fv-u-pill {
        font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 6px; flex-shrink: 0;
        background: rgba(91, 155, 213, .18); color: #9ac6ee;
      }
      .fv-user.in-my-call .fv-u-pill {
        background: rgba(104, 184, 142, .22); color: #8ce0b3;
      }
      .fv-user.busy .fv-u-pill {
        background: rgba(229, 192, 91, .18); color: #f3d27a;
      }

      .fv-dbg {
        padding: 6px 8px; border-radius: 9px; background: rgba(0, 0, 0, .45);
        border: 1px solid rgba(255, 255, 255, .08); font-size: 10px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        color: #9ac6ee; text-align: left; line-height: 1.4; flex-shrink: 0;
        white-space: pre-wrap;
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
        ? '🎧 Стерео (2 голоса)'
        : t.activeSpeakersCount >= 3
          ? 'Центр (≥3 голосов)'
          : 'Центр';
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
      const row = bodyEl.querySelector(`[data-user-id="${CSS.escape(p.peerId)}"]`);
      if (row) row.classList.toggle('spk', Boolean(p.speaking));
      const panLbl = bodyEl.querySelector(`[data-user-pan="${CSS.escape(p.peerId)}"]`);
      if (panLbl) {
        const panStr = p.pan < -0.15 ? ` · L ${Math.round(Math.abs(p.pan) * 100)}%`
          : p.pan > 0.15 ? ` · R ${Math.round(p.pan * 100)}%` : '';
        panLbl.textContent = (p.speaking ? '🗣 Говорит' : 'В беседе') + panStr;
      }
    });

    if (dbgEl && debugOpen) {
      const netSt = window.FlowVoiceNet?.getState?.();
      const aqc = window.FlowVoiceAQC?.getTelemetry?.();
      const iceSummary = (netSt?.activePeers || []).map((p) => {
        const rttPart = typeof p.rttMs === 'number' ? ` · ${p.rttMs}мс` : '';
        const bufPart = typeof p.jitterBufMs === 'number' ? ` · buf ${p.jitterBufMs}мс` : '';
        const brPart = typeof p.effectiveBitrate === 'number' ? ` · ${Math.round(p.effectiveBitrate / 1000)}k` : '';
        return `${p.name}[${p.iceState} · ${p.routeType}${rttPart}${bufPart}${brPart}]`;
      }).join(', ') || 'нет';
      const aqcLine = aqc?.active
        ? `AQC: ${aqc.scenarioLabel} (${aqc.situation}) · НЧ ${aqc.lowDb >= 0 ? '+' : ''}${aqc.lowDb}дБ · SNR ${aqc.snrDb}дБ`
        : 'AQC: ВЫКЛ (прямой нативный звук браузера)';
      const outMode = t.peers.length === 1 ? 'Прямой <audio> (0мс WebAudio)' : t.peers.length >= 2 ? 'StereoPannerNode' : 'Ожидание';
      const lines = [
        `Брокер: ${netSt?.brokerConnected ? 'WSS OK' : 'Поиск...'} (SDP ${netSt?.sigStats?.sdpTx || 0}/${netSt?.sigStats?.sdpRx || 0}, ICE ${netSt?.sigStats?.iceTx || 0}/${netSt?.sigStats?.iceRx || 0})`,
        `Канал: ${iceSummary}`,
        aqcLine,
        `DSP: ${t.profile} (${t.activeTier}) · Вывод: ${outMode} · Потолок Opus ${Math.round(t.bitrate / 1000)}kbps`,
        `OSD: говорящих=${t.activeSpeakersCount} · стерео=${t.overlapActive ? 'ON (±68%)' : 'CENTER'}`,
        ...t.peers.map((p) => `• ${p.name}: rms=${p.rms.toFixed(3)} vad=${p.speaking ? 1 : 0} pan=${p.pan}`)
      ];
      dbgEl.textContent = lines.join('\n');
    }
  }
  function render() {
    if (!bodyEl) return;
    const net = window.FlowVoiceNet?.getState?.() || {
      status: 'offline', errorText: '', activeCallId: '', inCall: false,
      prefs: { userName: '', profile: 'standard', customWsUrl: '' },
      directory: [], activePeers: []
    };
    const isOnline = net.status === 'online' || net.status === 'connecting';
    const isConn = net.status === 'connecting';
    const inCall = Boolean(net.inCall);
    const aqcOn = Boolean(window.FlowVoiceDSP?.isAqcEnabled?.());

    const miniHtml = `
      <div class="fv-mini">
        <div style="display:flex;align-items:center;gap:6px;min-width:0">
          <span class="fv-dot ${inCall ? 'call' : isOnline ? 'on' : net.status === 'error' ? 'err' : ''}"></span>
          <span style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
            ${inCall ? `Разговор (${net.activePeers.length + 1}/32)` : isOnline ? `В сети: ${net.directory.length} коллег` : 'Голос · Не в сети'}
          </span>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0">
          ${inCall ? `
            <button type="button" class="fw-btn-sec" style="height:26px;padding:0 8px;font-size:11px" data-act="mute">${micMuted ? '🔇' : '🎙'}</button>
            <button type="button" class="fw-btn-pomo" style="height:26px;padding:0 8px;font-size:11px" data-act="hangup">Завершить</button>
          ` : isOnline ? `
            <button type="button" class="fw-btn-sec" style="height:26px;padding:0 8px;font-size:11px" data-act="go-offline">Выйти</button>
          ` : `
            <button type="button" class="fw-btn-rest" style="height:26px;padding:0 10px;font-size:11px" data-act="go-online">В сеть</button>
          `}
        </div>
      </div>
    `;

    const profilesHtml = `
      <div class="fv-prof-grp" title="Потолок битрейта кодека Opus (с авто-адаптацией при задержке)">
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'eco' ? 'active' : ''}" data-prof="eco">Эконом</button>
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'standard' ? 'active' : ''}" data-prof="standard">Стандарт</button>
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'max' ? 'active' : ''}" data-prof="max">Максимум</button>
        <button type="button" class="fv-pbtn ${net.prefs.profile === 'ultra' ? 'active' : ''}" data-prof="ultra">Ультра</button>
      </div>
      <div class="fv-aqc-toggle ${aqcOn ? 'active' : ''}" data-act="toggle-aqc" title="Включает или отключает автопилот тембра AQC без разрыва звонка">
        <span>✨ AQC (Авто-коррекция голоса)</span>
        <strong>${aqcOn ? 'ВКЛ' : 'ВЫКЛ'}</strong>
      </div>
    `;

    const serverBoxHtml = serverCfgOpen ? `
      <div class="fv-form" style="padding:6px 8px;border-radius:10px;background:rgba(10,14,22,.5);border:1px solid var(--brd)">
        <div style="font-size:10.5px;color:var(--muted);text-align:left">Свой WSS-трекер сигнализации (необязательно):</div>
        <input type="text" class="fv-inp" id="fv-ws-url" placeholder="wss://example.com" value="${esc(net.prefs.customWsUrl)}">
      </div>
    ` : '';

    let mainBodyHtml = '';
    if (!isOnline) {
      mainBodyHtml = `
        <div class="fv-form">
          <div class="fv-row">
            <input type="text" class="fv-inp" id="fv-name" placeholder="Введите ваше имя..." value="${esc(net.prefs.userName)}">
            <button type="button" class="fw-w-icon-btn" style="height:30px;width:30px" data-act="toggle-srv" title="Настроить свой сигнальный WSS">⚙</button>
          </div>
          ${serverBoxHtml}
          ${profilesHtml}
        </div>
        <div style="font-size:11px;color:var(--muted);line-height:1.4;text-align:left">
          Войдите в общий список, чтобы видеть коллег онлайн и подключаться к любому человеку в 1 клик (до 32 участников).
        </div>
      `;
    } else {
      const stageHtml = inCall ? `
        <div class="fv-stage" data-role="pan-stage">
          <div class="fv-stage-hdr">
            <span>Стерео-сцена (L / R)</span>
            <span data-role="pan-badge">Центр</span>
          </div>
          <div class="fv-pan-track" data-role="pan-track">
            <div class="fv-pan-center"></div>
          </div>
        </div>
      ` : '';

      const usersHtml = net.directory.length
        ? net.directory.map((u) => {
          const isInMyCall = inCall && u.callId && u.callId === net.activeCallId;
          const isBusy = !isInMyCall && Boolean(u.callId);
          const pillText = isInMyCall
            ? 'В беседе'
            : isBusy
              ? '🎙 Присоединиться'
              : '📞 Поговорить';

          return `
            <div class="fv-user ${isInMyCall ? 'in-my-call' : isBusy ? 'busy' : ''}" data-user-id="${esc(u.peerId)}" title="${isInMyCall ? 'Вы сейчас общаетесь' : 'Нажмите, чтобы начать разговор'}">
              <div class="fv-u-main">
                <span class="fv-dot ${isInMyCall ? 'call' : 'on'}"></span>
                <span class="fv-u-name">${u.muted ? '🔇 ' : ''}${esc(u.name)}</span>
              </div>
              <span class="fv-u-pill" data-user-pan="${esc(u.peerId)}">${pillText}</span>
            </div>
          `;
        }).join('')
        : '<div style="font-size:11.5px;color:var(--muted);text-align:center;padding:12px 6px">Вы в сети как <strong>' + esc(net.prefs.userName) + '</strong>.<br>Как только коллеги откроют чат, они появятся здесь.</div>';

      mainBodyHtml = `
        ${profilesHtml}
        ${stageHtml}
        <div class="fv-users">${usersHtml}</div>
        <pre class="fv-dbg" data-role="dbg-box" style="display:${debugOpen ? 'block' : 'none'}"></pre>
      `;
    }

    bodyEl.innerHTML = `
      <div class="fv-wrap">
        ${miniHtml}
        <div class="fv-full-ui" style="display:flex;flex-direction:column;gap:7px;flex:1;min-height:0">
          <div class="fv-status-bar">
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <span class="fv-dot ${inCall ? 'call' : isOnline ? 'on' : net.status === 'error' ? 'err' : ''}"></span>
              <span style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
                ${isConn ? 'Подключение...' : inCall ? `В разговоре (${net.activePeers.length + 1}/32)` : isOnline ? `Онлайн: ${net.directory.length + 1} чел.` : 'Не в сети'}
              </span>
            </div>
            <div style="display:flex;gap:4px">
              ${inCall ? `<button type="button" class="fw-w-icon-btn" data-act="knock" title="Подать сигнал Тук-Тук">🔔</button>` : ''}
              <button type="button" class="fw-w-icon-btn" data-act="toggle-dbg" title="Отладка WebRTC / AQC">📊</button>
            </div>
          </div>
          ${net.errorText ? `<div class="fv-err">${esc(net.errorText)}</div>` : ''}
          ${mainBodyHtml}
        </div>
      </div>
    `;

    if (footEl) {
      if (!isOnline) {
        footEl.innerHTML = `
          <button type="button" class="fw-btn-rest" style="flex:1;height:var(--btn-h);font-size:12px" data-act="go-online" ${isConn ? 'disabled' : ''}>
            ${isConn ? '⏳ Вход в сеть...' : '🟢 Стать доступным'}
          </button>
        `;
      } else if (inCall) {
        footEl.innerHTML = `
          <button type="button" class="${micMuted ? 'fw-btn-warn' : 'fw-btn-prim'}" style="flex:1;height:var(--btn-h);font-size:11.5px" data-act="mute">
            ${micMuted ? '🔇 Вкл. микрофон' : '🎙 Микрофон вкл.'}
          </button>
          <button type="button" class="fw-btn-pomo" style="height:var(--btn-h);padding:0 12px;font-size:11.5px" data-act="hangup">
            Завершить
          </button>
        `;
      } else {
        footEl.innerHTML = `
          <button type="button" class="fw-btn-sec" style="flex:1;height:var(--btn-h);font-size:11.5px" data-act="go-offline">
            Выйти из сети (${esc(net.prefs.userName)})
          </button>
        `;
      }
    }

    const handleGoOnline = () => {
      const nEl = bodyEl.querySelector('#fv-name');
      const wsEl = bodyEl.querySelector('#fv-ws-url');
      if (wsEl) window.FlowVoiceNet?.updatePrefs?.({ customWsUrl: wsEl.value.trim() });
      window.FlowVoiceNet?.goOnline?.(nEl?.value || net.prefs.userName);
    };

    bodyEl.querySelectorAll('[data-act="go-online"]').forEach((b) => { b.onclick = handleGoOnline; });
    footEl?.querySelectorAll('[data-act="go-online"]').forEach((b) => { b.onclick = handleGoOnline; });
    bodyEl.querySelector('#fv-name')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleGoOnline();
    });

    bodyEl.querySelectorAll('[data-act="go-offline"]').forEach((b) => { b.onclick = () => window.FlowVoiceNet?.goOffline?.(); });
    footEl?.querySelectorAll('[data-act="go-offline"]').forEach((b) => { b.onclick = () => window.FlowVoiceNet?.goOffline?.(); });

    bodyEl.querySelectorAll('[data-act="hangup"]').forEach((b) => { b.onclick = () => window.FlowVoiceNet?.hangupCall?.(); });
    footEl?.querySelectorAll('[data-act="hangup"]').forEach((b) => { b.onclick = () => window.FlowVoiceNet?.hangupCall?.(); });

    bodyEl.querySelectorAll('[data-act="mute"]').forEach((b) => { b.onclick = toggleMute; });
    footEl?.querySelectorAll('[data-act="mute"]').forEach((b) => { b.onclick = toggleMute; });

    bodyEl.querySelectorAll('[data-user-id]').forEach((row) => {
      row.onclick = () => {
        if (row.classList.contains('in-my-call')) return;
        window.FlowVoiceNet?.connectToUser?.(row.dataset.userId);
      };
    });

    bodyEl.querySelector('[data-act="toggle-aqc"]')?.addEventListener('click', async () => {
      await window.FlowVoiceDSP?.setAqcEnabled?.(!aqcOn);
      render();
    });

    bodyEl.querySelector('[data-act="knock"]')?.addEventListener('click', () => window.FlowVoiceNet?.sendKnockToCall?.());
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
    title: 'Осознанный чат (Голос)',
    defaultSpan: 1,
    defaultVisible: true,
    minHeight: 140,
    mount(container, card, foot) {
      injectStyles();
      bodyEl = container;
      footEl = foot || null;
      window.FlowVoiceNet?.onStateChange?.(() => render());
      window.FlowVoiceDSP?.onTelemetry?.((t) => { latestTelemetry = t; updateLivePanUI(); });
      render();
    },
    onToggle(isVisible) {
      if (!isVisible) window.FlowVoiceNet?.goOffline?.();
    }
  });
})();
