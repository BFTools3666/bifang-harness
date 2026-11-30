import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { ordinaryPath, projectRoot } from './lifecycle-io.mjs';
import { resolveWorkspaceProjects } from './workspace-runner.mjs';

const recordTypes = {
  plan: {
    directory: 'docs/work_plan',
    required: { goal: '目标', steps: '实施步骤', verification: '验收' },
    optional: { review: '评审确认' },
    lists: ['steps', 'verification'],
  },
  adr: {
    directory: 'docs/adr',
    required: { context: '背景', decision: '决策', consequences: '影响' },
    optional: { alternatives: '备选方案' },
    lists: ['alternatives'],
  },
  changelog: {
    directory: 'docs/changelog',
    required: { changes: '变更' },
    optional: { verification: '验证' },
    lists: ['changes', 'verification'],
  },
};

function requireText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error('记录的 ' + label + ' 需要填写内容');
  }
  return value.trim();
}

function recordLines(value, field, list) {
  if (!list) return [requireText(value, field)];
  if (!Array.isArray(value) || !value.length) throw new Error('记录的 ' + field + ' 需要非空列表');
  return value.map(item => '- ' + requireText(item, field).replace(/\n/gu, '\n  '));
}

function renderRecord(model, type, projects) {
  const fields = { ...type.required, ...type.optional };
  assertFields(model, ['schemaVersion', 'id', 'title', 'date', ...Object.keys(fields)], '工程记录');
  if (model.schemaVersion !== 1 || typeof model.id !== 'string' || model.id.length > 96 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(model.id) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/u.test(model.id)) {
    throw new Error('工程记录需要 schemaVersion 1 和可用于文件名的小写短线 ID');
  }
  const title = requireText(model.title, 'title');
  if (/[\r\n]/u.test(model.title)) throw new Error('记录的 title 需要单行');
  if (typeof model.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(model.date) ||
      !Number.isFinite(Date.parse(model.date)) || new Date(model.date).toISOString().slice(0, 10) !== model.date) {
    throw new Error('记录的 date 需要有效的 YYYY-MM-DD 日期');
  }
  const lines = ['# ' + title, '', '日期 ' + model.date, '', '## 项目范围', '',
    ...projects.map(project => {
      const directory = encodeURIComponent(project.directory).replaceAll('(', '%28').replaceAll(')', '%29');
      return '- [' + project.id + '](../../' + directory + '/)';
    })];
  for (const [field, heading] of Object.entries(fields)) {
    if (Object.hasOwn(type.required, field) || Object.hasOwn(model, field)) {
      lines.push('', '## ' + heading, '', ...recordLines(model[field], field, type.lists.includes(field)));
    }
  }
  return lines.join('\n') + '\n';
}

function alreadyWritten(file, markdown) {
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isFile() || !fs.readFileSync(file).equals(Buffer.from(markdown))) {
    throw new Error('记录已存在，请审阅现有内容：' + file);
  }
  return true;
}

function createRecord(file, markdown) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(directory, '.bifang-record-'));
  try {
    const staged = path.join(temporary, 'record.md');
    fs.writeFileSync(staged, markdown);
    fs.linkSync(staged, file);
    return 'written';
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!alreadyWritten(file, markdown)) throw error;
    return 'unchanged';
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export function writeWorkspaceRecord({ root: input, kind, projects, request, apply }) {
  if (!Object.hasOwn(recordTypes, kind)) throw new Error('record 请选择 plan、adr 或 changelog');
  if (!request) throw new Error('需要 --request <工程记录 JSON>');
  const root = projectRoot(input);
  const members = resolveWorkspaceProjects(root, projects);
  const model = readJson(request);
  const type = recordTypes[kind];
  const markdown = renderRecord(model, type, members);
  const relative = type.directory + '/' + model.id + '.md';
  const file = ordinaryPath(root, relative);
  const unchanged = alreadyWritten(file, markdown);
  const result = { root, kind, projects: members.map(member => member.id), path: relative, markdown };
  if (!apply) return { status: 'preview', ...result };
  return { status: unchanged ? 'unchanged' : createRecord(file, markdown), ...result };
}
