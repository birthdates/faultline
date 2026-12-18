import fs from 'node:fs';
import path from 'node:path';
import { PRESETS, getPreset } from '../scenarios/presets.js';
import { FaultlineEngine, fuzzScenario } from '../core/engine.js';
import { formatRunReport, formatFuzzReport } from '../render/reporter.js';
import { renderScenarioSVG } from '../render/svg.js';
import { startServer } from './server.js';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function loadScenario(target) {
  const preset = getPreset(target);
  if (preset) return preset;
  if (target && fs.existsSync(target)) {
    return JSON.parse(fs.readFileSync(target, 'utf8'));
  }
  return null;
}

function printHelp() {
  console.log(`
Faultline v1.0.0 — Distributed Systems Chaos Simulator & Verifier

Usage:
  faultline list                                     List built-in scenarios
  faultline run <preset|file.json> [options]         Run deterministic simulation
      --seed <n>          PRNG seed (default: 42)
      --ticks <n>         Ticks to execute (default: scenario default)
      --format <fmt>      text | json | markdown (default: text)
  faultline fuzz <preset|file.json> [options]        Property-based chaos fuzzer
      --runs <n>          Number of seeds to sweep (default: 30)
      --ticks <n>         Ticks per run (default: 200)
      --format <fmt>      text | json (default: text)
  faultline diagram <preset|file.json> --out <file>  Render standalone SVG diagram
      --seed <n>          PRNG seed (default: 42)
      --ticks <n>         Ticks to execute (default: scenario default)
  faultline serve [--port <n>]                       Launch interactive web Studio
`);
}

export function main(argv = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0] ?? 'help';

  if (cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'list') {
    console.log('\nBuilt-in Faultline Scenarios:\n');
    for (const p of PRESETS) {
      console.log(`  ${p.id.padEnd(18)} [${p.protocol.padEnd(10)}] ${p.name}`);
    }
    console.log('');
    return;
  }

  if (cmd === 'run') {
    const target = positional[1] ?? 'split-brain';
    const scenario = loadScenario(target);
    if (!scenario) {
      console.error(`Error: Unknown scenario "${target}". Run "faultline list".`);
      process.exitCode = 1;
      return;
    }
    const seed = flags.seed !== undefined ? (Number.isNaN(Number(flags.seed)) ? flags.seed : Number(flags.seed)) : 42;
    const ticks = Number(flags.ticks ?? scenario.defaultTicks ?? 200);
    const snap = new FaultlineEngine(scenario, seed).run(ticks);
    console.log(formatRunReport(snap, String(flags.format ?? 'text')));
    if (!snap.invariants.allPassed) process.exitCode = 1;
    return;
  }

  if (cmd === 'fuzz') {
    const target = positional[1] ?? 'chaos-storm';
    const scenario = loadScenario(target);
    if (!scenario) {
      console.error(`Error: Unknown scenario "${target}".`);
      process.exitCode = 1;
      return;
    }
    const report = fuzzScenario(scenario, {
      runs: Number(flags.runs ?? 30),
      ticks: Number(flags.ticks ?? 200),
      baseSeed: Number(flags.seed ?? 1),
    });
    console.log(formatFuzzReport(report, String(flags.format ?? 'text')));
    if (report.failedRuns > 0) process.exitCode = 1;
    return;
  }

  if (cmd === 'diagram') {
    const target = positional[1] ?? 'split-brain';
    const scenario = loadScenario(target);
    if (!scenario) {
      console.error(`Error: Unknown scenario "${target}".`);
      process.exitCode = 1;
      return;
    }
    const seed = Number(flags.seed ?? 42);
    const ticks = Number(flags.ticks ?? scenario.defaultTicks ?? 200);
    const outPath = String(flags.out ?? `${scenario.id}.svg`);
    const snap = new FaultlineEngine(scenario, seed).run(ticks);
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    fs.writeFileSync(outPath, renderScenarioSVG(snap), 'utf8');
    console.log(`Rendered SVG diagram -> ${outPath}`);
    return;
  }

  if (cmd === 'serve') {
    startServer(Number(flags.port ?? 4173));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exitCode = 1;
}
