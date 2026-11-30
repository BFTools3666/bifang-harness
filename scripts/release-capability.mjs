import { importCapabilityScript } from './lifecycle-io.mjs';
import { releaseWorkflowId } from './selection.mjs';

/** Load a release component from the Harness-selected capability source. */
export async function loadReleaseComponent(catalog, relative) {
  return importCapabilityScript([catalog.capabilities.get(releaseWorkflowId)], releaseWorkflowId, relative,
    '缺少发布能力 ' + releaseWorkflowId + '，请先运行 packs sync --pack release');
}
