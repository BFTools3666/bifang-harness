import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCatalog, readPackRegistry } from '../scripts/catalog.mjs';
import { openPackCatalog, packCache } from '../scripts/pack-sources.mjs';

export const engineFile = fileURLToPath(new URL('../scripts/harness.mjs', import.meta.url));
const directory = process.env.BIFANG_TEST_PACKS_DIR;

export function engineArgs(args) {
  if (!directory || args.includes('--packs-dir') || args.includes('--cache-dir')) return args;
  return [...args, '--packs-dir', path.resolve(directory)];
}

export function testCatalog() {
  return directory ? readCatalog(directory) : openPackCatalog(packCache(), readPackRegistry());
}

export function packRoot(id) {
  return testCatalog().packs.find(pack => pack.id === id).root;
}

export function resource(id, relative) {
  const item = testCatalog().capabilities.get(id);
  return path.join(path.dirname(item.skill), relative);
}
