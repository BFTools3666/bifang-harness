import { hook } from './lifecycle-io.mjs';
import { normalizeDisplayVersion } from './release-notes.mjs';

const productVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

export function verifyReleaseVersion(value) {
  if (typeof value !== 'string' || !productVersion.test(value)) throw new Error('发布版本须使用 x.y.z');
  normalizeDisplayVersion(value);
  return value;
}

export async function readProjectVersion(root, plan, stage = 'release') {
  const readers = plan.steps.filter(step => step.hooks.version);
  if (!readers.length) throw new Error('需要至少一个项目版本来源');
  const sources = await Promise.all(readers.map(async step => {
    const version = await (await hook(step, 'version'))({ root, plan, stage });
    if (typeof version !== 'string' || !version.trim()) throw new Error(step.id + ' 没有返回有效的项目版本');
    return { capability: step.id, version };
  }));
  const { version } = sources[0];
  if (sources.some(source => source.version !== version)) {
    throw new Error('组合项目的发布版本须一致：' + sources.map(item => item.capability + '=' + item.version).join('、'));
  }
  return { version, sources };
}
