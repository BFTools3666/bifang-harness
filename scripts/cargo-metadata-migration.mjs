import fs from 'node:fs';
import { digest, ordinaryPath, sha256 } from './lifecycle-io.mjs';

// Projects created before the rename keep their Harness facts under this Cargo table.
const legacyTable = /^([ \t]*\[[ \t]*workspace\.metadata\.)(?:agent-first-harness|"agent-first-harness")((?:\.[^\]\r\n]*)?[ \t]*\])/gmu;
export const cargoMetadataAction = 'migrate-cargo-metadata';

/** 找出仍使用旧 Cargo 元数据表名的根清单，返回改写为 workspace.metadata.bifang-harness 的计划。 */
export function planCargoMetadataMigration(root) {
  const file = 'Cargo.toml';
  const absolute = ordinaryPath(root, file);
  if (!fs.lstatSync(absolute, { throwIfNoEntry: false })?.isFile()) return null;
  const before = fs.readFileSync(absolute);
  const text = before.toString('utf8');
  const after = text.replace(legacyTable, '$1bifang-harness$2');
  if (after === text) return null;
  const edits = [{ path: file, before: sha256(before), after: sha256(Buffer.from(after)) }];
  const preview = { workflow: 'upgrade', action: cargoMetadataAction, root, edits,
    next: '应用后重新运行 upgrade 预览受管层更新' };
  return { preview: { ...preview, sha256: digest(preview) }, contents: new Map([[file, after]]) };
}

/** 核对摘要与文件未变后写入新表名。 */
export function applyCargoMetadataMigration(root, plan, expected) {
  if (expected !== plan.preview.sha256) throw new Error('预览摘要不匹配，请重新预览');
  for (const edit of plan.preview.edits) {
    const absolute = ordinaryPath(root, edit.path);
    if (sha256(fs.readFileSync(absolute)) !== edit.before) throw new Error('Cargo 清单在预览后发生变化，请重新预览：' + edit.path);
  }
  for (const edit of plan.preview.edits) fs.writeFileSync(ordinaryPath(root, edit.path), plan.contents.get(edit.path));
  return { status: 'applied', ...plan.preview };
}
