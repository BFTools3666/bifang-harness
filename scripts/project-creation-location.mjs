import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectRoot, relativeInside } from './lifecycle-io.mjs';
import { layerPath } from './managed-layer.mjs';
import { projectRootMarkers, retiredDesktopMarkers } from './project-scan.mjs';
import { workspaceManifest } from './workspace-runner.mjs';

// 即使没有对应的适配器，也不能在已有工程内部新建项目。
const projectMarkers = ['.git', workspaceManifest, ...projectRootMarkers, layerPath + '/capabilities.json',
  'go.mod', 'go.work', ...retiredDesktopMarkers];

function assertNoHanInPath(directory) {
  if (/\p{Script=Han}/u.test(directory)) {
    throw new Error('保存路径不能包含汉字，请提供不含汉字的保存位置：' + directory);
  }
}

export function assertWindowsCreationPath(directory) {
  if (process.platform !== 'win32') return;
  const segments = directory.slice(path.parse(directory).root.length).split(/[\\/]/u).filter(Boolean);
  for (const segment of segments) {
    const stem = segment.split('.', 1)[0].trimEnd();
    if (/[<>:"|?*\u0000-\u001f]|[ .]$/u.test(segment) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)$/iu.test(stem)) {
      throw new Error('Windows 保存位置包含无效或保留的目录名：' + segment);
    }
  }
}

export function assertWindowsCanReplaceDirectory(directory) {
  if (process.platform === 'win32' && relativeInside(directory, fs.realpathSync.native(process.cwd()))) {
    throw new Error('Windows 无法移动或替换当前工作目录，请从该目录外运行并通过 --root 指定目标：' + directory);
  }
}

export function expandCreationPath(input) {
  const tilde = typeof input === 'string' &&
    (input === '~' || input.startsWith('~/') || (path.sep === '\\' && input.startsWith('~\\')));
  return tilde ? path.resolve(os.homedir(), '.' + input.slice(1)) : input;
}

export function creationRoot(input, { existing = false, expected } = {}) {
  const expanded = expandCreationPath(input);
  if (typeof expanded === 'string' && expanded.trim()) {
    const candidate = path.resolve(expanded);
    assertNoHanInPath(candidate);
    assertWindowsCreationPath(candidate);
  }
  const root = projectRoot(expanded, !existing);
  assertNoHanInPath(root);
  assertWindowsCreationPath(root);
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
