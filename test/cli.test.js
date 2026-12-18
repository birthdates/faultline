import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BIN = path.resolve(process.cwd(), 'bin/faultline.js');

test('CLI list prints built-in scenarios', () => {
  const out = execFileSync(process.execPath, [BIN, 'list'], { encoding: 'utf8' });
  assert.match(out, /split-brain/);
  assert.match(out, /quorum-ring/);
  assert.match(out, /retry-storm/);
});

test('CLI run emits valid JSON report', () => {
  const out = execFileSync(process.execPath, [BIN, 'run', 'split-brain', '--seed', '42', '--ticks', '140', '--format', 'json'], { encoding: 'utf8' });
  const data = JSON.parse(out);
  assert.equal(data.scenario.id, 'split-brain');
  assert.equal(data.invariants.allPassed, true);
});

test('CLI diagram renders standalone SVG file', () => {
  const tmp = path.join(os.tmpdir(), `faultline-test-${Date.now()}.svg`);
  execFileSync(process.execPath, [BIN, 'diagram', 'split-brain', '--seed', '42', '--ticks', '180', '--out', tmp], { encoding: 'utf8' });
  const svg = fs.readFileSync(tmp, 'utf8');
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('Faultline'));
  fs.unlinkSync(tmp);
});
