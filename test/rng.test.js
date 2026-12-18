import test from 'node:test';
import assert from 'node:assert/strict';
import { SeededRNG } from '../src/core/rng.js';

test('SeededRNG produces identical sequences for identical numeric seeds', () => {
  const a = new SeededRNG(1337);
  const b = new SeededRNG(1337);
  for (let i = 0; i < 50; i += 1) {
    assert.equal(a.next(), b.next());
  }
});

test('SeededRNG supports string seeds deterministically', () => {
  const a = new SeededRNG('faultline-chaos');
  const b = new SeededRNG('faultline-chaos');
  const c = new SeededRNG('other-seed');
  assert.equal(a.int(0, 10000), b.int(0, 10000));
  assert.notEqual(a.initialSeed, c.initialSeed);
});

test('SeededRNG snapshot and restore resume exact stream', () => {
  const rng = new SeededRNG(99);
  rng.next();
  rng.next();
  const snap = rng.snapshot();
  const expected = [rng.next(), rng.next(), rng.next()];
  rng.restore(snap);
  assert.deepEqual([rng.next(), rng.next(), rng.next()], expected);
});

test('SeededRNG int/chance respect boundaries', () => {
  const rng = new SeededRNG(7);
  for (let i = 0; i < 100; i += 1) {
    const v = rng.int(5, 10);
    assert.ok(v >= 5 && v <= 10);
  }
  assert.equal(rng.chance(0), false);
  assert.equal(rng.chance(1), true);
});
