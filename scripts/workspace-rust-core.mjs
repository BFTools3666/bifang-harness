import fs from 'node:fs';
import path from 'node:path';
import { ordinaryPath, sha256 } from './lifecycle-io.mjs';
import { frameworkDirectory, librarySnapshot } from './workspace-framework.mjs';

const inherited = ['version', 'edition', 'rust-version'];

export function planRustCore(root, id, seedSource) {
  const shellName = id + '_core';
  const directory = ordinaryPath(root, shellName);
  const file = ordinaryPath(root, shellName + '/Cargo.toml');
  const rust = ordinaryPath(root, shellName + '/src/lib.rs');
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      !fs.lstatSync(rust, { throwIfNoEntry: false })?.isFile()) return null;
  const app = fs.readFileSync(ordinaryPath(root, 'Cargo.toml'), 'utf8');
  const original = fs.readFileSync(file, 'utf8');
  // Use the automatic conversion only for the core asset shipped by the pack.
  if (seedSource && !fs.readFileSync(rust).equals(fs.readFileSync(seedSource))) return null;
  const rootPackage = app.match(/^\[workspace\.package\][ \t]*\r?\n([\s\S]*?)(?=^\s*\[|(?![\s\S]))/mu)?.[1] ?? '';
  const rootDependencies = app.match(/^\[workspace\.dependencies\][ \t]*\r?\n([\s\S]*?)(?=^\s*\[|(?![\s\S]))/mu)?.[1] ?? '';
  const tokio = /^tokio\s*=\s*([^\r\n]+)$/mu.exec(rootDependencies)?.[1];
  const fixed = new Map(inherited.map(key => [key, new RegExp('^' + key + '\\s*=\\s*("[^"]+")', 'mu').exec(rootPackage)?.[1]]));
  if (!tokio || [...fixed.values()].some(value => !value) ||
      [...original.matchAll(/^([\w-]+)\.workspace\s*=\s*true/mgu)].some(([, key]) => !fixed.has(key) && key !== 'tokio')) return null;
  const name = id + '_domain';
  const to = frameworkDirectory + '/' + name;
  const manifest = original.replaceAll('"' + shellName + '"', '"' + name + '"')
    .replace(/^(version|edition|rust-version|tokio)\.workspace\s*=\s*true$/gmu,
      (_, key) => key + ' = ' + (key === 'tokio' ? tokio : fixed.get(key)));
  const facade = original.replace(/\[dev-dependencies\][\s\S]*$/u, '[dependencies]\n') +
    name + ' = { path = "../../' + to + '" }\n';
  const facadeSource = '//! 产品宿主使用的核心 API 入口。业务实现由 Workspace 中的库提供。\n\npub use ' + name + '::*;\n';
  return { shellName, to, name, manifest, facade, facadeSource, original, from: shellName,
    sourceSha256: librarySnapshot(directory).sourceSha256, manifestSha256: sha256(Buffer.from(manifest)) };
}

export function applyRustCore(root, workspace, core, undo, staging) {
  const source = ordinaryPath(root, core.from);
  const target = ordinaryPath(workspace, core.to);
  if (librarySnapshot(source).sourceSha256 !== core.sourceSha256 || fs.lstatSync(target, { throwIfNoEntry: false })) {
    throw new Error('Rust 核心源或 framework 目标在预览后发生变化');
  }
  if (staging) fs.writeFileSync(path.join(staging, 'core-Cargo.toml'), core.original, { flag: 'wx' });
  fs.renameSync(source, target);
  undo.push(() => fs.renameSync(target, source));
  const manifest = path.join(target, 'Cargo.toml');
  undo.push(() => fs.writeFileSync(manifest, core.original));
  fs.writeFileSync(manifest, core.manifest);
  fs.mkdirSync(source);
  undo.push(() => fs.rmdirSync(source));
  fs.mkdirSync(path.join(source, 'src'));
  undo.push(() => fs.rmdirSync(path.join(source, 'src')));
  for (const [file, content] of [['Cargo.toml', core.facade], ['src/lib.rs', core.facadeSource]]) {
    const entry = path.join(source, file);
    fs.writeFileSync(entry, content, { flag: 'wx' });
    undo.push(() => fs.unlinkSync(entry));
  }
}

export function frameworkCoreReports(reports, usage) {
  const crates = usage.usages.filter(item => item.file.endsWith('_core/Cargo.toml'));
  return reports.map(report => {
    if (!['nsh.adapter', 'tauri.adapter'].includes(report.capability)) return report;
    const shellName = report.member?.replace(/_(?:gui|nsh)$/u, '_core');
    const external = crates.find(item => item.file === shellName + '/Cargo.toml');
    return external ? { ...report, frameworkCore: '../' + external.library + '/Cargo.toml' } : report;
  });
}
