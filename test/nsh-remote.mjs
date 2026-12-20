import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readHarnessRepository } from '../scripts/catalog.mjs';
import { gitOptions } from '../scripts/pack-sources.mjs';
import { network } from './nsh/snapshot.mjs';

// Keep the remote checkout, catalog and all pack caches separate from the invoking checkout.
function main() {
  const { values } = parseArgs({ options: { output: { type: 'string' } } });
  const output = values.output && path.resolve(values.output);
  if (output) assert(!fs.existsSync(output), 'Choose a new output directory');
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'harness-nsh-'));
  try {
    const { url, branch } = readHarnessRepository();
    const cwd = path.join(scratch, 'harness');
    network(() => execFileSync('git', ['clone', '--depth=1', '--no-tags', '--single-branch', '--branch', branch,
      url + '.git', cwd], gitOptions));
    const env = { ...gitOptions.env, BIFANG_PACKS_CACHE: path.join(scratch, 'packs') };
    delete env.BIFANG_TEST_PACKS_DIR;
    delete env.BIFANG_NSH_REPORT;
    if (output) env.BIFANG_NSH_REPORT = output;
    execFileSync(process.execPath, ['test/nsh-regression.test.mjs', '--remote'], { cwd, env, stdio: 'inherit' });
    if (output) console.log('NSH verification', output);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main && !process.env.NODE_TEST_CONTEXT) main();
