/**
 * Structured event log for simulation tracing, Lamport space-time diagrams,
 * invariant failure diagnostics, and deterministic audit exports.
 */
export class EventLog {
  /**
   * @param {number} maxEntries
   */
  constructor(maxEntries = 10000) {
    this.maxEntries = maxEntries;
    this.seq = 0;
    this.entries = [];
  }

  /**
   * Records a structured event.
   * @param {object} event
   * @param {number} event.tick
   * @param {string} event.category - 'rpc' | 'node' | 'network' | 'client' | 'chaos' | 'invariant' | 'metric'
   * @param {string} event.kind
   * @param {string} [event.from]
   * @param {string} [event.to]
   * @param {string} [event.node]
   * @param {string} [event.summary]
   * @param {object} [event.data]
   */
  record(event) {
    const entry = {
      id: ++this.seq,
      tick: event.tick,
      category: event.category,
      kind: event.kind,
      from: event.from ?? null,
      to: event.to ?? null,
      node: event.node ?? null,
      summary: event.summary ?? '',
      data: event.data ?? null,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return entry;
  }

  /**
   * Returns entries filtered by optional criteria.
   * @param {object} [filter]
   * @param {string} [filter.category]
   * @param {string} [filter.node]
   * @param {number} [filter.fromTick]
   * @param {number} [filter.toTick]
   * @param {number} [filter.limit]
   */
  query(filter = {}) {
    let result = this.entries;
    if (filter.category) {
      result = result.filter((e) => e.category === filter.category);
    }
    if (filter.node) {
      result = result.filter(
        (e) => e.node === filter.node || e.from === filter.node || e.to === filter.node
      );
    }
    if (typeof filter.fromTick === 'number') {
      result = result.filter((e) => e.tick >= filter.fromTick);
    }
    if (typeof filter.toTick === 'number') {
      result = result.filter((e) => e.tick <= filter.toTick);
    }
    if (typeof filter.limit === 'number' && result.length > filter.limit) {
      result = result.slice(result.length - filter.limit);
    }
    return result;
  }

  /**
   * Clears all entries.
   */
  clear() {
    this.seq = 0;
    this.entries = [];
  }
}
