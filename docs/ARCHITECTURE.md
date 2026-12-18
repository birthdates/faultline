# Faultline Architecture

Faultline is organized around a deterministic discrete-event simulation kernel with zero external runtime dependencies.

## Directory Structure

```text
faultline/
├── bin/faultline.js              # Executable CLI entrypoint
├── src/
│   ├── core/
│   │   ├── rng.js                # Mulberry32 deterministic PRNG with snapshot/restore
│   │   ├── event-log.js          # Bounded structured trace log
│   │   ├── network.js            # Directional link matrix, partitions, jitter, drops, dupes
│   │   └── engine.js             # FaultlineEngine orchestrator + fuzzScenario()
│   ├── protocols/
│   │   ├── raft.js               # Raft consensus state machine & log replication
│   │   ├── ring.js               # FNV-1a consistent hashing ring with sloppy quorum
│   │   └── resilience.js         # Token bucket, circuit breaker, retry-storm shadow model
│   ├── chaos/
│   │   └── engine.js             # Declarative timed & live fault injector
│   ├── invariants/
│   │   └── checker.js            # Per-tick safety & liveness property verifier
│   ├── scenarios/
│   │   └── presets.js            # 6 curated real-world failure-mode scenarios
│   ├── render/
│   │   ├── reporter.js           # ANSI terminal, JSON, and Markdown formatters
│   │   └── svg.js                # Standalone dark-mode SVG diagram generator
│   └── cli/
│       ├── index.js              # Argument parser & command dispatch
│       └── server.js             # Zero-dep HTTP server for Web Studio & REST API
├── web/                          # Interactive browser Studio (ES modules, Canvas + SVG)
├── test/                         # node:test unit, integration, fuzz, and CLI tests
├── examples/                     # Custom JSON scenario examples
├── docs/images/                  # Generated SVG preview diagrams
└── .github/workflows/ci.yml      # GitHub Actions CI matrix (Node 20 & 22)
```

## Simulation Tick Loop

On every discrete tick `t`:

1. `tick` increments (`t = t + 1`).
2. `ChaosScheduler.applyTick()` triggers scheduled faults (partitions, crashes, GC pauses, clock skew, client writes, traffic spikes).
3. `VirtualNetwork.drainDue(t)` delivers packets whose `deliverTick <= t` and blocks packets targeting newly partitioned links.
4. `Cluster.step(t, duePackets)` processes incoming RPCs, advances protocol timers (election deadlines, heartbeats, hint handoff, breaker cooldown), and records time-series metrics.
5. `InvariantChecker.verify(t, cluster)` asserts formal safety and liveness properties and logs the exact tick of any first violation.

## Determinism Guarantee

No protocol or network module calls `Math.random()` or `Date.now()`. All randomness flows through `SeededRNG`, and all timing flows through the integer tick counter. Because of this, running the same scenario JSON with the same seed always produces identical network statistics, event logs, and invariant verdicts.
