import test from 'node:test';
import assert from 'node:assert/strict';
import { FaultlineEngine, fuzzScenario } from '../src/core/engine.js';
import { getPreset } from '../src/scenarios/presets.js';

test('Raft elects a leader and commits client writes with all invariants passing', () => {
  const engine = new FaultlineEngine(getPreset('split-brain'), 42);
  const snap = engine.run(240);
  assert.equal(snap.invariants.allPassed, true);
  assert.ok(snap.cluster.leaderCount <= 1);
  assert.ok(Object.keys(snap.cluster.currentLeaders).length <= 1);
  assert.ok(snap.cluster.maxTerm >= 1);
  assert.ok(snap.cluster.metrics.committedWrites >= 4);
  assert.equal(snap.cluster.metrics.electionConflicts, 0);
  assert.equal(snap.cluster.metrics.commitConflicts, 0);
});

test('Raft simulation is bit-exact deterministic for the same seed', () => {
  const preset = getPreset('chaos-storm');
  const a = new FaultlineEngine(preset, 12345).run(180);
  const b = new FaultlineEngine(preset, 12345).run(180);
  assert.deepEqual(a.network.stats, b.network.stats);
  assert.deepEqual(a.cluster.metrics, b.cluster.metrics);
  assert.equal(a.cluster.maxTerm, b.cluster.maxTerm);
});

test('Raft GC pause scenario drains queued RPCs safely and holds invariants', () => {
  const snap = new FaultlineEngine(getPreset('gc-pause'), 77).run(240);
  assert.equal(snap.invariants.allPassed, true);
  assert.ok(snap.cluster.metrics.committedWrites >= 3);
});

test('Raft rolling restart maintains durability across sequential crashes', () => {
  const snap = new FaultlineEngine(getPreset('rolling-restart'), 19).run(260);
  assert.equal(snap.invariants.allPassed, true);
  assert.ok(snap.cluster.metrics.committedWrites >= 3);
});

test('Raft chaos fuzzer passes all safety invariants across 20 seeds', () => {
  const report = fuzzScenario(getPreset('chaos-storm'), { runs: 20, ticks: 180, baseSeed: 1 });
  assert.equal(report.failedRuns, 0);
  assert.equal(report.passRate, 100);
});
