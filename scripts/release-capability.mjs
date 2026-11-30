import { skillResourceFor } from './lifecycle-io.mjs';
import { releaseWorkflowId } from './selection.mjs';

/** Load a release component from the Harness-selected capability source. */
export async function loadReleaseComponent(catalog, relative) {
  const release = catalog.capabilities.get(releaseWorkflowId);
  if (!release) throw new Error('缺少发布能力 ' + releaseWorkflowId + '，请先运行 packs sync --pack release');
  const file = skillResourceFor(release, { steps: [release] })(releaseWorkflowId, relative);
  return import(file.href);
}
