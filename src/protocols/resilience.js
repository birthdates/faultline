/**
 * Microservice Resilience & Retry-Storm Simulator.
 * Compares:
 *  - Token Bucket rate limiter
 *  - Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN)
 *  - Fixed Retries vs Exponential Backoff + Full Jitter
 * under upstream latency spikes and partial outages.
 */
export class ResilienceCluster {
  /**
   * @param {object} options
   * @param {string[]} options.nodes
   * @param {import('../core/network.js').VirtualNetwork} options.network
   * @param {import('../core/rng.js').SeededRNG} options.rng
   * @param {import('../core/event-log.js').EventLog} options.eventLog
   * @param {object} [options.config]
   */
  constructor({ nodes, network, rng, eventLog, config = {} }) {
    this.protocol = 'resilience';
    this.nodeIds = [...nodes];
    this.network = network;
    this.rng = rng;
    this.eventLog = eventLog;
    this.config = {
      baseRps: config.baseRps ?? 6,
      failureThreshold: config.failureThreshold ?? 0.45,
      openCooldownTicks: config.openCooldownTicks ?? 18,
      halfOpenProbes: config.halfOpenProbes ?? 3,
      rateLimitCapacity: config.rateLimitCapacity ?? 18,
      rateLimitRefill: config.rateLimitRefill ?? 7,
      maxQueue: config.maxQueue ?? 80,
      upstreamCapacity: config.upstreamCapacity ?? 10,
      upstreamErrorRate: config.upstreamErrorRate ?? 0.04,
      strategy: config.strategy ?? 'breaker_jitter', // 'naive_retry' | 'breaker_jitter'
    };

    this.breakerState = 'CLOSED'; // CLOSED | OPEN | HALF_OPEN
    this.breakerOpenedAt = 0;
    this.halfOpenSuccesses = 0;
    this.tokens = this.config.rateLimitCapacity;
    this.upstreamErrorRate = this.config.upstreamErrorRate;
    this.spikeRemaining = 0;
    this.queueDepth = 0;
    this.retryQueue = []; // {dueTick, attempts}
    this.recentWindow = []; // boolean success history

    this.totals = {
      incoming: 0,
      succeeded: 0,
      failed: 0,
      retries: 0,
      shedRateLimit: 0,
      shedCircuitOpen: 0,
      queueDropped: 0,
    };

    this.naiveShadow = {
      retryQueue: [],
      queueDepth: 0,
      succeeded: 0,
      failed: 0,
      retries: 0,
      queueDropped: 0,
    };

    this.history = [];
    this.nodes = new Map();
    for (const id of this.nodeIds) {
      this.nodes.set(id, { id, status: 'up', role: 'service' });
    }
  }

  _recordOutcome(ok) {
    this.recentWindow.push(ok);
    if (this.recentWindow.length > 24) this.recentWindow.shift();
  }

  _failureRate() {
    if (this.recentWindow.length < 8) return 0;
    const fails = this.recentWindow.filter((ok) => !ok).length;
    return fails / this.recentWindow.length;
  }

  step(tick) {
    // Refill token bucket
    this.tokens = Math.min(this.config.rateLimitCapacity, this.tokens + this.config.rateLimitRefill);

    const incoming = this.config.baseRps + (this.spikeRemaining > 0 ? 12 : 0) + this.rng.int(-1, 2);
    if (this.spikeRemaining > 0) this.spikeRemaining -= 1;
    const batch = Math.max(0, incoming);
    this.totals.incoming += batch;

    // 1. Update circuit breaker state transitions
    if (this.breakerState === 'OPEN' && tick - this.breakerOpenedAt >= this.config.openCooldownTicks) {
      this.breakerState = 'HALF_OPEN';
      this.halfOpenSuccesses = 0;
      this.eventLog.record({
        tick,
        category: 'node',
        kind: 'breaker_half_open',
        node: this.nodeIds[0],
        summary: `Circuit breaker -> HALF_OPEN (allowing ${this.config.halfOpenProbes} probes)`,
      });
    }

    // 2. Collect due retries (protected path)
    const dueProtected = [];
    const keepProtected = [];
    for (const r of this.retryQueue) {
      if (r.dueTick <= tick) dueProtected.push(r);
      else keepProtected.push(r);
    }
    this.retryQueue = keepProtected;

    const newReqs = Array.from({ length: batch }, () => ({ attempts: 0 }));
    const candidates = [...newReqs, ...dueProtected];

    let processedThisTick = 0;
    let tickRetries = 0;
    let tickShed = 0;
    let tickErrors = 0;
    let tickOk = 0;

    for (const req of candidates) {
      if (this.breakerState === 'OPEN') {
        this.totals.shedCircuitOpen += 1;
        tickShed += 1;
        continue;
      }
      if (this.breakerState === 'HALF_OPEN' && processedThisTick >= this.config.halfOpenProbes) {
        this.totals.shedCircuitOpen += 1;
        tickShed += 1;
        continue;
      }
      if (this.tokens < 1) {
        this.totals.shedRateLimit += 1;
        tickShed += 1;
        continue;
      }
      this.tokens -= 1;
      processedThisTick += 1;

      const overloaded = processedThisTick > this.config.upstreamCapacity;
      const errProb = overloaded ? Math.min(0.95, this.upstreamErrorRate + 0.55) : this.upstreamErrorRate;
      const failed = this.rng.chance(errProb);
      this._recordOutcome(!failed);

      if (failed) {
        tickErrors += 1;
        this.totals.failed += 1;
        if (this.breakerState === 'HALF_OPEN') {
          this.breakerState = 'OPEN';
          this.breakerOpenedAt = tick;
          this.eventLog.record({
            tick,
            category: 'node',
            kind: 'breaker_open',
            node: this.nodeIds[0],
            summary: 'HALF_OPEN probe failed -> Circuit breaker reopened (OPEN)',
          });
        } else if (req.attempts < 2) {
          const baseDelay = 2 ** (req.attempts + 1);
          const jitterDelay = this.rng.int(1, Math.max(2, baseDelay * 2));
          this.retryQueue.push({ dueTick: tick + jitterDelay, attempts: req.attempts + 1 });
          this.totals.retries += 1;
          tickRetries += 1;
        }
      } else {
        tickOk += 1;
        this.totals.succeeded += 1;
        if (this.breakerState === 'HALF_OPEN') {
          this.halfOpenSuccesses += 1;
          if (this.halfOpenSuccesses >= this.config.halfOpenProbes) {
            this.breakerState = 'CLOSED';
            this.recentWindow = [];
            this.eventLog.record({
              tick,
              category: 'node',
              kind: 'breaker_closed',
              node: this.nodeIds[0],
              summary: 'HALF_OPEN probes passed -> Circuit breaker CLOSED',
            });
          }
        }
      }
    }

    if (this.breakerState === 'CLOSED' && this._failureRate() >= this.config.failureThreshold) {
      this.breakerState = 'OPEN';
      this.breakerOpenedAt = tick;
      this.eventLog.record({
        tick,
        category: 'node',
        kind: 'breaker_open',
        node: this.nodeIds[0],
        summary: `Failure rate ${Math.round(this._failureRate() * 100)}% exceeded threshold -> Circuit breaker OPEN`,
      });
    }

    this.queueDepth = this.retryQueue.length;
    if (this.queueDepth > this.config.maxQueue) {
      const overflow = this.queueDepth - this.config.maxQueue;
      this.retryQueue.length = this.config.maxQueue;
      this.totals.queueDropped += overflow;
      this.queueDepth = this.config.maxQueue;
    }

    // 3. Naive retry shadow simulation (same traffic, no breaker, fixed 1-tick retry)
    const dueNaive = [];
    const keepNaive = [];
    for (const r of this.naiveShadow.retryQueue) {
      if (r.dueTick <= tick) dueNaive.push(r);
      else keepNaive.push(r);
    }
    this.naiveShadow.retryQueue = keepNaive;
    const naiveBatch = batch + dueNaive.length;
    let naiveRetries = 0;
    for (let i = 0; i < naiveBatch; i += 1) {
      const overloaded = i >= this.config.upstreamCapacity;
      const errProb = overloaded ? Math.min(0.98, this.upstreamErrorRate + 0.65) : this.upstreamErrorRate;
      if (this.rng.chance(errProb)) {
        this.naiveShadow.failed += 1;
        const attempts = i < batch ? 0 : (dueNaive[i - batch]?.attempts ?? 0);
        if (attempts < 3) {
          this.naiveShadow.retryQueue.push({ dueTick: tick + 1, attempts: attempts + 1 });
          this.naiveShadow.retries += 1;
          naiveRetries += 1;
        }
      } else {
        this.naiveShadow.succeeded += 1;
      }
    }
    this.naiveShadow.queueDepth = this.naiveShadow.retryQueue.length;
    if (this.naiveShadow.queueDepth > this.config.maxQueue * 3) {
      this.naiveShadow.queueDropped += this.naiveShadow.queueDepth - this.config.maxQueue * 3;
      this.naiveShadow.retryQueue.length = this.config.maxQueue * 3;
      this.naiveShadow.queueDepth = this.config.maxQueue * 3;
    }

    // Emit periodic animated RPC packets for topology visualization
    if (tick % 2 === 0 && this.nodeIds.length >= 3) {
      this.network.send(tick, {
        from: this.nodeIds[0],
        to: this.nodeIds[1],
        type: this.breakerState === 'OPEN' ? 'ShedFast' : 'Request',
        payload: { rps: batch },
      });
      if (this.breakerState !== 'OPEN') {
        this.network.send(tick, {
          from: this.nodeIds[1],
          to: this.nodeIds[2],
          type: tickErrors > tickOk ? 'RetryBackoff' : 'UpstreamCall',
          payload: { errors: tickErrors, ok: tickOk },
        });
      }
    }

    this.history.push({
      tick,
      incoming: batch,
      ok: tickOk,
      errors: tickErrors,
      shed: tickShed,
      retries: tickRetries,
      naiveLoad: naiveBatch,
      naiveRetries,
      breakerState: this.breakerState,
      upstreamErrorRate: Number(this.upstreamErrorRate.toFixed(2)),
      queueDepth: this.queueDepth,
    });
    if (this.history.length > 1000) this.history.shift();
  }

  triggerTrafficSpike(tick, duration = 20) {
    this.spikeRemaining = Math.max(this.spikeRemaining, duration);
    this.eventLog.record({
      tick,
      category: 'chaos',
      kind: 'spike_traffic',
      summary: `Traffic spike injected (+12 rps for ${duration} ticks)`,
    });
  }

  setUpstreamErrorRate(tick, rate) {
    this.upstreamErrorRate = Math.min(0.95, Math.max(0, rate));
    this.eventLog.record({
      tick,
      category: 'chaos',
      kind: 'upstream_degrade',
      summary: `Upstream error rate set to ${Math.round(this.upstreamErrorRate * 100)}%`,
    });
  }

  crashNode(tick, nodeId) {
    if (nodeId === this.nodeIds[this.nodeIds.length - 1]) {
      this.setUpstreamErrorRate(tick, 0.88);
    }
    const n = this.nodes.get(nodeId);
    if (n) n.status = 'crashed';
  }

  restartNode(tick, nodeId) {
    if (nodeId === this.nodeIds[this.nodeIds.length - 1]) {
      this.setUpstreamErrorRate(tick, this.config.upstreamErrorRate);
    }
    const n = this.nodes.get(nodeId);
    if (n) n.status = 'up';
  }

  pauseNode(tick, nodeId) { this.crashNode(tick, nodeId); }
  resumeNode(tick, nodeId) { this.restartNode(tick, nodeId); }
  setClockSkew() {}
  clientWrite(tick) { this.triggerTrafficSpike(tick, 12); return { accepted: true }; }

  getSnapshot() {
    const amplificationProtected = this.totals.incoming > 0
      ? Number(((this.totals.incoming + this.totals.retries) / this.totals.incoming).toFixed(2))
      : 1;
    const amplificationNaive = this.totals.incoming > 0
      ? Number(((this.totals.incoming + this.naiveShadow.retries) / this.totals.incoming).toFixed(2))
      : 1;

    return {
      protocol: 'resilience',
      breakerState: this.breakerState,
      upstreamErrorRate: this.upstreamErrorRate,
      tokensRemaining: Math.floor(this.tokens),
      queueDepth: this.queueDepth,
      nodes: [...this.nodes.values()].map((n, idx) => ({
        id: n.id,
        status: n.status,
        role: idx === 0 ? 'gateway' : idx === 1 ? 'breaker' : 'upstream',
      })),
      metrics: {
        ...this.totals,
        amplificationProtected,
        amplificationNaive,
        naiveRetries: this.naiveShadow.retries,
        naiveQueueDrops: this.naiveShadow.queueDropped,
        naiveFailed: this.naiveShadow.failed,
        failureRate: Number(this._failureRate().toFixed(2)),
      },
      history: this.history.slice(-180),
    };
  }
}
