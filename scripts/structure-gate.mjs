import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { rustQuality } from './lifecycle-io.mjs';
import { spawnStage } from './stage-runner.mjs';

export const structureCheckResource = 'scripts/deslop.mjs';

/** 成员已锁定该能力时使用其锁定版本的资源，未锁定时使用当前 Rust 能力包。 */
export function rustResource(plan, currentRust, id, relative) {
  const step = plan?.steps.find(item => item?.id === id);
  const file = step ? path.join(path.dirname(step.skill), relative) : currentRust?.(id, relative);
  if (file && fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  throw new Error('缺少 ' + id + ' 的 ' + relative + '，请运行 ' + (step ? 'self-update 升级该成员' : 'packs sync --pack rust'));
}

export async function checkRustStructure({ gateRoot, members, cargoConfigFile }) {
  const rustMembers = members.filter(({ plan }) => plan.steps.some(step => step.id === rustQuality));
  if (!rustMembers.length) return [];
  const file = rustResource(rustMembers[0].plan, cargoConfigFile, rustQuality, structureCheckResource);
  const { checkDeslop } = await import(pathToFileURL(file).href);
  return checkDeslop(gateRoot, rustMembers.map(member => member.root), (cwd, directory, args) => {
    const route = { command: 'deslop-please', args,
      cargo: { manifestPath: path.posix.join(directory, 'Cargo.toml'), buildDirectory: directory } };
    return spawnStage(route, cwd, 'test', undefined,
      { projectRoot: gateRoot, cargoConfigFile, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  });
}
