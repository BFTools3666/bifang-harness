import path from 'node:path';
import { checkDeslop, rustQuality } from './deslop.mjs';
import { spawnStage } from './stage-runner.mjs';

export { deslopAllowFile } from './deslop.mjs';

export function checkRustStructure({ gateRoot, members, cargoConfigFile }) {
  const rustMembers = members.filter(({ plan }) => plan.steps.some(step => step.id === rustQuality));
  if (!rustMembers.length) return [];
  return checkDeslop(gateRoot, rustMembers.map(member => member.root), (cwd, directory, args) => {
    const route = { command: 'deslop-please', args,
      cargo: { manifestPath: path.posix.join(directory, 'Cargo.toml'), buildDirectory: directory } };
    return spawnStage(route, cwd, 'test', undefined,
      { projectRoot: gateRoot, cargoConfigFile, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  });
}
