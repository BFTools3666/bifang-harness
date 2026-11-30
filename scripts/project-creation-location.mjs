import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectRoot } from './lifecycle-io.mjs';
import { layerPath } from './managed-layer.mjs';
import { projectRootMarkers } from './project-scan.mjs';
import { workspaceManifest } from './workspace-runner.mjs';

const projectMarkers = ['.git', workspaceManifest, ...projectRootMarkers, layerPath + '/capabilities.json'];

function assertNoHanInPath(directory) {
  if (/\p{Script=Han}/u.test(directory)) {
    throw new Error('保存路径不能包含汉字，请提供不含汉字的保存位置：' + directory);
  }
}

export function expandCreationPath(input) {
  const tilde = typeof input === 'string' &&
    (input === '~' || input.startsWith('~/') || (path.sep === '\\' && input.startsWith('~\\')));
  return tilde ? path.resolve(os.homedir(), '.' + input.slice(1)) : input;
}

export function creationRoot(input, { existing = false, expected } = {}) {
  const expanded = expandCreationPath(input);
  if (typeof expanded === 'string' && expanded.trim()) assertNoHanInPath(path.resolve(expanded));
  const root = projectRoot(expanded, !existing);
  assertNoHanInPath(root);
  if (expected !== undefined && root !== expected) throw new Error('保存位置已改变，请重新预览：' + root);
  return root;
}

export function assertOutsideProject(root) {
  for (let directory = path.dirname(root); ; directory = path.dirname(directory)) {
    if (projectMarkers.some(name => fs.existsSync(path.join(directory, name)))) {
      throw new Error('请提供现有项目目录之外的保存位置。已找到项目目录 ' + directory);
    }
    if (directory === path.dirname(directory)) return;
  }
}
