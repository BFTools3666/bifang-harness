import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveRustAdapterBinding, validateRustAdapterBindings } from '../scripts/lifecycle-io.mjs';
import { scanProject } from '../scripts/project-scan.mjs';
import { inspectRustAdoption } from '../scripts/rust-adoption.mjs';
import { testCatalog } from './workspace.mjs';

// 识别规则来自 CLI 与 MCP 能力包的 cargoBinary 声明。
const catalog = testCatalog();
const steps = [...catalog.capabilities.values()];
const step = id => catalog.capabilities.get(id);
const detectors = new Map(['cli.adapter', 'mcp.adapter'].map(id => [id, { step: step(id) }]));

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bifang-rust-adoption-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function manifest(name, contents) {
  return '[package]\nname = ' + JSON.stringify(name) + '\nversion = "1.2.3"\nedition = "2021"\n' + contents;
}

function inspect(root, requestPath) {
  return inspectRustAdoption({ root, scan: scanProject(root), detectors, requestPath });
}

test('Cargo metadata identifies nested CLI and stdio MCP binaries while leaving HTTP out of stdio adoption', t => {
  const root = fixture(t);
  write(root, 'Cargo.toml', '[workspace]\nmembers = ["bins/*"]\nresolver = "2"\n');
  write(root, 'bins/terminal/Cargo.toml', manifest('terminal-tool',
    '[dependencies]\nclap = "4"\n[[bin]]\nname = "public-cli"\npath = "custom.rs"\n'));
  write(root, 'bins/terminal/custom.rs', 'fn main() {}\n');
  write(root, 'bins/toolhost/Cargo.toml', manifest('local-toolhost',
    '[dependencies]\nrmcp = { version = "3", features = ["server", "transport-io"] }\n'));
  write(root, 'bins/toolhost/src/main.rs', 'use rmcp::transport::stdio;\nfn main() {}\n');
  write(root, 'bins/http/Cargo.toml', manifest('http-toolhost',
    '[dependencies]\nrmcp = { version = "3", features = ["server", "transport-streamable-http-server"] }\n'));
  write(root, 'bins/http/src/main.rs', 'fn main() {}\n');

  const { bindings, issues, scan } = inspect(root);
  assert.deepEqual(issues, []);
  assert.equal(bindings.adapters['cli.adapter'].binary, 'public-cli');
  assert.equal(bindings.adapters['mcp.adapter'].manifestPath, 'bins/toolhost/Cargo.toml');
  assert.deepEqual(scan.projects.find(project => project.directory === 'bins/http').candidates, []);
  const resolved = resolveRustAdapterBinding(root, step('cli.package'), steps, bindings);
  assert.equal(resolved.member.name, 'terminal-tool');
  assert.equal(resolved.member.version, '1.2.3');
  assert.equal(resolved.binary, 'public-cli');
});

test('multiple CLI targets require an explicit binding and the mapping rejects paths outside the project', t => {
  const root = fixture(t);
  write(root, 'Cargo.toml', manifest('dual-cli', '[dependencies]\nclap = "4"\n'));
  for (const name of ['first', 'second']) write(root, 'src/bin/' + name + '.rs', 'fn main() {}\n');
  const automatic = inspect(root);
  assert.match(automatic.issues.join('\n'), /多个二进制/u);
  assert.equal(automatic.bindings, undefined);
  assert.deepEqual(automatic.scan.projects[0].candidates[0].bindings.map(binding => binding.binary).sort(), ['first', 'second']);

  const explicit = { schemaVersion: 1, adapters: { 'cli.adapter': {
    manifestPath: 'Cargo.toml', package: 'dual-cli', binary: 'second', targetPlatforms: ['linux'],
  } } };
  const configured = inspect(root, write(root, 'bindings.json', JSON.stringify(explicit)));
  assert.deepEqual(configured.issues, []);
  assert.deepEqual(configured.bindings, explicit);
  explicit.adapters['cli.adapter'].manifestPath = '../Cargo.toml';
  assert.throws(() => validateRustAdapterBindings(explicit), /Rust 适配器映射/u);
});

test('explicit MCP mapping accepts a module wrapper only when rmcp declares the stdio transport', t => {
  const root = fixture(t);
  const cargo = features => manifest('wrapped-mcp', '[dependencies]\nrmcp = { version = "3", features = ' + features + ' }\n');
  write(root, 'Cargo.toml', cargo('["server", "transport-streamable-http-server"]'));
  write(root, 'src/main.rs', 'mod server;\nfn main() { server::run(); }\n');
  const request = { schemaVersion: 1, adapters: { 'mcp.adapter': {
    manifestPath: 'Cargo.toml', package: 'wrapped-mcp', binary: 'wrapped-mcp', targetPlatforms: ['linux'],
  } } };
  const requestPath = write(root, 'bindings.json', JSON.stringify(request));
  assert.match(inspect(root, requestPath).issues.join('\n'), /transport-io/u);

  write(root, 'Cargo.toml', cargo('["server", "transport-io"]'));
  write(root, 'src/server.rs', 'use rmcp::transport::stdio;\npub fn run() { let _ = stdio(); }\n');
  assert.equal(inspect(root).bindings, undefined);
  assert.deepEqual(inspect(root, requestPath).bindings, request);
  assert.equal(resolveRustAdapterBinding(root, step('mcp.package'), steps, request).binary, 'wrapped-mcp');
});
