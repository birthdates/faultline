import { PRESETS } from '/engine/scenarios/presets.js';
import { FaultlineEngine, fuzzScenario } from '/engine/core/engine.js';

const el = (id) => document.getElementById(id);

let currentPreset = PRESETS[0];
let engine = new FaultlineEngine(currentPreset, 42);
let playing = false;
let timer = null;
let selectedNodeId = currentPreset.nodes[0];
let nodePositions = new Map();

function init() {
  const select = el('presetSelect');
  for (const p of PRESETS) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.name} (${p.protocol})`;
    select.appendChild(opt);
  }

  select.addEventListener('change', () => {
    currentPreset = PRESETS.find((p) => p.id === select.value) ?? PRESETS[0];
    selectedNodeId = currentPreset.nodes[0];
    stop();
    resetEngine();
  });

  el('playBtn').addEventListener('click', togglePlay);
  el('stepBtn').addEventListener('click', () => { engine.step(); render(); });
  el('resetBtn').addEventListener('click', () => { stop(); resetEngine(); });
  el('seedInput').addEventListener('change', () => { stop(); resetEngine(); });
  el('speedSelect').addEventListener('change', () => { if (playing) { stop(); start(); } });

  el('btnPartition').addEventListener('click', () => {
    const ids = currentPreset.nodes;
    const mid = Math.max(1, Math.floor(ids.length / 2) - (ids.length % 2 === 1 ? 0 : 0));
    const left = ids.slice(0, Math.max(1, Math.floor(ids.length / 2)));
    const right = ids.slice(Math.max(1, Math.floor(ids.length / 2)));
    engine.inject({ type: 'partition', groups: [left, right] });
    render();
  });

  el('btnHeal').addEventListener('click', () => {
    engine.inject({ type: 'heal_all' });
    render();
  });

  el('btnWrite').addEventListener('click', () => {
    engine.inject({ type: 'client_write', command: `SET k=${Math.floor(Math.random() * 900 + 100)}` });
    render();
  });

  el('btnSpike').addEventListener('click', () => {
    engine.inject({ type: 'spike_traffic', duration: 20 });
    render();
  });

  el('dropSlider').addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    el('dropVal').textContent = `${pct}%`;
    engine.inject({ type: 'global_fault', policy: { dropRate: pct / 100 } });
  });

  el('reorderSlider').addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    el('reorderVal').textContent = `${pct}%`;
    engine.inject({ type: 'global_fault', policy: { reorderChance: pct / 100 } });
  });

  el('eventFilter').addEventListener('change', render);
  el('svgBtn').addEventListener('click', () => {
    window.open(`/api/svg?preset=${encodeURIComponent(currentPreset.id)}&seed=${encodeURIComponent(engine.seed)}&ticks=${Math.max(80, engine.tick)}`, '_blank');
  });

  el('fuzzBtn').addEventListener('click', () => {
    switchTab('fuzz');
    const report = fuzzScenario(currentPreset, { runs: 25, ticks: 180, baseSeed: 1 });
    el('fuzzContainer').innerHTML = `
      <div class="fuzz-summary">
        <span>Passed: <strong style="color:#10b981">${report.passedRuns}/${report.runs}</strong></span>
        <span>Pass Rate: <strong>${report.passRate}%</strong></span>
        <span>Ticks/Run: <strong>${report.ticks}</strong></span>
      </div>
      <div class="fuzz-grid">
        ${report.results.map((r) => `<div class="fuzz-cell ${r.passed ? 'ok' : 'fail'}" title="seed ${r.seed}">s=${r.seed}</div>`).join('')}
      </div>
    `;
  });

  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  const canvas = el('topologyCanvas');
  canvas.addEventListener('click', (evt) => {
    const rect = canvas.getBoundingClientRect();
    const x = (evt.clientX - rect.left) * (canvas.width / rect.width);
    const y = (evt.clientY - rect.top) * (canvas.height / rect.height);
    for (const [id, pos] of nodePositions.entries()) {
      const dist = Math.hypot(x - pos.x, y - pos.y);
      if (dist <= 36) {
        selectedNodeId = id;
        render();
        return;
      }
    }
  });

  // Pre-warm a few ticks so the initial view looks alive immediately
  resetEngine(18);
}

function switchTab(name) {
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const b of document.querySelectorAll('.tab-body')) b.classList.toggle('active', b.id === `tab-${name}`);
}

function resetEngine(preTicks = 0) {
  const seed = Number(el('seedInput').value || 42);
  engine = new FaultlineEngine(currentPreset, seed);
  el('dropSlider').value = Math.round((currentPreset.network?.dropRate ?? 0) * 100);
  el('dropVal').textContent = `${el('dropSlider').value}%`;
  el('reorderSlider').value = Math.round((currentPreset.network?.reorderChance ?? 0) * 100);
  el('reorderVal').textContent = `${el('reorderSlider').value}%`;
  for (let i = 0; i < preTicks; i += 1) engine.step();
  render();
}

function togglePlay() {
  if (playing) stop();
  else start();
}

function start() {
  playing = true;
  el('playBtn').textContent = '⏸ Pause';
  const interval = Number(el('speedSelect').value || 110);
  timer = setInterval(() => {
    engine.step();
    render();
    if (engine.tick >= (currentPreset.defaultTicks ?? 240) + 120) {
      stop();
    }
  }, interval);
}

function stop() {
  playing = false;
  el('playBtn').textContent = '▶ Play';
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function render() {
  const snap = engine.getSnapshot(120);
  el('tickLabel').textContent = `t=${snap.tick}`;
  el('scenarioTitle').textContent = snap.scenario.name;
  el('scenarioDesc').textContent = snap.scenario.description;

  // Invariants
  const invBadge = el('invariantBadge');
  invBadge.textContent = snap.invariants.allPassed
    ? `${snap.invariants.passedCount}/${snap.invariants.totalCount} PASS`
    : `${snap.invariants.failedCount} FAIL`;
  invBadge.className = `badge ${snap.invariants.allPassed ? 'badge-pass' : 'badge-fail'}`;
  el('invariantList').innerHTML = snap.invariants.checks
    .map((c) => `
      <div class="inv-item ${c.passed ? '' : 'fail'}">
        <div class="inv-top">
          <span>${c.passed ? '✔' : '✘'} ${c.name}</span>
        </div>
        <div class="inv-msg">${c.lastMessage}</div>
      </div>
    `).join('');

  // Upcoming chaos
  el('upcomingList').innerHTML = snap.upcomingChaos.length === 0
    ? '<div class="muted">No scheduled faults remaining</div>'
    : snap.upcomingChaos.map((a) => `<div class="upcoming-row"><span>t=${a.tick}</span><span>${a.type}${a.node ? `(${a.node})` : ''}</span></div>`).join('');

  // Network telemetry KPIs
  const ns = snap.network.stats;
  el('netStats').innerHTML = `
    <div class="kpi"><div class="kpi-label">Sent</div><div class="kpi-value">${ns.sent}</div></div>
    <div class="kpi"><div class="kpi-label">Delivered</div><div class="kpi-value" style="color:#10b981">${ns.delivered}</div></div>
    <div class="kpi"><div class="kpi-label">Dropped</div><div class="kpi-value" style="color:#f59e0b">${ns.dropped}</div></div>
    <div class="kpi"><div class="kpi-label">Blocked</div><div class="kpi-value" style="color:#ef4444">${ns.blocked}</div></div>
  `;

  // Headline metrics
  if (snap.cluster.protocol === 'raft') {
    el('headlineMetrics').innerHTML = `
      <div class="metric-pill"><span>Term</span><strong>${snap.cluster.maxTerm}</strong></div>
      <div class="metric-pill"><span>Leaders</span><strong>${snap.cluster.leaderCount}</strong></div>
      <div class="metric-pill"><span>Committed</span><strong>${snap.cluster.metrics.committedWrites}/${snap.cluster.metrics.submittedWrites}</strong></div>
    `;
  } else if (snap.cluster.protocol === 'ring') {
    el('headlineMetrics').innerHTML = `
      <div class="metric-pill"><span>Keys</span><strong>${snap.cluster.metrics.totalKeys}</strong></div>
      <div class="metric-pill"><span>Hints</span><strong>${snap.cluster.metrics.hintsDelivered}</strong></div>
      <div class="metric-pill"><span>Repairs</span><strong>${snap.cluster.metrics.readRepairs}</strong></div>
    `;
  } else {
    el('headlineMetrics').innerHTML = `
      <div class="metric-pill"><span>Breaker</span><strong>${snap.cluster.breakerState}</strong></div>
      <div class="metric-pill"><span>Prot. Amp</span><strong>${snap.cluster.metrics.amplificationProtected}x</strong></div>
      <div class="metric-pill"><span>Naive Amp</span><strong style="color:#ef4444">${snap.cluster.metrics.amplificationNaive}x</strong></div>
    `;
  }

  renderTopologyCanvas(snap);
  renderNodeInspector(snap);
  renderEventLog(snap);
  renderChart(snap);
  renderSequence(snap);
}

function renderTopologyCanvas(snap) {
  const canvas = el('topologyCanvas');
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const nodes = snap.cluster.nodes;
  const cx = w / 2;
  const cy = h / 2;
  const rx = snap.cluster.protocol === 'resilience' ? 280 : 255;
  const ry = snap.cluster.protocol === 'resilience' ? 0 : 120;

  nodePositions = new Map();
  nodes.forEach((n, i) => {
    let x; let y;
    if (snap.cluster.protocol === 'resilience') {
      x = cx - rx + (i / Math.max(1, nodes.length - 1)) * rx * 2;
      y = cy;
    } else {
      const angle = ((i / nodes.length) * Math.PI * 2) - Math.PI / 2;
      x = cx + Math.cos(angle) * rx;
      y = cy + Math.sin(angle) * ry;
    }
    nodePositions.set(n.id, { x, y });
  });

  // Draw links
  for (const link of snap.network.links) {
    if (link.from > link.to) continue;
    const p1 = nodePositions.get(link.from);
    const p2 = nodePositions.get(link.to);
    if (!p1 || !p2) continue;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    if (link.partitioned) {
      ctx.setLineDash([5, 6]);
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.32)';
      ctx.lineWidth = 1.4;
    } else {
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(71, 85, 105, 0.45)';
      ctx.lineWidth = 1.2;
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Draw animated in-flight RPC packets
  const packetColors = {
    RequestVote: '#f59e0b',
    VoteResponse: '#38bdf8',
    AppendEntries: '#10b981',
    AppendResponse: '#34d399',
    Heartbeat: '#64748b',
    QuorumPut: '#10b981',
    QuorumGet: '#38bdf8',
    SloppyHint: '#f59e0b',
    HintHandoff: '#a78bfa',
    ReadRepair: '#22d3ee',
    Request: '#38bdf8',
    UpstreamCall: '#10b981',
    RetryBackoff: '#f59e0b',
    ShedFast: '#ef4444',
  };
  for (const pkt of snap.network.inFlight) {
    const p1 = nodePositions.get(pkt.from);
    const p2 = nodePositions.get(pkt.to);
    if (!p1 || !p2) continue;
    const span = Math.max(1, pkt.deliverTick - pkt.sentTick);
    const t = Math.min(1, Math.max(0, (snap.tick - pkt.sentTick) / span));
    const px = p1.x + (p2.x - p1.x) * t;
    const py = p1.y + (p2.y - p1.y) * t;
    const col = packetColors[pkt.type] ?? '#94a3b8';
    ctx.beginPath();
    ctx.arc(px, py, pkt.type === 'Heartbeat' ? 3 : 5, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
  }

  // Draw nodes
  for (const n of nodes) {
    const { x, y } = nodePositions.get(n.id);
    const isSelected = n.id === selectedNodeId;
    const ringColor = n.status === 'crashed'
      ? '#ef4444'
      : n.status === 'paused'
        ? '#f59e0b'
        : n.role === 'leader' || n.role === 'gateway'
          ? '#10b981'
          : n.role === 'candidate'
            ? '#f59e0b'
            : '#38bdf8';

    if (n.role === 'leader' || isSelected) {
      ctx.beginPath();
      ctx.arc(x, y, 36, 0, Math.PI * 2);
      ctx.fillStyle = n.role === 'leader' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 189, 248, 0.12)';
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(x, y, 28, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.lineWidth = isSelected ? 3 : 2.2;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 12px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(n.id, x, y - 2);

    ctx.fillStyle = ringColor;
    ctx.font = '10px ui-monospace, monospace';
    const sub = n.status !== 'up'
      ? n.status.toUpperCase()
      : snap.cluster.protocol === 'raft'
        ? `T${n.currentTerm} · c${n.commitIndex}`
        : snap.cluster.protocol === 'ring'
          ? `${n.keyCount}k · ${n.hintCount}h`
          : n.role.toUpperCase();
    ctx.fillText(sub, x, y + 13);
  }
}

function renderNodeInspector(snap) {
  const node = snap.cluster.nodes.find((n) => n.id === selectedNodeId) ?? snap.cluster.nodes[0];
  if (!node) return;
  el('selectedNodeBadge').textContent = node.id;

  const actions = `
    <div class="node-actions">
      ${node.status === 'crashed'
        ? `<button class="btn btn-sm btn-success" data-act="restart">Restart</button>`
        : `<button class="btn btn-sm btn-danger" data-act="crash">Crash</button>`}
      ${node.status === 'paused'
        ? `<button class="btn btn-sm btn-success" data-act="resume">Resume GC</button>`
        : `<button class="btn btn-sm" data-act="pause">GC Pause</button>`}
    </div>
  `;

  let body = '';
  if (snap.cluster.protocol === 'raft') {
    body = `
      <div class="mono">role=<strong>${node.role}</strong> · term=<strong>${node.currentTerm}</strong> · commit=<strong>${node.commitIndex}</strong></div>
      <div class="mono muted">leader=${node.leaderId ?? '-'} · votedFor=${node.votedFor ?? '-'} · skew=${node.clockSkew}t</div>
      ${actions}
      <div class="log-table">
        ${node.log.length === 0
          ? '<div class="muted">Log empty</div>'
          : node.log.map((e) => `<div class="log-entry ${e.index <= node.commitIndex ? 'committed' : ''}">#${e.index} [T${e.term}] ${e.command}</div>`).join('')}
      </div>
    `;
  } else {
    body = `
      <div class="mono">status=<strong>${node.status}</strong> · role=<strong>${node.role}</strong></div>
      ${actions}
      <div class="mono muted" style="margin-top:6px">${JSON.stringify(node.stats ?? {})}</div>
    `;
  }

  el('nodeInspector').innerHTML = body;
  for (const btn of el('nodeInspector').querySelectorAll('button[data-act]')) {
    btn.addEventListener('click', () => {
      engine.inject({ type: btn.dataset.act, node: node.id });
      render();
    });
  }
}

function renderEventLog(snap) {
  const filter = el('eventFilter').value;
  const items = snap.events
    .filter((e) => (filter === 'all' ? e.category !== 'rpc' : e.category === filter))
    .slice(-50)
    .reverse();
  el('eventLog').innerHTML = items
    .map((e) => `<div class="ev ev-${e.category}">[t=${e.tick}] ${e.summary}</div>`)
    .join('');
}

function renderChart(snap) {
  const hist = snap.cluster.history;
  const w = 780; const h = 190;
  if (hist.length < 2) {
    el('chartContainer').innerHTML = '<div class="muted">Advance simulation to plot metrics.</div>';
    return;
  }
  if (snap.cluster.protocol === 'resilience') {
    const maxV = Math.max(10, ...hist.map((p) => Math.max(p.naiveLoad, p.incoming + p.retries)));
    const pathFor = (fn) => hist.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / (hist.length - 1)) * w},${h - (fn(p) / maxV) * (h - 24) - 10}`).join(' ');
    el('chartContainer').innerHTML = `
      <svg viewBox="0 0 ${w} ${h}">
        <path d="${pathFor((p) => p.naiveLoad)}" fill="none" stroke="#ef4444" stroke-width="2"/>
        <path d="${pathFor((p) => p.ok + p.retries)}" fill="none" stroke="#10b981" stroke-width="2"/>
        <path d="${pathFor((p) => p.shed)}" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-dasharray="4 4"/>
      </svg>
    `;
    return;
  }
  const key = snap.cluster.protocol === 'raft' ? 'committed' : 'keys';
  const maxV = Math.max(4, ...hist.map((p) => p[key] ?? 0));
  const path = hist.map((p, i) => `${i === 0 ? 'M' : 'L'}${(i / (hist.length - 1)) * w},${h - ((p[key] ?? 0) / maxV) * (h - 24) - 10}`).join(' ');
  el('chartContainer').innerHTML = `
    <svg viewBox="0 0 ${w} ${h}">
      <path d="${path}" fill="none" stroke="#10b981" stroke-width="2.4"/>
      <text x="10" y="18" fill="#94a3b8" font-size="11" font-family="ui-monospace, monospace">${snap.cluster.protocol === 'raft' ? 'Committed Log Index' : 'Replicated Keys'} (max ${maxV})</text>
    </svg>
  `;
}

function renderSequence(snap) {
  const nodes = snap.cluster.nodes;
  const w = 780; const h = 210;
  const step = (w - 100) / Math.max(1, nodes.length - 1);
  const pos = new Map(nodes.map((n, i) => [n.id, 50 + i * step]));
  const events = snap.events.filter((e) => e.category === 'rpc').slice(-40);
  const maxT = Math.max(1, snap.tick);
  const minT = events.length ? events[0].tick : 0;
  const span = Math.max(1, maxT - minT);

  const arrows = events.map((e) => {
    const x1 = pos.get(e.from);
    const x2 = pos.get(e.to);
    if (x1 === undefined || x2 === undefined) return '';
    const y = 30 + ((e.tick - minT) / span) * (h - 46);
    const col = e.kind === 'blocked' || e.kind === 'dropped' ? '#ef4444' : '#38bdf8';
    return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y + 4}" stroke="${col}" stroke-width="1.3" opacity="0.75"/>`;
  }).join('');

  el('sequenceContainer').innerHTML = `
    <svg viewBox="0 0 ${w} ${h}">
      ${nodes.map((n) => `<line x1="${pos.get(n.id)}" y1="22" x2="${pos.get(n.id)}" y2="${h - 10}" stroke="#334155" stroke-dasharray="3 3"/><text x="${pos.get(n.id)}" y="14" text-anchor="middle" fill="#cbd5e1" font-size="11" font-family="ui-monospace, monospace">${n.id}</text>`).join('')}
      ${arrows}
    </svg>
  `;
}

init();
