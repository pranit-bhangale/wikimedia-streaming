(() => {
  'use strict';

  const MAX_ROWS = 200;
  const MAX_LOGS = 200;
  const CHART_POINTS = 30;

  const state = {
    api: 'async',
    mode: 'buffered',
    streamId: null,
    streamState: 'IDLE',
    queueCapacity: null,
    abortController: null,
    connected: false,
    events: [],
    logs: [],
    heartbeats: 0,
    lastSeq: 0,
    seqGaps: 0,
    startedAt: null,
    eventsThisSecond: 0,
    rateHistory: new Array(CHART_POINTS).fill(0),
    info: null,
  };

  const $ = (id) => document.getElementById(id);

  // Theme management
  function syncThemeIcons() {
    const isDark = document.documentElement.classList.contains('dark');
    $('iconSun').classList.toggle('hidden', !isDark);
    $('iconMoon').classList.toggle('hidden', isDark);
  }

  function toggleTheme() {
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
    syncThemeIcons();
    renderChart();
  }

  syncThemeIcons();
  $('themeToggle').addEventListener('click', toggleTheme);

  // Sidebar collapse + mobile drawer
  $('sidebarToggle').addEventListener('click', () => {
    $('sidebar').classList.toggle('collapsed');
  });

  $('mobileMenuBtn').addEventListener('click', () => {
    $('drawerOverlay').classList.add('open');
  });

  $('drawerClose').addEventListener('click', () => {
    $('drawerOverlay').classList.remove('open');
  });

  $('drawerOverlay').addEventListener('click', (e) => {
    if (e.target === $('drawerOverlay')) $('drawerOverlay').classList.remove('open');
  });

  // View switching
  const viewMeta = {
    console: ['Live Console', 'Real-time Wikimedia Recent Changes stream.'],
    metrics: ['Throughput', 'Event rate and session summary.'],
    lifecycle: ['Lifecycle Log', 'State changes, heartbeats, and control actions.'],
  };

  function switchView(view) {
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    Object.keys(viewMeta).forEach((k) => {
      const el = $('view-' + k);
      if (el) el.classList.toggle('hidden', k !== view);
    });
    $('pageTitle').textContent = viewMeta[view][0];
    $('pageSubtitle').textContent = viewMeta[view][1];
    $('drawerOverlay').classList.remove('open');
    if (view === 'metrics') renderChart();
  }

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Alerts
  function showAlert(kind, text) {
    const banner = $('alertBanner');
    banner.className = 'alert alert-' + kind;
    $('alertText').textContent = text;
    banner.classList.remove('hidden');
  }

  function hideAlert() {
    $('alertBanner').classList.add('hidden');
  }

  $('alertClose').addEventListener('click', hideAlert);

  // Logging
  function pushLog(kind, badgeClass, message) {
    const ts = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    state.logs.unshift({ kind, badgeClass, message, ts });
    if (state.logs.length > MAX_LOGS) state.logs.pop();
    renderLogs();
  }

  function renderLogs() {
    const html = state.logs.length === 0
      ? '<div class="empty-state">No events yet.</div>'
      : state.logs.map((item) => `
          <div class="log-item">
            <div class="log-left">
              <div style="font-size:11px;font-weight:600;color:var(--foreground)">${escapeHtml(item.kind)}</div>
              <div class="log-msg" style="color:var(--muted-foreground)">${escapeHtml(item.message)}</div>
            </div>
            <span class="log-time">${item.ts}</span>
          </div>`).join('');
    $('lifecycleLogList').innerHTML = html;
    $('lifecycleFullList').innerHTML = html;
  }

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // Segmented controls
  document.querySelectorAll('[data-api]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.api = btn.dataset.api;
      document.querySelectorAll('[data-api]').forEach((b) => b.classList.toggle('active', b === btn));
      $('autoStartWrap').style.opacity = state.api === 'async' ? '1' : '0.45';
      $('autoStartInput').disabled = state.api !== 'async';
      if (state.api === 'sync' && Number($('maxEventsInput').value) === 0) {
        $('maxEventsInput').value = '10';
      }
      updateKpis();
    });
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
      updateKpis();
    });
  });

  function buildStreamUrl() {
    const base = state.api === 'sync' ? '/api/wiki/stream-sync' : '/api/wiki/stream';
    const params = new URLSearchParams();
    params.set('mode', state.mode);
    if (state.api === 'async') {
      params.set('autoStart', String($('autoStartInput').checked));
    }
    params.set('wiki', $('wikiInput').value || 'enwiki');
    const q = $('serverQueryInput').value.trim();
    if (q) params.set('q', q);
    params.set('hideBots', String($('hideBotsInput').checked));
    params.set('maxEvents', String(Math.max(0, Number($('maxEventsInput').value) || 0)));
    params.set('delayMs', String(Math.max(0, Number($('delayInput').value) || 0)));
    return `${base}?${params.toString()}`;
  }

  function stateBadgeMeta(st) {
    switch (st) {
      case 'RUNNING':
      case 'RESUMED':
        return { cls: 'badge-success', pulse: true };
      case 'PAUSED':
      case 'READY':
        return { cls: 'badge-warning', pulse: false };
      case 'ERROR':
        return { cls: 'badge-destructive', pulse: false };
      default:
        return { cls: 'badge-outline', pulse: false };
    }
  }

  function updateKpis() {
    const st = state.streamState;
    const meta = stateBadgeMeta(st);

    $('kpiState').textContent = st;
    $('kpiStateCaption').textContent = state.connected
      ? (state.api === 'sync' ? 'Sync session active' : 'Async session active')
      : 'Not connected';

    const topBadge = $('topStateBadge');
    topBadge.className = 'badge ' + meta.cls;
    topBadge.innerHTML = `<span class="dot ${meta.pulse ? 'pulse' : ''}"></span><span>${escapeHtml(st)}</span>`;

    const modeLabel = state.mode.toUpperCase();
    const cap = state.queueCapacity ?? (state.info
      ? (state.mode === 'strict' ? state.info.strict.queueCapacity : state.info.buffered.queueCapacity)
      : (state.mode === 'strict' ? 1 : 64));

    $('kpiMode').textContent = modeLabel;
    $('kpiQueueCaption').textContent = `Queue capacity: ${cap}`;

    $('kpiCount').textContent = String(state.lastSeq);
    $('metricSeqGap').textContent = String(state.seqGaps);

    $('kpiHeartbeats').textContent = String(state.heartbeats);
    const active = state.info ? state.info.activeConnections : 0;
    const max = state.info ? state.info.maxConnections : 5;
    $('kpiPoolCaption').textContent = `Active pool: ${active} / ${max}`;
    $('sidebarPool').textContent = `${active} / ${max}`;

    // Pause and Resume enabled for BOTH sync and async sessions
    const hasSession = Boolean(state.streamId) && state.connected;
    $('connectBtn').disabled = state.connected;
    $('startBtn').disabled = !hasSession || st !== 'READY';
    $('pauseBtn').disabled = !hasSession || !['RUNNING', 'RESUMED', 'READY'].includes(st);
    $('resumeBtn').disabled = !hasSession || st !== 'PAUSED';
    $('endBtn').disabled = !hasSession;
  }

  function renderTable() {
    const filter = $('clientFilterInput').value.trim().toLowerCase();
    const visible = filter
      ? state.events.filter((e) =>
          `${e.title} ${e.comment} ${e.user} ${e.wiki} ${e.type}`.toLowerCase().includes(filter))
      : state.events;

    $('metricFiltered').textContent = `${visible.length} / ${state.events.length}`;

    if (visible.length === 0) {
      $('eventsTbody').innerHTML = `<tr><td colspan="6" class="empty-state">${
        state.connected ? 'Listening for edits...' : 'Click <strong>Connect</strong> to start streaming.'
      }</td></tr>`;
      return;
    }

    $('eventsTbody').innerHTML = visible.map((ev) => {
      const t = new Date((ev.timestamp || Date.now() / 1000) * 1000).toLocaleTimeString([], { hour12: false });
      const titleHtml = ev.url
        ? `<a class="cell-title" href="${escapeHtml(ev.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ev.title || '(untitled)')}</a>`
        : `<span class="cell-title">${escapeHtml(ev.title || '(untitled)')}</span>`;

      return `
        <tr>
          <td class="font-mono" style="color:var(--muted-foreground);white-space:nowrap">#${ev.seq}</td>
          <td class="font-mono" style="font-size:11px;color:var(--muted-foreground);white-space:nowrap">${escapeHtml(ev.wiki)}</td>
          <td>
            ${titleHtml}
            ${ev.comment ? `<div class="cell-comment" title="${escapeHtml(ev.comment)}">${escapeHtml(ev.comment)}</div>` : ''}
          </td>
          <td style="font-size:11.5px;white-space:nowrap">${escapeHtml(ev.user)}</td>
          <td style="font-size:11px;color:var(--muted-foreground);white-space:nowrap">${escapeHtml(ev.type || 'edit')}${ev.bot ? ' · bot' : ''}</td>
          <td class="font-mono" style="font-size:11px;color:var(--muted-foreground);white-space:nowrap">${t}</td>
        </tr>`;
    }).join('');
  }

  $('clientFilterInput').addEventListener('input', renderTable);

  function renderChart() {
    const svg = $('throughputChart');
    if (!svg) return;
    const w = 800;
    const h = 200;
    const padL = 36;
    const padR = 12;
    const padT = 14;
    const padB = 26;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    const maxVal = Math.max(4, ...state.rateHistory);
    const points = state.rateHistory.map((v, i) => {
      const x = padL + (i / (CHART_POINTS - 1)) * innerW;
      const y = padT + innerH - (v / maxVal) * innerH;
      return [x, y];
    });

    const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${(padL + innerW).toFixed(1)},${(padT + innerH).toFixed(1)} L${padL},${(padT + innerH).toFixed(1)} Z`;

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const y = padT + innerH * (1 - f);
      const val = Math.round(maxVal * f);
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="currentColor" opacity="0.12" stroke-dasharray="3 3" />
        <text x="${padL - 8}" y="${y + 3}" text-anchor="end" fill="currentColor" opacity="0.55" font-size="10" font-family="var(--font-mono)">${val}</text>`;
    }).join('');

    svg.innerHTML = `
      ${gridLines}
      <path d="${areaPath}" fill="#10b981" fill-opacity="0.12" />
      <path d="${linePath}" fill="none" stroke="#10b981" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
      <text x="${padL}" y="${h - 6}" fill="currentColor" opacity="0.5" font-size="10" font-family="var(--font-mono)">-30s</text>
      <text x="${w - padR}" y="${h - 6}" text-anchor="end" fill="currentColor" opacity="0.5" font-size="10" font-family="var(--font-mono)">now</text>`;
  }

  // Rolling 1-second ticker for throughput and elapsed time
  setInterval(() => {
    state.rateHistory.push(state.eventsThisSecond);
    if (state.rateHistory.length > CHART_POINTS) state.rateHistory.shift();
    $('kpiRateCaption').textContent = `${state.eventsThisSecond.toFixed(1)} events/sec`;
    state.eventsThisSecond = 0;

    if (state.startedAt && state.connected) {
      const sec = Math.floor((Date.now() - state.startedAt) / 1000);
      $('metricElapsed').textContent = `${sec}s`;
      $('metricAvgInterval').textContent = state.lastSeq > 0 ? `${Math.round((sec * 1000) / state.lastSeq)}ms` : '—';
    }

    if (!$('view-metrics').classList.contains('hidden')) {
      renderChart();
    }
  }, 1000);

  // Server pool info
  async function refreshInfo() {
    $('refreshIcon').style.animation = 'spin 700ms linear infinite';
    try {
      const res = await fetch('/api/streams/info');
      if (res.ok) {
        state.info = await res.json();
        $('metricBufferedCap').textContent = String(state.info.buffered.queueCapacity);
        updateKpis();
      }
    } catch {
      // Ignore transient refresh failures.
    } finally {
      setTimeout(() => { $('refreshIcon').style.animation = ''; }, 300);
    }
  }

  $('refreshInfoBtn').addEventListener('click', refreshInfo);

  // SSE stream reader (fetch + ReadableStream to capture X-Stream-Id and :hb comments)
  async function connectStream() {
    if (state.connected) return;
    hideAlert();

    const url = buildStreamUrl();
    const ac = new AbortController();
    state.abortController = ac;
    state.connected = true;
    state.events = [];
    state.heartbeats = 0;
    state.lastSeq = 0;
    state.seqGaps = 0;
    state.startedAt = Date.now();
    state.eventsThisSecond = 0;
    state.streamState = (state.api === 'async' && !$('autoStartInput').checked) ? 'READY' : 'RUNNING';
    state.streamId = null;
    state.queueCapacity = null;
    renderTable();
    updateKpis();

    try {
      const res = await fetch(url, {
        headers: { Accept: 'text/event-stream' },
        signal: ac.signal,
      });

      state.streamId = res.headers.get('X-Stream-Id');
      const capHeader = res.headers.get('X-Sse-Queue-Capacity');
      if (capHeader) state.queueCapacity = Number(capHeader);
      const modeHeader = res.headers.get('X-Sse-Mode');
      if (modeHeader) state.mode = modeHeader.toLowerCase();

      if (!res.ok) {
        const text = await res.text();
        state.streamState = 'ERROR';
        state.connected = false;
        showAlert(res.status === 429 ? 'warning' : 'error', `Error ${res.status}: ${text || res.statusText}`);
        pushLog('Error', 'badge-destructive', text || res.statusText);
        updateKpis();
        refreshInfo();
        return;
      }

      pushLog('Opened', 'badge-success', `${state.api.toUpperCase()} · ${state.mode.toUpperCase()} · Q=${state.queueCapacity}`);
      if (state.streamState === 'READY') {
        showAlert('warning', 'Stream is READY. Click Start to begin.');
      }
      updateKpis();
      refreshInfo();

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');

        let sep;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const rawBlock = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          handleSseBlock(rawBlock);
        }
      }

      if (state.streamState !== 'ERROR' && state.streamState !== 'CLOSED') {
        state.streamState = 'CLOSED';
        pushLog('Closed', 'badge-outline', 'Session closed');
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        state.streamState = 'CLOSED';
        pushLog('Closed', 'badge-outline', 'Ended by user');
      } else {
        state.streamState = 'ERROR';
        showAlert('error', err.message);
        pushLog('Error', 'badge-destructive', err.message);
      }
    } finally {
      state.connected = false;
      state.abortController = null;
      updateKpis();
      refreshInfo();
    }
  }

  function handleSseBlock(block) {
    if (!block) return;
    let eventName = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        state.heartbeats++;
        pushLog('Heartbeat', 'badge-outline', line.slice(1).trim() || 'hb');
        updateKpis();
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0 && eventName === 'message') return;
    const data = dataLines.join('\n');

    if (eventName === 'wiki-edit') {
      try {
        const edit = JSON.parse(data);
        if (state.lastSeq > 0 && edit.seq !== state.lastSeq + 1) {
          state.seqGaps++;
        }
        state.lastSeq = edit.seq;
        state.eventsThisSecond++;
        state.events.unshift(edit);
        if (state.events.length > MAX_ROWS) state.events.pop();
        renderTable();
        updateKpis();
      } catch (e) {
        pushLog('Error', 'badge-destructive', e.message);
      }
      return;
    }

    if (eventName === 'stream-state') {
      state.streamState = data || state.streamState;
      pushLog('State', 'badge-outline', state.streamState);
      updateKpis();
      return;
    }

    if (eventName === 'done') {
      state.streamState = 'CLOSED';
      showAlert('success', `Completed (${state.lastSeq} events).`);
      pushLog('Done', 'badge-success', `${state.lastSeq} events delivered`);
      updateKpis();
      return;
    }

    if (eventName === 'stream-error') {
      state.streamState = 'ERROR';
      showAlert('error', data || 'Stream failed');
      pushLog('Error', 'badge-destructive', data || 'Stream failed');
      updateKpis();
    }
  }

  async function callLifecycle(action) {
    if (!state.streamId) return;
    hideAlert();
    try {
      const res = await fetch(`/api/streams/${encodeURIComponent(state.streamId)}/${action}`, { method: 'POST' });
      const text = await res.text();
      if (!res.ok) {
        showAlert('warning', `${action} failed (${res.status}): ${text}`);
        pushLog(action, 'badge-warning', `${res.status}: ${text}`);
        return;
      }
      const payload = JSON.parse(text);
      state.streamState = payload.state;
      const label = action.charAt(0).toUpperCase() + action.slice(1);
      pushLog(label, 'badge-outline', `State → ${payload.state} (produced ${payload.produced}, consumed ${payload.consumed})`);
      if (action === 'end' && state.abortController) {
        state.abortController.abort();
      }
      updateKpis();
      refreshInfo();
    } catch (err) {
      showAlert('error', err.message);
    }
  }

  $('connectBtn').addEventListener('click', connectStream);
  $('startBtn').addEventListener('click', () => callLifecycle('start'));
  $('pauseBtn').addEventListener('click', () => callLifecycle('pause'));
  $('resumeBtn').addEventListener('click', () => callLifecycle('resume'));
  $('endBtn').addEventListener('click', () => callLifecycle('end'));

  $('clearBtn').addEventListener('click', () => {
    state.events = [];
    state.logs = [];
    renderTable();
    renderLogs();
  });

  // Command Palette (Ctrl+K / Cmd+K)
  const commands = [
    { label: 'Connect stream', run: () => connectStream() },
    { label: 'Start stream', run: () => callLifecycle('start') },
    { label: 'Pause stream', run: () => callLifecycle('pause') },
    { label: 'Resume stream', run: () => callLifecycle('resume') },
    { label: 'End stream', run: () => callLifecycle('end') },
    { label: 'View: Live Console', run: () => switchView('console') },
    { label: 'View: Throughput', run: () => switchView('metrics') },
    { label: 'View: Lifecycle Log', run: () => switchView('lifecycle') },
    { label: 'Toggle theme', run: toggleTheme },
  ];

  function renderCommands(filter = '') {
    const q = filter.trim().toLowerCase();
    const list = q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;
    $('cmdList').innerHTML = list.map((c, idx) => `
      <button type="button" class="cmd-item" data-cmd-idx="${idx}">
        <span>${escapeHtml(c.label)}</span>
      </button>`).join('');
    $('cmdList').querySelectorAll('[data-cmd-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const cmd = list[Number(el.dataset.cmdIdx)];
        closeCmd();
        cmd.run();
      });
    });
  }

  function openCmd() {
    $('cmdModal').classList.add('open');
    $('cmdSearch').value = '';
    renderCommands('');
    setTimeout(() => $('cmdSearch').focus(), 20);
  }

  function closeCmd() {
    $('cmdModal').classList.remove('open');
  }

  $('cmdClose').addEventListener('click', closeCmd);
  $('cmdSearch').addEventListener('input', (e) => renderCommands(e.target.value));
  $('cmdModal').addEventListener('click', (e) => { if (e.target === $('cmdModal')) closeCmd(); });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('cmdModal').classList.contains('open')) closeCmd(); else openCmd();
    } else if (e.key === 'Escape') {
      closeCmd();
      $('drawerOverlay').classList.remove('open');
    }
  });

  const style = document.createElement('style');
  style.textContent = '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
  document.head.appendChild(style);

  // Initial render
  renderChart();
  updateKpis();
  refreshInfo();
})();
