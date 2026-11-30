import { planSelection } from './selection.mjs';

export const workspaceWorkflow = 'workflow.workspace';

function candidates(scan) {
  return scan.projects.flatMap(project => project.candidates.map(candidate => ({ ...candidate, project })));
}

export function adoptionScopeIssues(scan, automatic, catalog) {
  if (scan.workspaceMembers !== null) {
    const members = scan.workspaceMembers.join('、');
    return ['请选择实际下游子项目作为 --root' + (members ? '。Workspace 子项目 ' + members : '。')];
  }
  if (!automatic) return [];
  if (!scan.projects.length && scan.nestedRepositories.length) {
    return ['请选择实际项目作为 --root。独立仓库 ' + scan.nestedRepositories.join('、')];
  }
  const groups = new Map();
  for (const { id, project } of candidates(scan)) {
    const members = groups.get(id) ?? [];
    members.push(project.directory);
    groups.set(id, members);
  }
  const issues = [...groups].filter(([, members]) => members.length > 1)
    .map(([id, members]) => id + ' 对应多个项目目录。可指定独立项目根，或用 --select workflow.workspace 为整个项目生成基础接入 Plan。' +
      members.join('、'));
  const conflictPairs = new Set();
  for (const id of groups.keys()) {
    const conflicts = catalog?.capabilities.get(id)?.conflicts ?? (id === 'tauri.adapter' ? ['nsh.adapter'] : []);
    for (const other of conflicts) {
      if (!groups.has(other)) continue;
      const pair = [id, other].sort().join('+');
      if (conflictPairs.has(pair)) continue;
      conflictPairs.add(pair);
      if (pair === 'nsh.adapter+tauri.adapter') {
        issues.push('发现 Tauri 和 NSH 两类宿主，请指定子项目或通过 --select 明确本次接入的宿主');
      } else {
        issues.push(`发现互斥宿主 ${id} 与 ${other}，请指定子项目或通过 --select 明确本次接入的宿主`);
      }
    }
  }
  return issues;
}

function checkedMember(report) {
  return typeof report?.member === 'string' ? report.member.replaceAll('\\', '/') : undefined;
}

export async function recommendAdoption(scan, catalog, check) {
  const selection = [workspaceWorkflow, 'workflow.stages'];
  const decisions = [];
  const technologies = new Set(scan.projects.flatMap(project => project.technologies));
  for (const { id, selection: suggested, reason, project } of candidates(scan)) {
    const decision = { directory: project.directory, capability: id, selection: suggested };
    let gap = reason;
    if (!catalog.capabilities.has(id)) gap = '当前能力包缺少适配器 ' + id;
    if (!gap && ['tauri.adapter', 'react-web.adapter', 'plasmo-extension.adapter'].includes(id)) {
      if (project.packageManager === 'ambiguous') gap = '包管理器声明与锁文件存在歧义';
      else if (!project.packageManager) gap = '需从项目配置确认适配器使用的 pnpm 入口';
      else if (project.packageManager !== 'pnpm') {
        gap = '项目使用 ' + project.packageManager + '，当前适配器的前端入口使用 pnpm';
      }
    }
    if (!gap) {
      try {
        const candidate = planSelection(catalog, [...new Set([...selection, ...suggested])]);
        const verified = await check(candidate, id);
        if (checkedMember(verified) !== project.directory) {
          throw new Error('适配器未定位到扫描出的项目目录 ' + project.directory);
        }
        if (id === 'plasmo-extension.adapter' &&
            (!project.targets.length || !Array.isArray(verified.targets) ||
             [...project.targets].sort().join() !== [...verified.targets].sort().join())) {
          throw new Error('适配器的浏览器目标与项目声明不一致，请核对 extension-targets.json');
        }
      } catch (error) {
        gap = error.message;
      }
    }
    if (gap) decisions.push({ ...decision, status: 'pending', reason: gap });
    else {
      selection.push(...suggested);
      decisions.push({ ...decision, status: 'selected' });
    }
  }
  const active = new Set(planSelection(catalog, [...new Set(selection)]).steps.map(step => step.id));
  for (const [technology, id] of [['React', 'react.foundation'], ['Rust', 'rust.best-practices']]) {
    if (technologies.has(technology) && catalog.capabilities.has(id) && !active.has(id)) selection.push(id);
  }
  return { selected: [...new Set(selection)], decisions };
}

export function describeUpgrade(scan, plan, verified, automaticDecisions) {
  const checked = new Map(verified.map(report => [report.capability, report]));
  const decisions = automaticDecisions ?? candidates(scan).map(({ id, selection, reason, project }) => {
    const report = checked.get(id);
    if (report && checkedMember(report) === project.directory) {
      return { directory: project.directory, capability: id, selection, status: 'selected' };
    }
    return { directory: project.directory, capability: id, selection, status: 'pending',
      reason: reason ?? '核对接线后可通过 --select 纳入本次范围' };
  });
  const lifecycle = verified.map(report => {
    const member = checkedMember(report);
    const project = scan.projects.find(item => item.directory === member);
    const root = scan.projects.find(item => item.directory === '.');
    const pack = report.capability.split('.')[0];
    const delivery = plan.steps.filter(step => step.pack === pack && step.hooks.ship).map(step => step.id);
    const version = plan.steps.filter(step => step.pack === pack && step.hooks.version).map(step => step.id);
    const nodeFrontend = ['react-web', 'plasmo-extension'].includes(pack);
    const hasScript = (name, reporter) => project?.scripts.some(script =>
      script.name === name && (reporter === undefined || script.reporter === reporter));
    const expectedManager = project?.packageManager === 'pnpm';
    const test = scan.stages
      ? scan.stages.unitCapabilities.includes(report.capability)
      : pack === 'go-server' || (nodeFrontend && expectedManager && hasScript('test', 'vitest-json')) ||
        (['tauri', 'nsh'].includes(pack) && Boolean(member && member.endsWith(pack === 'tauri' ? '_gui' : '_nsh')));
    const packEntry = pack === 'go-server' ? project?.goPackaging :
      nodeFrontend ? expectedManager && hasScript(pack === 'react-web' ? 'build' : 'package') : true;
    return { capability: report.capability, ...(member ? { member } : {}),
      development: [...new Set((pack === 'nsh' ? root : project)?.scripts
        .filter(({ name }) => /^(?:dev|start|tauri)(?:$|:)/u.test(name)).map(({ name }) => name) ?? [])],
      ...(project?.goServer ? { server: 'cmd/server/main.go' } : {}),
      test: test ? 'declared' : 'pending',
      version: version.length && (pack !== 'go-server' || project?.goPackaging) ? version : [],
      package: packEntry ? delivery : [],
    };
  });
  return { mode: verified.length ? 'adapter' : 'workflow', decisions, lifecycle };
}

export function renderUpgradePlan(plan) {
  const title = plan.action === 'upgrade' ? '下游项目升级 Plan' : '既有项目接入 Plan';
  const lines = ['# ' + title, '', '项目根 ' + plan.root, ''];
  if (plan.issues?.length) {
    lines.push('## 待确认范围', '', ...plan.issues.map(issue => '- ' + issue), '');
  }
  lines.push('## 扫描结果', '');
  for (const project of plan.scan.projects) {
    lines.push('- ' + project.directory + ' · ' + project.technologies.join('、') +
      (project.packageManager ? ' · ' + project.packageManager : '') +
      (project.targets.length ? ' · ' + project.targets.join('、') : ''));
    if (project.evidence.length) lines.push('  - 依据 ' + project.evidence.join('、'));
    if (project.scripts.length) lines.push('  - 脚本 ' + project.scripts.map(script => script.name).join('、'));
  }
  if (!plan.scan.projects.length) lines.push('- 技术栈待补充');
  for (const warning of plan.scan.warnings) lines.push('- ' + warning);
  for (const member of plan.scan.nestedRepositories) lines.push('- 独立仓库 ' + member);
  if (plan.migration) {
    const { action, sourceRoot, workspaceRoot, projectRoot, member, workspaceFiles, git } = plan.migration;
    lines.push('', '## Workspace', '', '入口 ' + workspaceRoot, '成员 ' + member.id + ' · ' + projectRoot);
    if (action === 'wrap') lines.push('- 整体下移 ' + sourceRoot + ' → ' + projectRoot);
    if (git) lines.push('- 项目 Git ' + (git.branch ?? '分离 HEAD') + ' · ' + (git.head ?? '尚无提交'));
    for (const file of workspaceFiles ?? []) lines.push('- ' + (file.before ? '更新 ' : '生成 ') + file.path);
    if (plan.migration.updateWorkspaceManifest) lines.push('- 更新 workspace.json');
    if (plan.migration.createFramework) lines.push('- 创建 framework/');
  }
  if (plan.framework) {
    const { moves, files, tests, candidates, references, libraries, core } = plan.framework;
    lines.push('', '## framework 业务库', '');
    if (core) lines.push('- 提取现有 Rust 核心 ' + core.from + ' → ' + core.to + '，应用接入原核心 API');
    for (const library of moves) lines.push('- 迁移 ' + library.from + ' → ' + library.to);
    for (const library of libraries) lines.push('- 已引用 ' + library.path);
    for (const edit of files) lines.push('- ' + (edit.after ? edit.before ? '更新 ' : '新增 ' : '删除 ') + edit.path);
    for (const { file, field, reference } of references) lines.push('- ' + file + ' · ' + field + ' → ' + reference);
    for (const candidate of candidates) lines.push('- 待评估业务拆分 ' + candidate.directory + ' → ' + candidate.suggested);
    for (const test of tests) lines.push('- 回归用例 ' + test);
  }
  if (plan.selection) {
    lines.push('', '## 接入方式', '', plan.mode === 'adapter' ? '启用适配器及工作流' : '接入工作流和适用的 Skill', '',
      '能力选择 ' + plan.selection.join('、'));
    if (plan.removedCapabilities?.length) lines.push('移除能力 ' + plan.removedCapabilities.join('、'));
    for (const decision of plan.decisions) {
      lines.push('- ' + decision.directory + ' · ' + decision.capability +
        (decision.status === 'selected' ? ' · 接线已核对' : ' · 待处理 · ' + decision.reason));
    }
    for (const entry of plan.lifecycle) {
      const development = [...entry.development, ...(entry.server ? [entry.server] : [])].join('、') || '待核对';
      lines.push('- ' + entry.capability + ' 的阶段入口 · 开发 ' + development +
        ' · 测试 ' + (entry.test === 'declared' ? '已声明' : '待登记') + ' · 版本 ' +
        (entry.version.join('、') || '待核对') + ' · 打包 ' + (entry.package.join('、') || '待核对'));
    }
  }
  if (plan.packSources?.length) {
    lines.push('', '## 能力包版本', '', ...plan.packSources.map(source => '- ' + source.id + ' ' + source.commit));
  }
  if (plan.operations) {
    lines.push('', '## 受管文件', '', '写入目录 ' + plan.writeRoot, '');
    if (!plan.operations.length) lines.push('- 无文件差异');
    for (const operation of plan.operations) lines.push('- ' + operation.action + ' ' + operation.path);
  }
  if (plan.sha256) {
    lines.push('', plan.status === 'applied' ? '已应用的 Plan 摘要' : '确认后用于 --apply 的 Plan 摘要',
      '', '`' + plan.sha256 + '`');
  }
  if (plan.verification) lines.push('', '已复核能力地图 ' + plan.writeRoot + '/SKILLS.md');
  return lines.join('\n') + '\n';
}
