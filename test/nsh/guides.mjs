import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../scripts/lifecycle-io.mjs';
import { queryKnowledge } from '../../scripts/harness.mjs';
import { read } from './commands.mjs';
import { appTopics, combined, guideCases, runtime, update } from './impact.mjs';

async function discover(empty, scoped, cases, lookup) {
  const active = process.env.BIFANG_PACKS_CACHE;
  async function ids(cache, query, ...args) {
    const { matches } = await lookup('discover', '--query', query, ...args, '--cache-dir', cache);
    if (!args.length) {
      for (const word of cases.keywords.filter(k => k.query === query && k.cold === (cache === empty))) {
        const hit = matches.find(item => item.id === word.capability);
        assert.equal(hit?.keywords.includes(query) ?? false, word.present, word.capability + ' / ' + query);
      }
    }
    if (cache === empty && cases.queries.includes(query)) {
      assert(matches.some(item => item.id === 'nsh.adapter' && item.synced === false), query);
    }
    return matches.map(item => item.id);
  }
  const { queries, exclusions } = cases;
  const discovery = [];
  for (const query of queries) {
    const cold = await ids(empty, query);
    const warm = await ids(active, query);
    const selected = await ids(active, query, '--pack', 'nsh');
    assert.deepEqual(warm.filter(x => x.startsWith('nsh.')), selected, query);
    if (combined.includes(query)) assert.deepEqual(warm.toSorted(), ['nsh.adapter', 'nsh.app-update'], query);
    else assert.equal(selected[0], appTopics.includes(query) ? 'nsh.app-update' : 'nsh.adapter', query);
    assert.deepEqual(await ids(scoped, query, '--pack', 'nsh'), selected, query);
    discovery.push({ query, cold, warm, selected });
  }
  // Check a new or retired keyword even when it has no prior regression query.
  for (const query of new Set(cases.keywords.map(k => k.query))) {
    if (queries.includes(query) || exclusions.includes(query)) continue;
    const cold = await ids(empty, query);
    const warm = await ids(active, query);
    const selected = warm.filter(id => id.startsWith('nsh.') || id.startsWith('rust.'));
    const synced = await ids(scoped, query);
    assert.deepEqual(synced.filter(id => id.startsWith('nsh.') || id.startsWith('rust.')), selected, query);
    discovery.push({ query, cold, warm, selected });
  }
  for (const query of exclusions) {
    for (const cache of [empty, active]) assert.deepEqual(await ids(cache, query), [], query);
  }
  if (cases.phase) assert.deepEqual(await ids(active, combined.at(-1), '--phase', 'verify'), []);
  if (cases.pack) assert.deepEqual(await ids(active, 'NSHM开发', '--pack', 'tauri'), []);
  assert(!fs.existsSync(empty));
  return discovery;
}

export async function verifyGuides({ app, target, lookup = queryKnowledge }, empty, restored, scoped, cases = guideCases()) {
  const layer = path.join(app, '.harness/bifang');
  const discovery = await discover(empty, scoped, cases, lookup);
  const links = new Set();
  const checked = new Map();
  async function load(cache, role, query, checkUpdate) {
    const result = await lookup('load', ...target, '--role', role, '--task', query, '--cache-dir', cache);
    assert.equal(result.role.id, role);
    if (role === 'developer' && checkUpdate) {
      const body = result.steps.find(s => s.id === 'nsh.app-update')?.content ?? '';
      assert(body.includes('checkForPackage') && body.includes('checkForUpdate'), query);
    }
    return result.taskGuides.map(g => {
      assert(g.file.startsWith(layer + path.sep) && g.content.trim() && g.matched.length, query);
      const file = path.relative(layer, g.file).split(path.sep).join('/');
      if (lookup !== queryKnowledge && checked.has(file)) {
        const previous = checked.get(file);
        assert.equal(g.content, previous.content);
        return { file, matched: g.matched, sha256: previous.sha256 };
      }
      assert.equal(read(g.file), g.content);
      if (file === runtime) {
        for (const term of ['暂存区', 'pre-commit', 'verification/results.json', 'timingsMs', 'durationMs', 'knowledge', 'full', '检索和加载',
          'affected', 'fallback', '受影响的检索词', 'knowledge-cache', 'cache.origins', 'cache.packs', '同一 Node 进程', '逐词检索', '文件清单、内容和执行权限',
          'npm run nsh:check -- -v', 'cargo metadata --locked', '[[patch.unused]]']) {
          assert(g.content.includes(term), term);
        }
      }
      for (const [, url] of g.content.matchAll(/\]\((\.[^)]+)\)/gu)) {
        const target = path.resolve(path.dirname(g.file), url.split('#')[0]);
        assert(fs.existsSync(target), url);
        links.add(path.relative(layer, target));
      }
      const hash = sha256(g.content);
      checked.set(file, { content: g.content, sha256: hash });
      return { file, matched: g.matched, sha256: hash };
    });
  }
  const loads = [];
  async function verify(role, query, checkUpdate) {
    const guides = await load(process.env.BIFANG_PACKS_CACHE, role, query, checkUpdate);
    for (const cache of [restored, scoped]) assert.deepEqual(await load(cache, role, query, checkUpdate), guides, query);
    loads.push({ role, query, guides });
    return guides;
  }
  for (const [role, query, expected] of cases.matrix) {
    const guides = await verify(role, query, cases.scope === 'all' || expected.includes(update));
    assert.deepEqual(guides.map(g => g.file).sort(), expected.toSorted(), role + ' / ' + query);
  }
  for (const { role, query, file, expected } of cases.probes) {
    const pair = loads.find(row => row.role === role && row.query === query);
    const guides = pair?.guides ?? await verify(role, query, file === update);
    assert.deepEqual(guides.find(g => g.file === file)?.matched ?? [], expected, role + ' / ' + query);
  }
  return { discovery, loads, verifiedRelativeLinkTargets: [...links] };
}
