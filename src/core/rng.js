/**
 * Deterministic PRNG based on Mulberry32.
 * Guarantees bit-exact reproducible simulations for any given 32-bit seed.
 */
export class SeededRNG {
  /**
   * @param {number|string} seed
   */
  constructor(seed = 42) {
    this.initialSeed = SeededRNG.normalizeSeed(seed);
    this.state = this.initialSeed;
  }

  /**
   * Converts numeric or string seeds to a 32-bit unsigned integer.
   * @param {number|string} seed
   * @returns {number}
   */
  static normalizeSeed(seed) {
    if (typeof seed === 'number' && Number.isFinite(seed)) {
      return (Math.floor(seed) >>> 0) || 1;
    }
    const str = String(seed);
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0) || 1;
  }

  /**
   * Returns a uniformly distributed float in [0, 1).
   * @returns {number}
   */
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Returns an integer in [min, max] inclusive.
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  int(min, max) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi <= lo) return lo;
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /**
   * Returns a float in [min, max).
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  float(min, max) {
    return min + this.next() * (max - min);
  }

  /**
   * Returns true with the given probability in [0, 1].
   * @param {number} probability
   * @returns {boolean}
   */
  chance(probability) {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  /**
   * Picks a random element from a non-empty array.
   * @template T
   * @param {T[]} items
   * @returns {T}
   */
  pick(items) {
    return items[Math.floor(this.next() * items.length)];
  }

  /**
   * Resets the generator back to its initial seed.
   */
  reset() {
    this.state = this.initialSeed;
  }

  /**
   * Serializes the current PRNG state for snapshot/checkpoint support.
   * @returns {{initialSeed: number, state: number}}
   */
  snapshot() {
    return { initialSeed: this.initialSeed, state: this.state };
  }

  /**
   * Restores a previously captured snapshot.
   * @param {{initialSeed: number, state: number}} snap
   */
  restore(snap) {
    this.initialSeed = snap.initialSeed;
    this.state = snap.state;
  }
}
