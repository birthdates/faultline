import { SeededRNG } from './rng.js';
import { EventLog } from './event-log.js';
import { VirtualNetwork } from './network.js';
import { RaftCluster } from '../protocols/raft.js';
import { QuorumRing } from '../protocols/ring.js';
import { ResilienceCluster } from '../protocols/resilience.js';
import { ChaosScheduler } from '../chaos/engine.js';
import { InvariantChecker } from '../invariants/checker.js';

/**
 * Unified deterministic simulation engine orchestrating:
 *  - PRNG & virtual clock
 *  - Virtual network fabric
 *  - Protocol cluster (Raft, Quorum Ring, Resilience)
 *  - Declarative chaos scheduler
 *  - Real-time formal invariant checker
 */
export class FaultlineEngine {
  /**
   * @param {object} scenario
   * @param {number|string} [seed=42]
   */
  constructor(scenario, seed = 42) {
    this.scenario = structuredClone(scenario);
    this.seed = seed;
    this.reset(seed);
  }

  /**
   * Resets simulation to tick 0 with an optional new seed.
   */
  reset(seed = this.seed) {
    this.seed = seed;
    this.tick = 0;
    this.rng = new SeededRNG(seed);
    this.eventLog = new EventLog(8000);
    this.network = new VirtualNetwork({
      nodes: this.scenario.nodes,
      rng: this.rng,
      eventLog: this.eventLog,
      defaults: this.scenario.network ?? {},
    });

    if (this.scenario.protocol === 'ring') {
      this.cluster = new QuorumRing({
        nodes: this.scenario.nodes,
        network: this.network,
        rng: this.rng,
        eventLog: this.eventLog,
        config: this.scenario.config ?? {},
      });
    } else if (this.scenario.protocol === 'resilience') {
      this.cluster = new ResilienceCluster({
        nodes: this.scenario.nodes,
        network: this.network,
        rng: this.rng,
        eventLog: this.eventLog,
        config: this.scenario.config ?? {},
      });
    } else {
      this.cluster = new RaftCluster({
        nodes: this.scenario.nodes,
        network: this.network,
        rng: this.rng,
        eventLog: this.eventLog,
        config: this.scenario.config ?? {},
      });
    }

    this.chaos = new ChaosScheduler(this.scenario.chaos ?? [], this.eventLog);
    this.invariants = new InvariantChecker(this.scenario.protocol, this.eventLog);
    this.lastInvariantReport = this.invariants.getReport();
  }

  /**
   * Advances simulation by a single discrete tick.
   */
  step() {
    this.tick += 1;
    this.chaos.applyTick(this.tick, { cluster: this.cluster, network: this.network });
    const duePackets = this.network.drainDue(this.tick);
    this.cluster.step(this.tick, duePackets);
    this.lastInvariantReport = this.invariants.verify(this.tick, this.cluster);
    return this.tick;
  }

  /**
   * Runs `ticks` discrete steps synchronously.
   */
  run(ticks = this.scenario.defaultTicks ?? 200) {
    for (let i = 0; i < ticks; i += 1) {
      this.step();
    }
    return this.getSnapshot();
  }

  /**
   * Injects a live fault action immediately at the current tick.
   */
  inject(action) {
    this.chaos.executeAction(this.tick, action, { cluster: this.cluster, network: this.network });
    this.lastInvariantReport = this.invariants.verify(this.tick, this.cluster);
  }

  /**
   * Returns a complete JSON-serializable state snapshot for CLI, API, or Studio UI.
   */
  getSnapshot(eventLimit = 80) {
    return {
      scenario: {
        id: this.scenario.id,
        name: this.scenario.name,
        protocol: this.scenario.protocol,
        description: this.scenario.description,
        defaultTicks: this.scenario.defaultTicks ?? 200,
      },
      seed: this.seed,
      tick: this.tick,
      network: this.network.getSnapshot(),
      cluster: this.cluster.getSnapshot(),
      invariants: this.lastInvariantReport,
      upcomingChaos: this.chaos.getUpcoming(this.tick, 6),
      events: this.eventLog.query({ limit: eventLimit }),
    };
  }
}

/**
 * Property-based chaos fuzzer: sweeps deterministic seeds to detect invariant violations.
 */
export function fuzzScenario(scenario, { runs = 25, ticks = 200, baseSeed = 1 } = {}) {
  const results = [];
  let failedRuns = 0;
  for (let i = 0; i < runs; i += 1) {
    const seed = baseSeed + i;
    const engine = new FaultlineEngine(scenario, seed);
    const snap = engine.run(ticks);
    const passed = snap.invariants.allPassed;
    if (!passed) failedRuns += 1;
    results.push({
      seed,
      passed,
      violations: snap.invariants.checks.filter((c) => !c.passed).map((c) => ({
        id: c.id,
        name: c.name,
        firstViolationTick: c.firstViolationTick,
        message: c.lastMessage,
      })),
      networkStats: snap.network.stats,
      metrics: snap.cluster.metrics,
    });
  }
  return {
    scenarioId: scenario.id,
    protocol: scenario.protocol,
    runs,
    ticks,
    passedRuns: runs - failedRuns,
    failedRuns,
    passRate: Number((((runs - failedRuns) / runs) * 100).toFixed(1)),
    results,
  };
}
