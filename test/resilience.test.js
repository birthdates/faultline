import test from 'node:test';
import assert from 'node:assert/strict';
import { FaultlineEngine } from '../src/core/engine.js';
import { getPreset } from '../src/scenarios/presets.js';

test('Resilience simulator sheds storm load and dramatically cuts retry amplification', () => {
  const snap = new FaultlineEngine(getPreset('retry-storm'), 42).run(220);
  assert.equal(snap.invariants.allPassed, true);
  assert.ok(snap.cluster.metrics.shedCircuitOpen > 0, 'Expected circuit breaker to shed traffic during outage');
  assert.ok(
    snap.cluster.metrics.retries < snap.cluster.metrics.naiveRetries,
    'Expected protected retries to be lower than naive fixed retries'
  );
  assert.ok(snap.cluster.queueDepth <= 70);
});
