# Faultline

**Deterministic distributed systems chaos simulator, formal invariant verifier, and interactive failure-mode studio.**

[![CI](https://github.com/birthdates/faultline/actions/workflows/ci.yml/badge.svg)](https://github.com/birthdates/faultline/actions/workflows/ci.yml)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/runtime%20deps-0-10b981.svg)](#architecture)
[![Node](https://img.shields.io/badge/node-%E2%89%A520.0.0-339933.svg)](https://nodejs.org/)

Faultline lets engineers reproduce, inspect, visualize, and fuzz the hardest failure modes in distributed systems — **split-brain network partitions, stop-the-world GC pauses, packet loss/reordering storms, Dynamo quorum divergence, and cascading retry storms** — deterministically from a single PRNG seed, with **zero runtime dependencies**.

---

## Visual Previews

### 1. Raft Split-Brain Network Partition (Space-Time Sequence Diagram)
![Split-Brain Sequence Diagram](./docs/images/split-brain-sequence.svg)

### 2. Dynamo Consistent Hashing Quorum Ring (`N=3, W=2, R=2`)
![Quorum Ring Topology](./docs/images/quorum-ring-topology.svg)

### 3. Cascading Retry Storm vs Circuit Breaker + Full Jitter Backoff
![Retry Storm Metrics](./docs/images/retry-storm-metrics.svg)

---

## Why Faultline?

Debugging distributed failure modes in production or with Docker clusters is slow, flaky, and hard to reproduce. Faultline models the network, clocks, protocols, and fault schedules inside a **single-process discrete-event simulation engine**:

- **Bit-exact determinism:** Every run uses a Mulberry32 `SeededRNG`. Re-running `--seed 42` reproduces the exact packet arrival tick, leader election term, and invariant trace every time.
- **Three real protocol engines:**
  - **Raft Consensus (`raft`)** — leader elections, randomized timeouts, `RequestVote` / `AppendEntries`, log conflict backtracking, majority quorum commit, durable log recovery across crashes, stop-the-world GC pauses with queued RPC draining, and clock skew.
  - **Consistent Hashing Quorum Ring (`ring`)** — FNV-1a virtual nodes, tunable `(N, W, R)` quorums, sloppy quorum with hinted handoff, read repair, and stale-read detection.
  - **Microservice Resilience (`resilience`)** — Token Bucket rate limiter, Circuit Breaker (`CLOSED → OPEN → HALF_OPEN`), and Exponential Backoff with Full Jitter compared side-by-side against a shadow naive fixed-retry workload.
- **Real-time formal invariant verifier:** Evaluates safety and liveness properties on every single tick (election safety, state machine safety, log matching, no lost acks, quorum intersection `R + W > N`, bounded retry queue, retry amplification cap).
- **Property-based chaos fuzzer:** Sweeps dozens or hundreds of deterministic seeds to surface rare timing-dependent violations in CI.
- **Interactive Web Studio:** Zero-build HTML5 Canvas + SVG debugger served locally with `faultline serve`. Click nodes to crash/restart/pause, drag fault sliders, inject partitions live, scrub sequence diagrams, and run in-browser fuzzing.
- **Zero runtime dependencies:** Pure modern ES Modules using only Node.js built-ins (`node:http`, `node:fs`, `node:test`).

---

## Quick Start

```bash
git clone https://github.com/birthdates/faultline.git
cd faultline

# Launch the interactive Web Studio (http://127.0.0.1:4173)
npm start

# Run a deterministic scenario in the terminal
node bin/faultline.js run split-brain --seed 42 --ticks 240

# Sweep 40 deterministic seeds with the chaos fuzzer
node bin/faultline.js fuzz chaos-storm --runs 40 --ticks 220

# Render a standalone SVG diagram
node bin/faultline.js diagram retry-storm --seed 42 --out retry.svg

# Run the full test suite
npm test
```

---

## CLI Reference

| Command | Description |
| :--- | :--- |
| `faultline list` | List all built-in chaos scenarios and protocols |
| `faultline run <preset\|file.json> [--seed N] [--ticks N] [--format text\|json\|markdown]` | Run a deterministic simulation and verify invariants |
| `faultline fuzz <preset\|file.json> [--runs N] [--ticks N] [--seed N] [--format text\|json]` | Sweep multiple seeds to detect invariant violations |
| `faultline diagram <preset\|file.json> --out <file.svg> [--seed N] [--ticks N]` | Generate a standalone dark-mode SVG diagram |
| `faultline serve [--port 4173]` | Start the interactive browser Studio and REST API |

### Example Terminal Output

```text
╔══════════════════════════════════════════════════════════════════╗
║  FAULTLINE v1.0.0  ·  Split-Brain Network Partition             ║
╚══════════════════════════════════════════════════════════════════╝
  Protocol: RAFT   Seed: 42   Ticks: 240   Status: ✔ ALL INVARIANTS PASSED

  Network Fabric Telemetry
    sent=239  delivered=173  dropped=6  blocked=58  dup=0  reordered=5

  Writes: committed=5/6  rejected=1  pending=0  maxTerm=10

  Formal Invariants
    ✔ Election Safety (≤1 leader per term)           2 terms checked
    ✔ State Machine Safety (no conflicting commits)  5 committed entries verified
    ✔ Log Matching (prefix consistency)              5 live logs consistent
    ✔ Durability (no acknowledged write lost)        5 durable entries
    ✔ Cluster Progress (committed history monotonic) 5 committed
```

### Example Fuzzer Output

```text
Faultline Property-Based Chaos Fuzzer
  Scenario: chaos-storm (raft)   Ticks/run: 220   Result: ✔ 40/40 PASSED (100%)
```

---

## Built-in Scenarios

| ID | Protocol | Description |
| :--- | :--- | :--- |
| `split-brain` | `raft` | Asymmetric partition `[n1, n2] \| [n3, n4, n5]`, majority election, safe heal |
| `gc-pause` | `raft` | Stop-the-world GC freeze on leader `n1` with stale queued RPC draining |
| `rolling-restart` | `raft` | Sequential node crash/restart deployment waves under live write traffic |
| `chaos-storm` | `raft` | Combined packet loss, duplication, reordering, clock skew, and partition |
| `quorum-ring` | `ring` | Dynamo `N=3, W=2, R=2` consistent hash ring with hinted handoff & read repair |
| `retry-storm` | `resilience` | Side-by-side comparison of naive fixed retries vs breaker + full jitter |

Custom scenarios can be passed as JSON files — see [`examples/custom-partition.json`](./examples/custom-partition.json).

---

## Architecture

```mermaid
flowchart LR
  CLI["CLI / HTTP Server<br/>bin/faultline.js"] --> Engine["FaultlineEngine<br/>src/core/engine.js"]
  Studio["Interactive Web Studio<br/>web/"] --> Engine
  Engine --> RNG["SeededRNG<br/>Mulberry32"]
  Engine --> Net["VirtualNetwork<br/>latency / drop / partition"]
  Engine --> Chaos["ChaosScheduler<br/>declarative faults"]
  Engine --> Proto["Protocol Cluster<br/>Raft | QuorumRing | Resilience"]
  Engine --> Inv["InvariantChecker<br/>safety & liveness"]
  Engine --> Log["EventLog<br/>causal trace"]
  Engine --> Render["SVG & Terminal Renderers<br/>src/render/"]
```

See [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) for full module boundaries and design details.

---

## Testing & CI

Tests use Node's built-in `node:test` runner and execute in under 300ms:

- `test/rng.test.js` — Mulberry32 determinism, string seeds, snapshot/restore, bounds
- `test/network.test.js` — partitions, healing, drop rate, blocked telemetry
- `test/raft.test.js` — election, determinism, GC pause, rolling restarts, 20-seed fuzzing
- `test/ring.test.js` — quorum intersection, hinted handoff, weak-quorum failure detection
- `test/resilience.test.js` — circuit breaker shedding, retry amplification reduction, queue cap
- `test/cli.test.js` — CLI `list`, `run --format json`, and standalone SVG diagram rendering

GitHub Actions (`.github/workflows/ci.yml`) runs the full test suite, deterministic scenario reports, 40-seed chaos fuzzer, and SVG diagram generation on Node 20 and Node 22.

---

## License

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the [`LICENSE`](./LICENSE) file for the full text.
