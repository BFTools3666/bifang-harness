import { importCapabilityScript, projectStateDirectory } from './lifecycle-io.mjs';
import { qaVerifyId } from './selection.mjs';
import { spawnStage } from './stage-runner.mjs';

export function loadQaComponent(steps, name) {
  return importCapabilityScript(steps, qaVerifyId, 'scripts/' + name + '.mjs',
    '缺少测试能力 qa.verify，请运行 packs sync --pack qa，已有成员请预览 upgrade');
}

export async function loadAcceptance(steps, cargoConfigFile) {
  const { createAcceptance } = await loadQaComponent(steps, 'acceptance');
  return createAcceptance({ projectStateDirectory, spawnStage, cargoConfigFile });
}
