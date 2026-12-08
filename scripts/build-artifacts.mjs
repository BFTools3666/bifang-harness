import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { digest, jsonBytes, ordinaryPath, relativeInside } from './lifecycle-io.mjs';
import { parentWorkspace } from './workspace-layout.mjs';

export function collectionDirectory(root, capability, target, stage, version, destination) {
  const workspace = destination ? null : parentWorkspace(root);
  const project = destination?.project ?? workspace?.member?.id ?? path.basename(root);
  const scope = destination?.root ?? (workspace?.member ? workspace.root : root);
  // Only target IDs can contain slashes (for example linux/arm64).
  const parts = [project, stage, version, capability, ...target.split('/')];
  if (parts.some(part => !part || part === '.' || part === '..' || /[/\\\0]/u.test(part))) {
    throw new Error('无效的制品目录：' + parts.join('/'));
  }
  return ordinaryPath(scope, path.join('release', 'artifacts', ...parts));
}

// Desktop installers always follow `{nameEn}_v{version}_{arch} for {OS}.{ext}`; packs cannot opt out.
const installerKinds = { macos: { extension: '.dmg', system: 'macOS' }, windows: { extension: '.exe', system: 'Windows' } };
const installerArchitectures = { arm64: 'arm64', x64: 'x64' };

export function installerKind(target, file) {
  const kind = installerKinds[target];
  return kind && path.extname(file).toLowerCase() === kind.extension ? kind : undefined;
}

export function installerName({ nameEn, version, target, arch }) {
  const kind = installerKinds[target];
  if (!kind) throw new Error('安装包命名不支持目标：' + target);
  if (typeof nameEn !== 'string' || !nameEn || nameEn !== nameEn.trim() || /[\\/:*?"<>|\u0000-\u001f\u007f]/u.test(nameEn) ||
      /\p{Script=Han}/u.test(nameEn) || !/\p{Script=Latin}/u.test(nameEn) || nameEn.endsWith('.')) {
    throw new Error('应用英文名无效，无法命名安装包：' + JSON.stringify(nameEn));
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/u.test(version)) {
    throw new Error('安装包命名需要产品版本，当前为：' + JSON.stringify(version));
  }
  const architecture = installerArchitectures[arch];
  if (!architecture) throw new Error('安装包命名不支持架构：' + arch);
  return `${nameEn}_v${version}_${architecture} for ${kind.system}${kind.extension}`;
}

function entries(root, visit) {
  function walk(file, relative) {
    const stat = fs.lstatSync(file, { bigint: true });
    visit(file, relative, stat);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) {
        walk(path.join(file, name), relative ? relative + '/' + name : name);
      }
    }
  }
  walk(root, '');
}

// Fixed output paths may already exist before this build.
export function artifactStamp(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  const hash = createHash('sha256');
  entries(file, (_, name, stat) => {
    hash.update(JSON.stringify([name, ...[stat.dev, stat.ino, stat.mode, stat.size, stat.ctimeNs, stat.mtimeNs].map(String)]));
  });
  return hash.digest('hex');
}

async function fileHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function describeArtifact(root) {
  const records = [];
  const files = [];
  let size = 0;
  let type;
  entries(root, (file, name, stat) => {
    const kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'symlink';
    if (!name) type = kind;
    const record = { name, kind, mode: Number(stat.mode & 0o777n) };
    if (stat.isFile()) {
      size += Number(stat.size);
      files.push([file, record]);
    } else if (!stat.isDirectory()) {
      if (!name || !stat.isSymbolicLink()) throw new Error('制品包含不支持的文件类型：' + file);
      const link = fs.readlinkSync(file);
      if (path.isAbsolute(link) || !relativeInside(root, path.resolve(path.dirname(file), link)) ||
          !relativeInside(fs.realpathSync(root), fs.realpathSync(file))) throw new Error('制品链接超出目录：' + file);
      record.link = link;
    }
    records.push(record);
  });
  if (!size) throw new Error('构建制品为空：' + root);
  for (const [file, record] of files) record.sha256 = await fileHash(file);
  return { type, size, mode: records[0].mode, sha256: type === 'file' ? records[0].sha256 : digest(records) };
}

function copyArtifact(source, destination) {
  // ditto retains macOS bundle metadata, including extended attributes and resource forks.
  if (process.platform === 'darwin') {
    const result = spawnSync('/usr/bin/ditto', [source, destination], { encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error('复制制品失败：' + (result.error?.message ?? result.stderr));
  } else {
    fs.cpSync(source, destination, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  }
}

export async function collectBuild({ directory, sources, identity, verify, installer }) {
  if (!Array.isArray(sources) || !sources.length || sources.some(file => typeof file !== 'string' || !path.isAbsolute(file))) {
    throw new Error('构建必须报告本次生成的制品绝对路径');
  }
  const names = sources.map(file => installerKind(identity.target, file)
    ? installerName({ ...installer, target: identity.target }) : path.basename(file));
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error('构建报告了同名制品');
  fs.mkdirSync(directory, { recursive: true });
  const pending = fs.mkdtempSync(path.join(directory, '.pending-'));
  const final = path.join(directory, 'build-' + path.basename(pending).slice('.pending-'.length));
  try {
    // Scope Git exclusion to this run, including in previously tagged workspaces.
    fs.writeFileSync(path.join(pending, '.gitignore'), '*\n', { flag: 'wx' });
    const files = path.join(pending, 'files');
    fs.mkdirSync(files);
    const records = [];
    const copies = [];
    for (const [index, source] of sources.entries()) {
      const actual = fs.realpathSync(source);
      if (relativeInside(actual, fs.realpathSync(pending))) throw new Error('制品包含归档目录：' + source);
      const description = await describeArtifact(source);
      const name = names[index];
      const copy = path.join(files, name);
      copyArtifact(source, copy);
      copies.push(copy);
      records.push({ source, path: 'files/' + name, ...(name === path.basename(source) ? {} : { sourceName: path.basename(source) }),
        ...description });
    }
    async function checkCopies() {
      for (const [index, copy] of copies.entries()) {
        const current = await describeArtifact(copy);
        const original = records[index];
        if (current.sha256 !== original.sha256 || current.size !== original.size || current.mode !== original.mode ||
            current.type !== original.type) {
          throw new Error('收集的制品与构建结果不一致：' + copy);
        }
      }
    }
    await checkCopies();
    const verification = await verify(copies);
    if (verification.artifacts || verification.e2e?.status === 'passed') await checkCopies();
    const finalSigning = verification.artifacts?.signing?.status;
    const manifest = { schemaVersion: 1, ...identity, ...(finalSigning ? { signingStatus: finalSigning } : {}),
      artifacts: records, verification };
    fs.writeFileSync(path.join(pending, 'manifest.json'), jsonBytes(manifest), { flag: 'wx' });
    fs.renameSync(pending, final);
    return { artifacts: records.map(record => path.join(final, record.path)),
      manifest: path.join(final, 'manifest.json'), verification };
  } catch (error) {
    try {
      fs.rmSync(pending, { recursive: true, force: true, maxRetries: 3 });
    } catch (cleanup) {
      throw new Error(error.message + '\n暂存制品待清理：' + pending + '（' + cleanup.message + '）', { cause: error });
    }
    throw error;
  }
}
