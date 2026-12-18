/**
 * Consistent Hashing & Dynamo-Style Quorum Replication Ring.
 * Features:
 *  - Deterministic FNV-1a virtual node placement across [0, 360) ring space
 *  - Tunable (N, W, R) quorum reads and writes
 *  - Sloppy quorum with hinted handoff during partitions / crashes
 *  - Read repair and version-vector / Lamport timestamp reconciliation
 */
function hashToAngle(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967296) * 360;
}

export class QuorumRing {
  /**
   * @param {object} options
   * @param {string[]} options.nodes
   * @param {import('../core/network.js').VirtualNetwork} options.network
   * @param {import('../core/rng.js').SeededRNG} options.rng
   * @param {import('../core/event-log.js').EventLog} options.eventLog
   * @param {object} [options.config]
   */
  constructor({ nodes, network, rng, eventLog, config = {} }) {
    this.protocol = 'ring';
    this.nodeIds = [...nodes];
    this.network = network;
    this.rng = rng;
    this.eventLog = eventLog;
    this.config = {
      replicationFactor: config.replicationFactor ?? 3,
      writeQuorum: config.writeQuorum ?? 2,
      readQuorum: config.readQuorum ?? 2,
      virtualNodes: config.virtualNodes ?? 6,
      sloppyQuorum: config.sloppyQuorum ?? true,
    };

    /** @type {Map<string, object>} */
    this.nodes = new Map();
    /** @type {Array<{angle: number, nodeId: string, vnode: number}>} */
    this.ringTokens = [];
    /** @type {Array<object>} */
    this.operations = [];
    /** @type {Map<string, {value: string, version: number, tick: number}>} */
    this.latestWrites = new Map();
    this.nextOpId = 1;
    this.staleReads = 0;
    this.readRepairs = 0;
    this.hintsDelivered = 0;
    this.history = [];

    for (const id of this.nodeIds) {
      this.nodes.set(id, {
        id,
        status: 'up',
        store: new Map(), // key -> {value, version, tick}
        hints: [], // [{targetId, key, value, version, tick}]
        stats: { writes: 0, reads: 0, hintsStored: 0, repairsApplied: 0 },
      });
      for (let v = 0; v < this.config.virtualNodes; v += 1) {
        this.ringTokens.push({
          angle: hashToAngle(`${id}#vn${v}`),
          nodeId: id,
          vnode: v,
        });
      }
    }
    this.ringTokens.sort((a, b) => a.angle - b.angle);
  }

  _preferenceList(key, includeDown = false) {
    const angle = hashToAngle(key);
    const startIdx = this.ringTokens.findIndex((t) => t.angle >= angle);
    const idx0 = startIdx === -1 ? 0 : startIdx;
    const result = [];
    const seen = new Set();
    for (let i = 0; i < this.ringTokens.length; i += 1) {
      const token = this.ringTokens[(idx0 + i) % this.ringTokens.length];
      if (seen.has(token.nodeId)) continue;
      const node = this.nodes.get(token.nodeId);
      if (!includeDown && node.status !== 'up') continue;
      seen.add(token.nodeId);
      result.push(token.nodeId);
    }
    return result;
  }

  _isReachable(from, to) {
    const dest = this.nodes.get(to);
    return dest && dest.status === 'up' && this.network.canReach(from, to);
  }

  step(tick, incomingPackets) {
    for (const pkt of incomingPackets) {
      const node = this.nodes.get(pkt.to);
      if (!node || node.status !== 'up') continue;
      if (pkt.type === 'HintHandoff') {
        const { key, value, version, origTick } = pkt.payload;
        const cur = node.store.get(key);
        if (!cur || version > cur.version) {
          node.store.set(key, { value, version, tick: origTick });
          this.hintsDelivered += 1;
          node.stats.repairsApplied += 1;
        }
      } else if (pkt.type === 'ReadRepair') {
        const { key, value, version, origTick } = pkt.payload;
        const cur = node.store.get(key);
        if (!cur || version > cur.version) {
          node.store.set(key, { value, version, tick: origTick });
          this.readRepairs += 1;
          node.stats.repairsApplied += 1;
        }
      }
    }

    // Attempt hinted handoff delivery periodically
    if (tick % 6 === 0) {
      for (const node of this.nodes.values()) {
        if (node.status !== 'up' || node.hints.length === 0) continue;
        const remaining = [];
        for (const hint of node.hints) {
          if (this._isReachable(node.id, hint.targetId)) {
            this.network.send(tick, {
              from: node.id,
              to: hint.targetId,
              type: 'HintHandoff',
              payload: {
                key: hint.key,
                value: hint.value,
                version: hint.version,
                origTick: hint.tick,
              },
            });
          } else {
            remaining.push(hint);
          }
        }
        node.hints = remaining;
      }
    }

    const totalHints = [...this.nodes.values()].reduce((acc, n) => acc + n.hints.length, 0);
    const alive = [...this.nodes.values()].filter((n) => n.status === 'up').length;
    this.history.push({
      tick,
      alive,
      keys: this.latestWrites.size,
      hints: totalHints,
      staleReads: this.staleReads,
      repairs: this.readRepairs + this.hintsDelivered,
    });
    if (this.history.length > 1000) this.history.shift();
  }

  clientWrite(tick, rawCommand = null) {
    const key = rawCommand && rawCommand.includes('=')
      ? rawCommand.split('=')[0].trim()
      : `user:${this.rng.int(100, 120)}`;
    const value = rawCommand && rawCommand.includes('=')
      ? rawCommand.split('=').slice(1).join('=').trim()
      : `v${this.nextOpId}`;
    const prev = this.latestWrites.get(key);
    const version = (prev?.version ?? 0) + 1;

    const upNodes = [...this.nodes.values()].filter((n) => n.status === 'up');
    if (upNodes.length === 0) return { accepted: false, reason: 'cluster_down' };
    const coordinator = this.rng.pick(upNodes);
    const ideal = this._preferenceList(key, true).slice(0, this.config.replicationFactor);
    const candidates = this._preferenceList(key, false);

    let acks = 0;
    const storedOn = [];
    const hintedOn = [];

    for (const targetId of ideal) {
      if (this._isReachable(coordinator.id, targetId)) {
        const dest = this.nodes.get(targetId);
        dest.store.set(key, { value, version, tick });
        dest.stats.writes += 1;
        storedOn.push(targetId);
        acks += 1;
        this.network.send(tick, {
          from: coordinator.id,
          to: targetId,
          type: 'QuorumPut',
          payload: { key, value, version },
        });
      } else if (this.config.sloppyQuorum) {
        const fallback = candidates.find(
          (id) => !ideal.includes(id) && !hintedOn.includes(id) && this._isReachable(coordinator.id, id)
        );
        if (fallback) {
          const fbNode = this.nodes.get(fallback);
          fbNode.hints.push({ targetId, key, value, version, tick });
          fbNode.stats.hintsStored += 1;
          hintedOn.push(fallback);
          acks += 1;
          this.network.send(tick, {
            from: coordinator.id,
            to: fallback,
            type: 'SloppyHint',
            payload: { key, targetId, version },
          });
        }
      }
    }

    const ok = acks >= this.config.writeQuorum;
    if (ok) {
      this.latestWrites.set(key, { value, version, tick });
    }
    const op = {
      id: `op-${this.nextOpId++}`,
      kind: 'WRITE',
      tick,
      coordinator: coordinator.id,
      key,
      value,
      version,
      acks,
      required: this.config.writeQuorum,
      ok,
      storedOn,
      hintedOn,
    };
    this.operations.push(op);
    this.eventLog.record({
      tick,
      category: 'client',
      kind: ok ? 'quorum_write_ok' : 'quorum_write_fail',
      node: coordinator.id,
      summary: `PUT ${key}=${value} (v${version}) ${ok ? 'OK' : 'FAIL'} [${acks}/${this.config.writeQuorum} acks${hintedOn.length ? `, ${hintedOn.length} hinted` : ''}]`,
      data: op,
    });
    return { accepted: ok, op };
  }

  clientRead(tick, key = null) {
    const keys = [...this.latestWrites.keys()];
    if (keys.length === 0) return { ok: false, reason: 'empty' };
    const targetKey = key || this.rng.pick(keys);
    const expected = this.latestWrites.get(targetKey);
    const upNodes = [...this.nodes.values()].filter((n) => n.status === 'up');
    if (upNodes.length === 0) return { ok: false, reason: 'cluster_down' };
    const coordinator = this.rng.pick(upNodes);
    const ideal = this._preferenceList(targetKey, true).slice(0, this.config.replicationFactor);

    const responses = [];
    for (const replicaId of ideal) {
      if (this._isReachable(coordinator.id, replicaId)) {
        const dest = this.nodes.get(replicaId);
        dest.stats.reads += 1;
        responses.push({ replicaId, entry: dest.store.get(targetKey) ?? null });
        this.network.send(tick, {
          from: coordinator.id,
          to: replicaId,
          type: 'QuorumGet',
          payload: { key: targetKey },
        });
      }
    }

    const ok = responses.length >= this.config.readQuorum;
    let best = null;
    for (const r of responses) {
      if (r.entry && (!best || r.entry.version > best.version)) {
        best = r.entry;
      }
    }

    const stale = Boolean(ok && expected && (!best || best.version < expected.version));
    if (stale) this.staleReads += 1;

    // Trigger read repair for lagging replicas
    if (best) {
      for (const r of responses) {
        if (!r.entry || r.entry.version < best.version) {
          this.network.send(tick, {
            from: coordinator.id,
            to: r.replicaId,
            type: 'ReadRepair',
            payload: {
              key: targetKey,
              value: best.value,
              version: best.version,
              origTick: best.tick,
            },
          });
        }
      }
    }

    const op = {
      id: `op-${this.nextOpId++}`,
      kind: 'READ',
      tick,
      coordinator: coordinator.id,
      key: targetKey,
      value: best?.value ?? null,
      version: best?.version ?? 0,
      expectedVersion: expected?.version ?? 0,
      acks: responses.length,
      required: this.config.readQuorum,
      ok,
      stale,
    };
    this.operations.push(op);
    this.eventLog.record({
      tick,
      category: 'client',
      kind: stale ? 'stale_read' : ok ? 'quorum_read_ok' : 'quorum_read_fail',
      node: coordinator.id,
      summary: `GET ${targetKey} -> v${op.version} ${stale ? '(STALE!)' : ok ? 'OK' : 'FAIL'} [${responses.length}/${this.config.readQuorum}]`,
      data: op,
    });
    return { ok, stale, op };
  }

  crashNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.status = 'crashed';
    this.eventLog.record({ tick, category: 'node', kind: 'crash', node: nodeId, summary: `${nodeId} went OFFLINE` });
  }

  restartNode(tick, nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return;
    node.status = 'up';
    this.eventLog.record({ tick, category: 'node', kind: 'restart', node: nodeId, summary: `${nodeId} rejoined ring` });
  }

  pauseNode(tick, nodeId) { this.crashNode(tick, nodeId); }
  resumeNode(tick, nodeId) { this.restartNode(tick, nodeId); }
  setClockSkew() {}

  /** Computes how many keys are currently out of sync across their live ideal replicas. */
  countDivergentKeys() {
    let divergent = 0;
    for (const [key, expected] of this.latestWrites.entries()) {
      const ideal = this._preferenceList(key, true).slice(0, this.config.replicationFactor);
      for (const replicaId of ideal) {
        const node = this.nodes.get(replicaId);
        if (node.status !== 'up') continue;
        const entry = node.store.get(key);
        if (!entry || entry.version < expected.version) {
          divergent += 1;
          break;
        }
      }
    }
    return divergent;
  }

  getSnapshot() {
    return {
      protocol: 'ring',
      config: { ...this.config },
      ringTokens: this.ringTokens.map((t) => ({ ...t })),
      nodes: [...this.nodes.values()].map((n) => ({
        id: n.id,
        status: n.status,
        role: n.status === 'up' ? 'replica' : 'offline',
        keyCount: n.store.size,
        hintCount: n.hints.length,
        stats: { ...n.stats },
      })),
      operations: this.operations.slice(-40),
      metrics: {
        totalKeys: this.latestWrites.size,
        writesOk: this.operations.filter((o) => o.kind === 'WRITE' && o.ok).length,
        writesFail: this.operations.filter((o) => o.kind === 'WRITE' && !o.ok).length,
        readsOk: this.operations.filter((o) => o.kind === 'READ' && o.ok).length,
        staleReads: this.staleReads,
        readRepairs: this.readRepairs,
        hintsDelivered: this.hintsDelivered,
        pendingHints: [...this.nodes.values()].reduce((acc, n) => acc + n.hints.length, 0),
        divergentKeys: this.countDivergentKeys(),
        quorumIntersection: this.config.readQuorum + this.config.writeQuorum > this.config.replicationFactor,
      },
      history: this.history.slice(-180),
    };
  }
}
