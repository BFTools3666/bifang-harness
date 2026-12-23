import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { agentRules, appendAgentRules } from '../scripts/agent-rules.mjs';
import { rustResource } from '../scripts/structure-gate.mjs';
import { temporaryDirectory } from './workspace.mjs';

const bundle = files => ({ files: new Map(Object.entries(files).map(([name, text]) => [name, { bytes: Buffer.from(text) }])) });

test('packs contribute Agent rules once across members and respect equivalent project rules', () => {
  const rust = bundle({
    'skills/rust/references/agent-rules.json': '[{"file":"a.md","satisfiedBy":["cargo","review"]},{"file":"b.md"}]',
    'skills/rust/references/a.md': '## Cargo\n\nRun cargo review.\n', 'skills/rust/references/b.md': '## Commit\n\nCheck.\n',
  });
  const web = bundle({ 'skills/web/references/agent-rules.json': '[{"file":"w.md"}]', 'skills/web/references/w.md': '## Web\n' });
  assert.equal(agentRules(bundle({})), undefined);
  const rules = agentRules(web, rust, rust);
  const added = appendAgentRules('# Project\n', rules);
  for (const heading of ['## Cargo', '## Commit', '## Web']) assert.equal(added.split(heading).length, 2, heading);
  assert.equal(appendAgentRules(added, rules), added);
  assert.doesNotMatch(appendAgentRules('Always review with CARGO.\n', rules), /## Cargo/u);
  assert.match(appendAgentRules('Only cargo.\n', rules), /## Cargo/u);
  assert.throws(() => agentRules(bundle({ 'skills/x/references/agent-rules.json': '[{"file":"missing.md"}]' })), /missing\.md/u);
});

test('Rust resources come from the locked member and otherwise from the current pack', t => {
  const root = temporaryDirectory(t);
  const relative = 'scripts/deslop.mjs';
  const plan = { steps: [{ id: 'rust.best-practices', skill: path.join(root, 'locked', 'SKILL.md') }] };
  const current = (id, file) => path.join(root, 'current', file);
  const resource = selected => rustResource(selected, current, 'rust.best-practices', relative);
  assert.throws(() => resource(undefined), /packs sync --pack rust/u);
  for (const name of ['current', 'locked']) {
    assert.throws(() => resource(plan), /self-update/u);
    fs.mkdirSync(path.join(root, name, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, name, relative), '');
  }
  assert.equal(resource(undefined), path.join(root, 'current', relative));
  assert.equal(resource(plan), path.join(root, 'locked', relative));
});
