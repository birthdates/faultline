/**
 * Pure-Node standalone SVG visual renderer for Faultline.
 * Generates publication-grade dark-mode diagrams for:
 *  - Raft Lamport space-time sequence diagrams
 *  - Consistent Hashing Quorum Ring topologies
 *  - Resilience Retry-Storm vs Circuit Breaker comparison charts
 */
function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderScenarioSVG(snap) {
  if (snap.cluster.protocol === 'ring') {
    return renderRingSVG(snap);
  }
  if (snap.cluster.protocol === 'resilience') {
    return renderResilienceSVG(snap);
  }
  return renderRaftSequenceSVG(snap);
}

function renderRaftSequenceSVG(snap) {
  const width = 960;
  const height = 500;
  const nodes = snap.cluster.nodes;
  const colStart = 120;
  const colEnd = 860;
  const colStep = (colEnd - colStart) / Math.max(1, nodes.length - 1);
  const topY = 98;
  const bottomY = 420;
  const maxTick = Math.max(1, snap.tick);

  const nodeX = new Map(nodes.map((n, i) => [n.id, colStart + i * colStep]));
  const yForTick = (t) => topY + (t / maxTick) * (bottomY - topY);

  const rpcColors = {
    RequestVote: '#f59e0b',
    VoteResponse: '#38bdf8',
    AppendEntries: '#10b981',
    AppendResponse: '#34d399',
    Heartbeat: '#475569',
  };

  // Sample interesting RPC events so the diagram is crisp and readable
  const rpcEvents = snap.events.filter((e) => e.category === 'rpc').slice(-90);
  const arrows = [];
  for (const e of rpcEvents) {
    const x1 = nodeX.get(e.from);
    const x2 = nodeX.get(e.to);
    if (x1 === undefined || x2 === undefined) continue;
    const type = e.data?.type ?? 'Heartbeat';
    if (type === 'Heartbeat' && e.kind !== 'blocked' && e.kind !== 'dropped') continue;
    const y1 = yForTick(e.tick);
    const eta = e.data?.deliverTick ? Math.min(maxTick, e.data.deliverTick) : Math.min(maxTick, e.tick + 4);
    const y2 = Math.min(bottomY, yForTick(eta));
    const col = e.kind === 'blocked' ? '#ef4444' : e.kind === 'dropped' ? '#fb7185' : (rpcColors[type] ?? '#64748b');
    const dash = e.kind === 'blocked' || e.kind === 'dropped' ? 'stroke-dasharray="4 4"' : '';
    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    if (e.kind === 'blocked' || e.kind === 'dropped') {
      arrows.push(`<line x1="${x1}" y1="${y1}" x2="${midX}" y2="${midY}" stroke="${col}" stroke-width="1.4" ${dash} opacity="0.85"/>`);
      arrows.push(`<circle cx="${midX}" cy="${midY}" r="3.5" fill="${col}"/>`);
    } else {
      arrows.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="1.5" opacity="0.88" marker-end="url(#arrow)"/>`);
    }
  }

  // Highlight network partition bands
  const bands = [];
  let partStart = null;
  for (const e of snap.events) {
    if (e.kind === 'partition' && partStart === null) partStart = e.tick;
    if (e.kind === 'heal' && partStart !== null) {
      const y1 = yForTick(partStart);
      const y2 = yForTick(e.tick);
      bands.push(`<rect x="70" y="${y1}" width="830" height="${Math.max(8, y2 - y1)}" rx="6" fill="#ef4444" fill-opacity="0.09" stroke="#ef4444" stroke-opacity="0.35" stroke-dasharray="5 5"/>`);
      bands.push(`<text x="82" y="${y1 + 15}" fill="#f87171" font-size="11" font-family="ui-monospace, monospace">NETWORK PARTITION (t=${partStart} → t=${e.tick})</text>`);
      partStart = null;
    }
  }

  const lifelines = nodes.map((n) => {
    const x = nodeX.get(n.id);
    const badgeColor = n.role === 'leader' ? '#10b981' : n.status === 'crashed' ? '#ef4444' : '#38bdf8';
    return `
      <line x1="${x}" y1="${topY}" x2="${x}" y2="${bottomY}" stroke="#334155" stroke-width="1.5" stroke-dasharray="3 4"/>
      <rect x="${x - 38}" y="58" width="76" height="32" rx="8" fill="#0f172a" stroke="${badgeColor}" stroke-width="1.8"/>
      <text x="${x}" y="78" text-anchor="middle" fill="#e2e8f0" font-size="12" font-weight="600" font-family="ui-monospace, monospace">${esc(n.id)} · T${n.currentTerm}</text>
      <text x="${x}" y="${bottomY + 20}" text-anchor="middle" fill="#94a3b8" font-size="10.5" font-family="ui-monospace, monospace">commit=${n.commitIndex}</text>
    `;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8"/>
    </marker>
  </defs>
  <rect width="${width}" height="${height}" rx="14" fill="url(#bg)"/>
  <text x="32" y="34" fill="#f8fafc" font-size="17" font-weight="700" font-family="system-ui, -apple-system, sans-serif">Faultline · ${esc(snap.scenario.name)}</text>
  <text x="928" y="34" text-anchor="end" fill="#10b981" font-size="12" font-weight="600" font-family="ui-monospace, monospace">${snap.invariants.allPassed ? '✔ INVARIANTS PASS' : '✘ VIOLATION'} · seed=${snap.seed} · t=${snap.tick}</text>
  ${bands.join('\n  ')}
  ${lifelines}
  ${arrows.join('\n  ')}
  <g transform="translate(32, 468)" font-size="11" font-family="ui-monospace, monospace" fill="#94a3b8">
    <circle cx="6" cy="-4" r="4" fill="#f59e0b"/><text x="16" y="0">RequestVote</text>
    <circle cx="122" cy="-4" r="4" fill="#38bdf8"/><text x="132" y="0">VoteResponse</text>
    <circle cx="244" cy="-4" r="4" fill="#10b981"/><text x="254" y="0">AppendEntries</text>
    <circle cx="372" cy="-4" r="4" fill="#ef4444"/><text x="382" y="0">Blocked / Dropped</text>
    <text x="896" y="0" text-anchor="end" fill="#64748b">Committed: ${snap.cluster.metrics.committedWrites}/${snap.cluster.metrics.submittedWrites} · Sent: ${snap.network.stats.sent}</text>
  </g>
</svg>`;
}

function renderRingSVG(snap) {
  const width = 960;
  const height = 480;
  const cx = 310;
  const cy = 248;
  const r = 152;
  const palette = ['#38bdf8', '#10b981', '#a78bfa', '#f59e0b', '#fb7185', '#22d3ee'];
  const nodeColor = new Map(snap.cluster.nodes.map((n, i) => [n.id, palette[i % palette.length]]));

  const tokens = snap.cluster.ringTokens.map((t) => {
    const rad = ((t.angle - 90) * Math.PI) / 180;
    const x = cx + r * Math.cos(rad);
    const y = cy + r * Math.sin(rad);
    const col = nodeColor.get(t.nodeId);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${col}" opacity="0.9"/>`;
  }).join('');

  const nodeCards = snap.cluster.nodes.map((n, i) => {
    const y = 92 + i * 54;
    const col = nodeColor.get(n.id);
    return `
      <rect x="570" y="${y}" width="346" height="44" rx="9" fill="#0f172a" stroke="${col}" stroke-opacity="0.65" stroke-width="1.3"/>
      <circle cx="592" cy="${y + 22}" r="6" fill="${col}"/>
      <text x="610" y="${y + 26}" fill="#f1f5f9" font-size="13" font-weight="600" font-family="ui-monospace, monospace">${esc(n.id)}</text>
      <text x="720" y="${y + 26}" fill="#94a3b8" font-size="12" font-family="ui-monospace, monospace">keys=${n.keyCount}  hints=${n.stats.hintsStored}  repairs=${n.stats.repairsApplied}</text>
    `;
  }).join('');

  const m = snap.cluster.metrics;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" rx="14" fill="#0b1120"/>
  <text x="32" y="34" fill="#f8fafc" font-size="17" font-weight="700" font-family="system-ui, -apple-system, sans-serif">Faultline · ${esc(snap.scenario.name)}</text>
  <text x="928" y="34" text-anchor="end" fill="#10b981" font-size="12" font-weight="600" font-family="ui-monospace, monospace">N=${snap.cluster.config.replicationFactor} W=${snap.cluster.config.writeQuorum} R=${snap.cluster.config.readQuorum} · R+W&gt;N</text>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1e293b" stroke-width="16"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#334155" stroke-width="1.5" stroke-dasharray="4 4"/>
  ${tokens}
  <text x="${cx}" y="${cy - 8}" text-anchor="middle" fill="#f8fafc" font-size="22" font-weight="700" font-family="ui-monospace, monospace">${m.totalKeys} Keys</text>
  <text x="${cx}" y="${cy + 18}" text-anchor="middle" fill="#94a3b8" font-size="12" font-family="ui-monospace, monospace">${snap.cluster.ringTokens.length} Virtual Nodes</text>
  <text x="${cx}" y="${cy + 38}" text-anchor="middle" fill="#10b981" font-size="11.5" font-family="ui-monospace, monospace">Hints: ${m.hintsDelivered} · Repairs: ${m.readRepairs}</text>
  ${nodeCards}
  <text x="32" y="452" fill="#64748b" font-size="11.5" font-family="ui-monospace, monospace">Writes OK: ${m.writesOk}  ·  Reads OK: ${m.readsOk}  ·  Stale Reads: ${m.staleReads}  ·  Seed: ${snap.seed}</text>
</svg>`;
}

function renderResilienceSVG(snap) {
  const width = 960;
  const height = 460;
  const hist = snap.cluster.history;
  const chartX = 64;
  const chartY = 82;
  const chartW = 840;
  const chartH = 290;
  const maxVal = Math.max(10, ...hist.map((h) => Math.max(h.naiveLoad, h.incoming + h.retries)));

  const toPath = (key) => {
    if (hist.length < 2) return '';
    return hist
      .map((h, i) => {
        const x = chartX + (i / (hist.length - 1)) * chartW;
        const y = chartY + chartH - (h[key] / maxVal) * chartH;
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const protectedPath = hist
    .map((h, i) => {
      const x = chartX + (i / Math.max(1, hist.length - 1)) * chartW;
      const y = chartY + chartH - ((h.ok + h.retries) / maxVal) * chartH;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const m = snap.cluster.metrics;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" rx="14" fill="#0b1120"/>
  <text x="32" y="34" fill="#f8fafc" font-size="17" font-weight="700" font-family="system-ui, -apple-system, sans-serif">Faultline · ${esc(snap.scenario.name)}</text>
  <text x="928" y="34" text-anchor="end" fill="#38bdf8" font-size="12" font-weight="600" font-family="ui-monospace, monospace">Protected ${m.amplificationProtected}x amp vs Naive ${m.amplificationNaive}x amp</text>
  <rect x="${chartX}" y="${chartY}" width="${chartW}" height="${chartH}" rx="8" fill="#0f172a" stroke="#1e293b"/>
  <path d="${toPath('naiveLoad')}" fill="none" stroke="#ef4444" stroke-width="2.2" opacity="0.9"/>
  <path d="${protectedPath}" fill="none" stroke="#10b981" stroke-width="2.2" opacity="0.95"/>
  <path d="${toPath('shed')}" fill="none" stroke="#38bdf8" stroke-width="1.6" stroke-dasharray="4 4" opacity="0.85"/>
  <g transform="translate(64, 415)" font-size="12" font-family="ui-monospace, monospace" fill="#cbd5e1">
    <line x1="0" y1="-4" x2="22" y2="-4" stroke="#ef4444" stroke-width="2.4"/><text x="30" y="0">Naive Fixed-Retry Load (${m.naiveRetries} retries)</text>
    <line x1="340" y1="-4" x2="362" y2="-4" stroke="#10b981" stroke-width="2.4"/><text x="370" y="0">Circuit Breaker + Jitter (${m.retries} retries)</text>
    <line x1="690" y1="-4" x2="712" y2="-4" stroke="#38bdf8" stroke-width="2" stroke-dasharray="4 4"/><text x="720" y="0">Fast-Shed Load (${m.shedCircuitOpen})</text>
  </g>
</svg>`;
}
