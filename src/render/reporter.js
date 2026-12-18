/**
 * Terminal, JSON, and Markdown report formatters for Faultline CLI.
 */
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  blue: '\x1b[34m',
};

function color(enabled, code, text) {
  return enabled ? `${code}${text}${C.reset}` : text;
}

export function formatRunReport(snap, format = 'text', useColor = process.stdout.isTTY) {
  if (format === 'json') {
    return JSON.stringify(snap, null, 2);
  }
  if (format === 'markdown') {
    return formatMarkdown(snap);
  }

  const lines = [];
  const passBadge = snap.invariants.allPassed
    ? color(useColor, C.green + C.bold, '✔ ALL INVARIANTS PASSED')
    : color(useColor, C.red + C.bold, `✘ ${snap.invariants.failedCount} INVARIANT(S) VIOLATED`);

  lines.push(color(useColor, C.cyan + C.bold, '╔══════════════════════════════════════════════════════════════════╗'));
  lines.push(
    color(useColor, C.cyan + C.bold, '║') +
      `  FAULTLINE v1.0.0  ·  ${snap.scenario.name.slice(0, 40).padEnd(40)}  ` +
      color(useColor, C.cyan + C.bold, '║')
  );
  lines.push(color(useColor, C.cyan + C.bold, '╚══════════════════════════════════════════════════════════════════╝'));
  lines.push(
    `  Protocol: ${color(useColor, C.bold, snap.scenario.protocol.toUpperCase())}   ` +
      `Seed: ${color(useColor, C.bold, String(snap.seed))}   ` +
      `Ticks: ${color(useColor, C.bold, String(snap.tick))}   ` +
      `Status: ${passBadge}`
  );
  lines.push('');

  lines.push(color(useColor, C.bold, '  Network Fabric Telemetry'));
  const ns = snap.network.stats;
  lines.push(
    `    sent=${ns.sent}  delivered=${color(useColor, C.green, String(ns.delivered))}  ` +
      `dropped=${color(useColor, C.yellow, String(ns.dropped))}  ` +
      `blocked=${color(useColor, C.red, String(ns.blocked))}  ` +
      `dup=${ns.duplicated}  reordered=${ns.reordered}`
  );
  lines.push('');

  if (snap.cluster.protocol === 'raft') {
    lines.push(color(useColor, C.bold, '  Cluster Nodes (Raft)'));
    for (const n of snap.cluster.nodes) {
      const roleColor = n.role === 'leader' ? C.green : n.role === 'candidate' ? C.yellow : C.dim;
      const statusBadge =
        n.status === 'crashed'
          ? color(useColor, C.red, 'CRASHED')
          : n.status === 'paused'
            ? color(useColor, C.yellow, `GC-PAUSE(${n.pausedQueueDepth})`)
            : color(useColor, roleColor, n.role.toUpperCase().padEnd(9));
      lines.push(
        `    ${n.id.padEnd(4)} ${statusBadge.padEnd(18)} term=${String(n.currentTerm).padEnd(3)} ` +
          `commit=${String(n.commitIndex).padEnd(3)} log=${String(n.logLength).padEnd(3)} leader=${n.leaderId ?? '-'}`
      );
    }
    const m = snap.cluster.metrics;
    lines.push('');
    lines.push(
      `  Writes: committed=${color(useColor, C.green, String(m.committedWrites))}/${m.submittedWrites}  ` +
        `rejected=${m.rejectedWrites}  pending=${m.pendingWrites}  maxTerm=${snap.cluster.maxTerm}`
    );
  } else if (snap.cluster.protocol === 'ring') {
    const m = snap.cluster.metrics;
    lines.push(color(useColor, C.bold, '  Quorum Ring Summary'));
    lines.push(
      `    N=${snap.cluster.config.replicationFactor}  W=${snap.cluster.config.writeQuorum}  R=${snap.cluster.config.readQuorum}  ` +
        `keys=${m.totalKeys}  writesOk=${m.writesOk}  readsOk=${m.readsOk}  ` +
        `staleReads=${m.staleReads}  readRepairs=${m.readRepairs}  hintsDelivered=${m.hintsDelivered}`
    );
  } else {
    const m = snap.cluster.metrics;
    lines.push(color(useColor, C.bold, '  Resilience vs Naive Retry Comparison'));
    lines.push(
      `    Breaker: ${color(useColor, C.cyan, snap.cluster.breakerState)}  ` +
        `incoming=${m.incoming}  ok=${color(useColor, C.green, String(m.succeeded))}  ` +
        `shed(breaker)=${m.shedCircuitOpen}  shed(rate)=${m.shedRateLimit}`
    );
    lines.push(
      `    Protected retries=${color(useColor, C.green, String(m.retries))} (${m.amplificationProtected}x amp)  ` +
        `Naive retries=${color(useColor, C.red, String(m.naiveRetries))} (${m.amplificationNaive}x amp)  ` +
        `naiveQueueDrops=${m.naiveQueueDrops}`
    );
  }

  lines.push('');
  lines.push(color(useColor, C.bold, '  Formal Invariants'));
  for (const chk of snap.invariants.checks) {
    const mark = chk.passed ? color(useColor, C.green, '✔') : color(useColor, C.red, '✘');
    lines.push(`    ${mark} ${chk.name.padEnd(46)} ${color(useColor, C.dim, chk.lastMessage)}`);
  }

  const keyEvents = snap.events
    .filter((e) => e.category !== 'rpc')
    .slice(-10);
  if (keyEvents.length > 0) {
    lines.push('');
    lines.push(color(useColor, C.bold, '  Recent Key Events'));
    for (const e of keyEvents) {
      lines.push(`    ${color(useColor, C.dim, `[t=${String(e.tick).padStart(3)}]`)} ${e.summary}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function formatMarkdown(snap) {
  const rows = snap.invariants.checks
    .map((c) => `| ${c.passed ? 'PASS' : 'FAIL'} | ${c.name} | \`${c.lastMessage}\` |`)
    .join('\n');
  return [
    `## Faultline Report: ${snap.scenario.name}`,
    '',
    `- **Protocol:** \`${snap.scenario.protocol}\``,
    `- **Seed:** \`${snap.seed}\``,
    `- **Ticks:** \`${snap.tick}\``,
    `- **Result:** ${snap.invariants.allPassed ? '**PASS**' : '**FAIL**'} (${snap.invariants.passedCount}/${snap.invariants.totalCount} invariants)`,
    '',
    '| Status | Invariant | Details |',
    '| :--- | :--- | :--- |',
    rows,
    '',
  ].join('\n');
}

export function formatFuzzReport(report, format = 'text', useColor = process.stdout.isTTY) {
  if (format === 'json') return JSON.stringify(report, null, 2);
  const lines = [];
  const badge = report.failedRuns === 0
    ? color(useColor, C.green + C.bold, `✔ ${report.passedRuns}/${report.runs} PASSED (${report.passRate}%)`)
    : color(useColor, C.red + C.bold, `✘ ${report.failedRuns}/${report.runs} FAILED (${report.passRate}% pass)`);
  lines.push(color(useColor, C.cyan + C.bold, 'Faultline Property-Based Chaos Fuzzer'));
  lines.push(`  Scenario: ${report.scenarioId} (${report.protocol})   Ticks/run: ${report.ticks}   Result: ${badge}`);
  const failed = report.results.filter((r) => !r.passed).slice(0, 5);
  if (failed.length > 0) {
    lines.push('  Failing seeds:');
    for (const f of failed) {
      lines.push(`    - seed=${f.seed}: ${f.violations.map((v) => `${v.id}@t${v.firstViolationTick}`).join(', ')}`);
    }
  }
  return lines.join('\n');
}
