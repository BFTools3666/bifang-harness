import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { spawnStage } from '../../scripts/stage-runner.mjs';
import { sha256 } from '../../scripts/lifecycle-io.mjs';

export const read = file => fs.readFileSync(file, 'utf8');
export const json = file => JSON.parse(read(file));

export function record(directory, name, data) {
  fs.writeFileSync(path.join(directory, name + '.json'), JSON.stringify(data, null, 2) + '\n');
}

// Keep partial diagnostics for a failed job, but only a clean exit can validate the result.
export async function waitForProject(worker, part) {
  worker.once('message', data => Object.assign(part, data));
  const [code] = await once(worker, 'exit');
  assert.equal(code, 0, 'NSH project worker failed');
  assert(part.sample, 'Missing NSH project result');
}

export function fingerprints(root, files) {
  return Object.fromEntries(files.map(file => {
    const absolute = path.join(root, file);
    return [file, fs.existsSync(absolute) ? sha256(fs.readFileSync(absolute)) : null];
  }));
}

export function commands(directory, rust, diagnostics) {
  const logs = path.join(directory, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  return (label, cwd, command, args, { failure, control, env } = {}) => {
    const options = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true };
    const start = performance.now();
    const result = ['npm', 'pnpm'].includes(command)
      ? spawnStage({ command, args }, cwd, 'test', env, options)
      : spawnSync(command, args, { ...options, cwd, env: env ?? process.env });
    const durationMs = Math.round(performance.now() - start);
    const { stdout = '', stderr = '' } = result;
    if (result.error) throw result.error;
    const metadata = command === 'cargo' && args[0] === 'metadata';
    // Leave CLI output intact, including the one intentionally triggered warning.
    const output = (metadata ? '' : stdout) + '\n' + stderr;
    fs.writeFileSync(path.join(logs, label + '.log'), output, { flag: 'wx' });
    diagnostics.push({ label, command, args, status: result.status, expectedWarning: !!control, durationMs });
    if (failure) {
      assert.ok(result.status > 0, label);
      assert.match(output, failure);
    } else assert.equal(result.status, 0, label + '\n' + output.slice(-4000));
    if (control) {
      assert.match(stripVTControlCharacters(output), control);
      assert.throws(() => rust.assertCargoDiagnostics(output, label), /unused dependency/iu);
      assert.doesNotMatch(output, /was not used in the crate graph|__eh_frame section too large/iu);
    } else rust.assertCargoDiagnostics(output, label);
    if (command === 'nsh' && args[0] === 'test') {
      assert.match(stripVTControlCharacters(output), /\b[1-9]\d* passed, 0 failed/u, label);
    }
    return stdout;
  };
}
