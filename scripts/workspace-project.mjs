import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './catalog.mjs';
import { ordinaryPath } from './lifecycle-io.mjs';

function pnpmEntry(root, member, id, script, args = []) {
  const relative = member === '.' ? 'package.json' : member + '/package.json';
  const { scripts } = readJson(ordinaryPath(root, relative));
  if (typeof scripts?.[script] !== 'string' || !scripts[script].trim()) {
    throw new Error(relative + ' 缺少可运行的 ' + script + ' 脚本');
  }
  return { id, cwd: member.split(path.sep).join('/'), command: 'pnpm', args: ['run', script, ...args] };
}

// Published adapters already expose their member layout and generated development scripts.
function describeGeneratedProject(root, report) {
  const { capability, member } = report;
  if (capability === 'nsh.adapter') {
    const { scripts } = readJson(ordinaryPath(root, 'package.json'));
    const targets = Object.keys(scripts ?? {}).filter(name => /^dev:[a-z][a-z0-9-]*$/u.test(name));
    return { technologies: ['NSH', 'Rust', 'TSX'], development: targets.length
      ? targets.map(name => pnpmEntry(root, '.', 'nsh-' + name.slice(4), name))
      : [pnpmEntry(root, '.', 'nsh', 'dev')] };
  }
  if (typeof member === 'string' && member) {
    if (capability === 'tauri.adapter') {
      return { technologies: ['Tauri', 'Rust', 'React', 'Vite'],
        development: [pnpmEntry(root, member, 'tauri', 'tauri', ['dev'])] };
    }
    if (capability === 'go-server.adapter') {
      const server = ordinaryPath(root, member + '/cmd/server/main.go');
      if (!fs.lstatSync(server, { throwIfNoEntry: false })?.isFile()) throw new Error('Go 服务入口缺失：' + server);
      return { technologies: ['Go', 'Gin'], development: [
        { id: 'server', cwd: member.split(path.sep).join('/'), command: 'go', args: ['run', './cmd/server'] },
      ] };
    }
    if (capability === 'react-web.adapter') {
      return { technologies: ['React', 'TypeScript', 'Vite', 'Mantine'], development: [pnpmEntry(root, member, 'web', 'dev')] };
    }
    if (capability === 'plasmo-extension.adapter') {
      const targets = report.targets ?? [];
      const development = [pnpmEntry(root, member, targets[0] ?? 'extension', 'dev')];
      if (targets.length > 1) development.push(pnpmEntry(root, member, 'firefox-mv2', 'dev:firefox'));
      return { technologies: ['Plasmo', 'React', 'TypeScript', 'WebExtension'], development };
    }
  }
  throw new Error(capability + ' 未提供 Workspace 技术栈与开发入口');
}

export function describeWorkspaceProject(root, record) {
  const { project, purpose, verified } = record;
  const components = verified.map(report => {
    const component = report.workspace ?? describeGeneratedProject(root, report);
    if (!Array.isArray(component.technologies) || !component.technologies.length ||
        !Array.isArray(component.development) || !component.development.length) {
      throw new Error(report.capability + ' 应提供技术栈和开发入口数组');
    }
    return component;
  });
  return {
    id: project.projectId,
    directory: project.projectId,
    name: project.nameZh,
    purpose,
    technologies: [...new Set(components.flatMap(component => component.technologies))],
    targetPlatforms: project.targetPlatforms,
    development: components.flatMap(component => component.development),
  };
}
