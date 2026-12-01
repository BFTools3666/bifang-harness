import fs from 'node:fs';
import path from 'node:path';
import { assertFields, readJson } from './catalog.mjs';
import { byCodeUnit, ordinaryPath, projectRoot, sha256 } from './lifecycle-io.mjs';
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

function formatTimestamp(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error('需要有效的当前时间');
  }
  const part = (value, width = 2) => String(value).padStart(width, '0');
  return [
    part(date.getFullYear(), 4),
    part(date.getMonth() + 1),
    part(date.getDate()),
    part(date.getHours()),
    part(date.getMinutes()),
    part(date.getSeconds()),
  ].join('');
}

function isValidTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{14}$/u.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = Number(value.slice(12, 14));
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return year >= 1000 &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day &&
    parsed.getUTCHours() === hour &&
    parsed.getUTCMinutes() === minute &&
    parsed.getUTCSeconds() === second;
}

function requireTimestamp(value) {
  if (!isValidTimestamp(value)) {
    throw new Error('记录的 timestamp 需要有效的 YYYYMMDDHHmmss 时间戳');
  }
  return value;
}

function splitEmbeddedTimestamp(id) {
  const match = /^([a-z0-9]+(?:-[a-z0-9]+)*)-(\d{14})$/u.exec(id);
  if (!match || !isValidTimestamp(match[2])) return null;
  return { baseId: match[1], timestamp: match[2] };
}

function linkedPath(from, relative) {
  return path.posix.relative(from, relative).split('/').map(part =>
    encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29')).join('/');
}

function recordReferences(root, refs) {
  if (!Array.isArray(refs)) throw new Error('工程记录 refs 须为路径数组');
  const directories = Object.values(recordTypes).map(type => type.directory);
  for (const ref of refs) {
    if (typeof ref !== 'string' || /[\\\u0000-\u001f]/u.test(ref) ||
        !ref.endsWith('.md') || ref.split('/').some(part => !part || part === '.' || part === '..') ||
        !directories.some(directory => ref.startsWith(directory + '/'))) {
      throw new Error('refs 需要 Workspace 内的工程记录路径：' + ref);
    }
    if (!fs.lstatSync(ordinaryPath(root, ref), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('引用的工程记录不存在：' + ref);
    }
  }
  return [...new Set(refs)].sort(byCodeUnit);
}

function renderRecord(model, type, projects, directory, refs) {
  const fields = { ...type.required, ...type.optional };
  assertFields(model, ['schemaVersion', 'id', 'title', 'date', 'timestamp', 'author', 'refs', ...Object.keys(fields)], '工程记录');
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
  const lines = ['# ' + title, '', '日期 ' + model.date];
  if (Object.hasOwn(model, 'author')) {
    const author = requireText(model.author, 'author');
    if (/[\r\n]/u.test(model.author)) throw new Error('记录的 author 需要单行');
    lines.push('', '作者 ' + author);
  }
  lines.push('', '## 项目范围', '', ...projects.map(project =>
    '- [' + project.id + '](' + linkedPath(directory, project.directory) + '/)'));
  if (refs.length) {
    lines.push('', '## 关联记录', '', ...refs.map(ref =>
      '- [' + path.posix.basename(ref).replace(/[\[\]]/gu, '\\$&') + '](' + linkedPath(directory, ref) + ')'));
  }
  for (const [field, heading] of Object.entries(fields)) {
    if (Object.hasOwn(type.required, field) || Object.hasOwn(model, field)) {
      lines.push('', '## ' + heading, '', ...recordLines(model[field], field, type.lists.includes(field)));
    }
  }
  return lines.join('\n').replaceAll('\r\n', '\n') + '\n';
}

function resolveRecordIdentity(model, optionTimestamp) {
  const modelTimestamp = Object.hasOwn(model, 'timestamp') ? requireTimestamp(model.timestamp) : undefined;
  const cliTimestamp = optionTimestamp !== undefined ? requireTimestamp(optionTimestamp) : undefined;
  if (modelTimestamp && cliTimestamp && modelTimestamp !== cliTimestamp) {
    throw new Error('--timestamp 与记录请求中的 timestamp 不一致');
  }
  const explicitTimestamp = cliTimestamp ?? modelTimestamp;
  const embedded = splitEmbeddedTimestamp(model.id);
  if (embedded) {
    if (explicitTimestamp && explicitTimestamp !== embedded.timestamp) {
      throw new Error('记录的 id 末尾时间戳与 timestamp 不一致');
    }
    return { baseId: embedded.baseId, pinnedTimestamp: embedded.timestamp };
  }
  return { baseId: model.id, pinnedTimestamp: explicitTimestamp };
}

function recordMatches(file, markdown) {
  return fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === markdown;
}

function latestMatchingRecord(root, directoryRelative, prefix, markdown, timestamp) {
  const directory = ordinaryPath(root, directoryRelative);
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isDirectory()) throw new Error('记录目录应为普通目录：' + directory);
  const stem = prefix + '-';
  const names = timestamp ? [stem + timestamp + '.md'] : fs.readdirSync(directory)
    .filter(name => name.startsWith(stem) && name.endsWith('.md') && isValidTimestamp(name.slice(stem.length, -3)))
    .sort(byCodeUnit).reverse();
  for (const name of names) {
    const relative = directoryRelative + '/' + name;
    const file = ordinaryPath(root, relative);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && recordMatches(file, markdown)) {
      return { timestamp: name.slice(stem.length, -3), relative, file };
    }
  }
  return null;
}

function alreadyWritten(file, markdown) {
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isFile() || !recordMatches(file, markdown)) {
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

export function writeWorkspaceRecord({ root: input, kind, projects, request, timestamp: optionTimestamp, now, apply }) {
  if (!Object.hasOwn(recordTypes, kind)) throw new Error('record 请选择 plan、adr 或 changelog');
  if (!request) throw new Error('需要 --request <工程记录 JSON>');
  const root = projectRoot(input);
  const members = resolveWorkspaceProjects(root, projects);
  const model = readJson(request);
  const type = recordTypes[kind];
  const scope = members.length === 1 ? members[0].id : '_shared';
  const directory = type.directory + '/' + scope;
  const refs = recordReferences(root, Object.hasOwn(model, 'refs') ? model.refs : []);
  const sorted = [...members].sort((a, b) => byCodeUnit(a.id, b.id));
  const markdown = renderRecord(model, type, sorted, directory, refs);
  const { baseId, pinnedTimestamp } = resolveRecordIdentity(model, optionTimestamp);
  const identity = baseId + '-' + sha256(Buffer.from(markdown)).slice(0, 16);
  const matched = latestMatchingRecord(root, directory, identity, markdown, pinnedTimestamp);
  const projectsInRequest = members.map(member => member.id);
  // A retry of an existing flat-layout record should keep the path already linked in PRs.
  if (!matched && !refs.length && !Object.hasOwn(model, 'author')) {
    const legacyMarkdown = renderRecord(model, type, members, type.directory, []);
    const legacy = latestMatchingRecord(root, type.directory, baseId, legacyMarkdown, pinnedTimestamp);
    if (legacy) return { status: apply ? 'unchanged' : 'preview', root, kind, projects: projectsInRequest,
      timestamp: legacy.timestamp, path: legacy.relative, markdown: legacyMarkdown };
  }
  const timestamp = matched?.timestamp ?? pinnedTimestamp ?? formatTimestamp(now ?? new Date());
  const relative = matched?.relative ?? `${directory}/${identity}-${timestamp}.md`;
  const file = matched?.file ?? ordinaryPath(root, relative);
  const unchanged = matched ? true : alreadyWritten(file, markdown);
  const result = { root, kind, projects: projectsInRequest, timestamp, path: relative, markdown };
  if (!apply) return { status: 'preview', ...result };
  return { status: unchanged ? 'unchanged' : createRecord(file, markdown), ...result };
}
