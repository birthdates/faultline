import test from 'node:test';
import assert from 'node:assert/strict';
import { FaultlineEngine } from '../src/core/engine.js';
import { getPreset } from '../src/scenarios/presets.js';

test('Quorum Ring preserves R + W > N intersection and performs hinted handoff', () => {
  const snap = new FaultlineEngine(getPreset('quorum-ring'), 42).run(220);
  assert.equal(snap.invariants.allPassed, true);
  assert.equal(snap.cluster.metrics.quorumIntersection, true);
  assert.ok(snap.cluster.metrics.totalKeys >= 3);
  assert.ok(snap.cluster.metrics.writesOk >= 3);
});

test('Quorum Ring invariant checker flags weak quorum configuration (R + W <= N)', () => {
  const weak = structuredClone(getPreset('quorum-ring'));
  weak.config.writeQuorum = 1;
  weak.config.readQuorum = 1;
  const snap = new FaultlineEngine(weak, 42).run(30);
  assert.equal(snap.invariants.allPassed, false);
  const chk = snap.invariants.checks.find((c) => c.id === 'quorum_intersection');
  assert.equal(chk.passed, false);
});
