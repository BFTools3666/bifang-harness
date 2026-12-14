export const releaseWorkflowId = 'release.workflow';
export const qaVerifyId = 'qa.verify';
export const packOf = id => id.split('.')[0];
export const projectDefaults = ['git.release', 'ui.identity', 'version.project', releaseWorkflowId, qaVerifyId];

// 定向同步和读取使用同一组依赖。互斥、覆盖关系和表单候选项不引入其他端。
export function dependencyPacks(entry) {
  return [...entry.requires, ...entry.includes, ...entry.requiresSelection,
    ...(entry.projectEntry ? projectDefaults : []),
    ...(entry.packageForm?.targets ?? []).flatMap(target => target.requires ?? []),
  ].map(packOf);
}
