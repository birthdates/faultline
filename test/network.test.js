import test from 'node:test';
import assert from 'node:assert/strict';
import { SeededRNG } from '../src/core/rng.js';
import { EventLog } from '../src/core/event-log.js';
import { VirtualNetwork } from '../src/core/network.js';

test('VirtualNetwork blocks packets across partition boundaries and delivers after heal', () => {
  const rng = new SeededRNG(42);
  const log = new EventLog();
  const net = new VirtualNetwork({ nodes: ['n1', 'n2', 'n3'], rng, eventLog: log });

  net.applyPartition([['n1'], ['n2', 'n3']], 1);
  assert.equal(net.canReach('n1', 'n2'), false);
  assert.equal(net.canReach('n2', 'n3'), true);

  const blocked = net.send(1, { from: 'n1', to: 'n2', type: 'Ping' });
  assert.equal(blocked.status, 'blocked');
  assert.equal(net.stats.blocked, 1);

  net.healAll(5);
  assert.equal(net.canReach('n1', 'n2'), true);
  net.send(5, { from: 'n1', to: 'n2', type: 'Ping' });
  const due = net.drainDue(20);
  assert.equal(due.length, 1);
  assert.equal(due[0].type, 'Ping');
});

test('VirtualNetwork drops packets deterministically when dropRate is 1', () => {
  const rng = new SeededRNG(10);
  const log = new EventLog();
  const net = new VirtualNetwork({ nodes: ['a', 'b'], rng, eventLog: log, defaults: { dropRate: 1 } });
  const pkt = net.send(1, { from: 'a', to: 'b', type: 'RequestVote' });
  assert.equal(pkt.status, 'dropped');
  assert.equal(net.stats.dropped, 1);
  assert.equal(net.drainDue(50).length, 0);
});
