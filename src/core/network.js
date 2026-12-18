/**
 * Virtual asynchronous network fabric with directional link policies,
 * partition groups, latency jitter, packet loss, duplication, and reordering.
 */
export class VirtualNetwork {
  /**
   * @param {object} options
   * @param {string[]} options.nodes
   * @param {import('./rng.js').SeededRNG} options.rng
   * @param {import('./event-log.js').EventLog} options.eventLog
   * @param {object} [options.defaults]
   */
  constructor({ nodes, rng, eventLog, defaults = {} }) {
    this.nodes = [...nodes];
    this.rng = rng;
    this.eventLog = eventLog;
    this.defaults = {
      latencyMin: defaults.latencyMin ?? 2,
      latencyMax: defaults.latencyMax ?? 6,
      dropRate: defaults.dropRate ?? 0,
      dupRate: defaults.dupRate ?? 0,
      reorderChance: defaults.reorderChance ?? 0,
    };

    /** @type {Map<string, object>} key: `${from}->${to}` */
    this.links = new Map();
    /** @type {Array<object>} */
    this.inFlight = [];
    /** @type {number} */
    this.nextPacketId = 1;
    /** @type {Array<Set<string>>} */
    this.partitionGroups = [];
    /** @type {{sent: number, delivered: number, dropped: number, blocked: number, duplicated: number, reordered: number}} */
    this.stats = {
      sent: 0,
      delivered: 0,
      dropped: 0,
      blocked: 0,
      duplicated: 0,
      reordered: 0,
    };

    this._initLinks();
  }

  _linkKey(from, to) {
    return `${from}->${to}`;
  }

  _initLinks() {
    this.links.clear();
    for (const a of this.nodes) {
      for (const b of this.nodes) {
        if (a === b) continue;
        this.links.set(this._linkKey(a, b), {
          from: a,
          to: b,
          latencyMin: this.defaults.latencyMin,
          latencyMax: this.defaults.latencyMax,
          dropRate: this.defaults.dropRate,
          dupRate: this.defaults.dupRate,
          reorderChance: this.defaults.reorderChance,
          partitioned: false,
        });
      }
    }
  }

  /**
   * Updates directional link policy (or bidirectional if symmetric=true).
   */
  setLinkPolicy(from, to, policy, symmetric = false) {
    const apply = (a, b) => {
      const link = this.links.get(this._linkKey(a, b));
      if (!link) return;
      if (typeof policy.latencyMin === 'number') link.latencyMin = Math.max(1, policy.latencyMin);
      if (typeof policy.latencyMax === 'number') link.latencyMax = Math.max(link.latencyMin, policy.latencyMax);
      if (typeof policy.dropRate === 'number') link.dropRate = Math.min(1, Math.max(0, policy.dropRate));
      if (typeof policy.dupRate === 'number') link.dupRate = Math.min(1, Math.max(0, policy.dupRate));
      if (typeof policy.reorderChance === 'number') link.reorderChance = Math.min(1, Math.max(0, policy.reorderChance));
      if (typeof policy.partitioned === 'boolean') link.partitioned = policy.partitioned;
    };
    apply(from, to);
    if (symmetric) apply(to, from);
  }

  /**
   * Applies a global fault profile across all links.
   */
  setGlobalPolicy(policy) {
    for (const link of this.links.values()) {
      if (typeof policy.latencyMin === 'number') link.latencyMin = Math.max(1, policy.latencyMin);
      if (typeof policy.latencyMax === 'number') link.latencyMax = Math.max(link.latencyMin, policy.latencyMax);
      if (typeof policy.dropRate === 'number') link.dropRate = Math.min(1, Math.max(0, policy.dropRate));
      if (typeof policy.dupRate === 'number') link.dupRate = Math.min(1, Math.max(0, policy.dupRate));
      if (typeof policy.reorderChance === 'number') link.reorderChance = Math.min(1, Math.max(0, policy.reorderChance));
    }
  }

  /**
   * Partitions the network into isolated groups. Nodes in different groups cannot communicate.
   * @param {string[][]} groups
   * @param {number} tick
   */
  applyPartition(groups, tick) {
    this.partitionGroups = groups.map((g) => new Set(g));
    for (const link of this.links.values()) {
      const fromGroup = this.partitionGroups.findIndex((g) => g.has(link.from));
      const toGroup = this.partitionGroups.findIndex((g) => g.has(link.to));
      link.partitioned = fromGroup !== -1 && toGroup !== -1 && fromGroup !== toGroup;
    }
    this.eventLog.record({
      tick,
      category: 'network',
      kind: 'partition',
      summary: `Partition applied: ${groups.map((g) => `[${g.join(',')}]`).join(' | ')}`,
      data: { groups },
    });
  }

  /**
   * Heals all partitions and clears link-level partitioned flags.
   * @param {number} tick
   */
  healAll(tick) {
    this.partitionGroups = [];
    for (const link of this.links.values()) {
      link.partitioned = false;
    }
    this.eventLog.record({
      tick,
      category: 'network',
      kind: 'heal',
      summary: 'All network partitions healed',
    });
  }

  /**
   * Returns true if two nodes can currently reach each other.
   */
  canReach(from, to) {
    if (from === to) return true;
    const link = this.links.get(this._linkKey(from, to));
    return Boolean(link && !link.partitioned);
  }

  /**
   * Sends a message into the virtual network.
   * @param {object} msg
   * @param {number} tick
   * @param {string} msg.from
   * @param {string} msg.to
   * @param {string} msg.type
   * @param {object} [msg.payload]
   */
  send(tick, { from, to, type, payload = {} }) {
    const link = this.links.get(this._linkKey(from, to));
    this.stats.sent += 1;

    if (!link) {
      return null;
    }

    if (link.partitioned) {
      this.stats.blocked += 1;
      const blockedPacket = {
        id: this.nextPacketId++,
        from,
        to,
        type,
        payload,
        sentTick: tick,
        deliverTick: tick + 1,
        status: 'blocked',
      };
      this.eventLog.record({
        tick,
        category: 'rpc',
        kind: 'blocked',
        from,
        to,
        summary: `${type} blocked by partition (${from} -> ${to})`,
        data: { packetId: blockedPacket.id, type, payload },
      });
      return blockedPacket;
    }

    if (this.rng.chance(link.dropRate)) {
      this.stats.dropped += 1;
      const droppedPacket = {
        id: this.nextPacketId++,
        from,
        to,
        type,
        payload,
        sentTick: tick,
        deliverTick: tick + 1,
        status: 'dropped',
      };
      this.eventLog.record({
        tick,
        category: 'rpc',
        kind: 'dropped',
        from,
        to,
        summary: `${type} dropped on link (${from} -> ${to})`,
        data: { packetId: droppedPacket.id, type, payload },
      });
      return droppedPacket;
    }

    let latency = this.rng.int(link.latencyMin, link.latencyMax);
    let reordered = false;
    if (this.rng.chance(link.reorderChance)) {
      latency += this.rng.int(3, 8);
      reordered = true;
      this.stats.reordered += 1;
    }

    const packet = {
      id: this.nextPacketId++,
      from,
      to,
      type,
      payload,
      sentTick: tick,
      deliverTick: tick + latency,
      status: 'in_flight',
      reordered,
    };
    this.inFlight.push(packet);

    this.eventLog.record({
      tick,
      category: 'rpc',
      kind: 'send',
      from,
      to,
      summary: `${type} ${from} -> ${to} (eta +${latency}t${reordered ? ', reordered' : ''})`,
      data: { packetId: packet.id, type, deliverTick: packet.deliverTick, payload },
    });

    if (this.rng.chance(link.dupRate)) {
      this.stats.duplicated += 1;
      const dupLatency = latency + this.rng.int(1, 5);
      const dup = {
        ...packet,
        id: this.nextPacketId++,
        deliverTick: tick + dupLatency,
        duplicated: true,
      };
      this.inFlight.push(dup);
    }

    return packet;
  }

  /**
   * Releases all packets scheduled to arrive at or before `tick`.
   * Packets targeting partitioned links at delivery time are blocked.
   * @param {number} tick
   * @returns {Array<object>}
   */
  drainDue(tick) {
    const due = [];
    const remaining = [];
    for (const pkt of this.inFlight) {
      if (pkt.deliverTick <= tick) {
        const link = this.links.get(this._linkKey(pkt.from, pkt.to));
        if (link && link.partitioned) {
          this.stats.blocked += 1;
          pkt.status = 'blocked';
          this.eventLog.record({
            tick,
            category: 'rpc',
            kind: 'blocked',
            from: pkt.from,
            to: pkt.to,
            summary: `${pkt.type} dropped mid-flight by partition (${pkt.from} -> ${pkt.to})`,
            data: { packetId: pkt.id, type: pkt.type },
          });
        } else {
          this.stats.delivered += 1;
          pkt.status = 'delivered';
          due.push(pkt);
        }
      } else {
        remaining.push(pkt);
      }
    }
    this.inFlight = remaining;
    return due;
  }

  /**
   * Returns a UI-friendly snapshot of network state.
   */
  getSnapshot() {
    return {
      partitionGroups: this.partitionGroups.map((g) => [...g]),
      links: [...this.links.values()].map((l) => ({ ...l })),
      inFlight: this.inFlight.map((p) => ({
        id: p.id,
        from: p.from,
        to: p.to,
        type: p.type,
        sentTick: p.sentTick,
        deliverTick: p.deliverTick,
        reordered: Boolean(p.reordered),
        duplicated: Boolean(p.duplicated),
      })),
      stats: { ...this.stats },
    };
  }
}
