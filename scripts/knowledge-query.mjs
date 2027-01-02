/** 目录检索和任务索引共用的中英文输入规则。保留标识符内的数字、点号和连字符。 */
export const normalizeQuery = text => text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');

/** 在中文与英文数字、名称与版本号之间断词，「升级NSH」等同「升级 NSH」，「NSH0.12」等同「NSH 0.12」。 */
export const spaceWords = text => text
  .replace(/(?<=[a-z0-9])(?=\p{Script=Han})|(?<=\p{Script=Han})(?=[a-z0-9])|(?<=[a-z]{2})(?=\d+\.\d)/gu, ' ');

const clauses = /[,;:。!?\n]+/u;
const connectors = /(?:、|以及|与|和|及(?=[a-z0-9]))/u;
const qualifier = /的(?:开发)?(?:标准|规范|指南|要求)/u;

function topic(text) {
  return text.trim().replace(/^(?:验证|检查|测试|实现|开发|设计|规划)\s*(?=\S)/u, '').trim();
}

/** 短主题须独立出现。带对象的短语交给各包的专项触发词。 */
export function taskTopics(query) {
  return new Set(query.split(clauses).flatMap(part => part.split(qualifier)[0].split(connectors).map(topic)));
}

function discoveryWords(query) {
  const text = normalizeQuery(query);
  // 先取“甲、乙的开发标准”中的主题，再拆并列词，避免把后文的动作当作能力名。
  const list = text.split(clauses).find(part => qualifier.test(part) && connectors.test(part));
  const scope = list ? list.split(qualifier)[0] : text;
  const words = spaceWords(scope.includes('、') || list ? scope.split(connectors).map(topic).join(' ') : scope)
    .split(/[\s,、;。!?]+/u).filter(term => term && !/^(?:和|与|以及|及|到|\/)$/u.test(term));
  return words.length ? words : text ? [text] : [];
}

const hanPhrase = /^\p{Script=Han}{5,}$/u;

/** 较长的中文关键词可嵌在动作或连接词中，与任务触发词的匹配方向一致。短词仍须独立出现。 */
function embeddedTerms(words, names) {
  const found = new Set();
  const padded = ' ' + words.join(' ') + ' ';
  for (const name of names) {
    const parts = name.split(' ');
    const last = parts.at(-1);
    if (!hanPhrase.test(last)) continue;
    if (parts.length === 1) {
      for (const word of words) if (word.includes(last)) found.add(word);
    } else if (padded.includes(' ' + name)) {
      for (const part of parts.slice(0, -1)) found.add(part);
      for (const word of words) if (word.startsWith(last)) found.add(word);
    }
  }
  return found;
}

export function discoveryTerms(query) {
  return [...new Set(discoveryWords(query))];
}

/** 保留整条能力的匹配优先级。同包不同能力可以由各自的精确关键词共同覆盖一次组合查询。 */
export function prepareSearch(entries) {
  const index = entries.map(({ item, fields, detail }) => {
    const names = fields.map(normalizeQuery);
    const spaced = names.map(spaceWords);
    const phrases = spaced.filter(name => name.includes(' '));
    return { item, phrases, spaced, names: new Set(names), text: names.join('\0'), description: normalizeQuery(detail) };
  });
  return query => searchEntries(index, query);
}

function searchEntries(entries, query) {
  const words = discoveryWords(query);
  const terms = [...new Set(words)];
  // 短英文名称按单词匹配，避免把 Cargo、Logo 或 logging 中的一段当成独立技术名。
  const shortNames = new Map(terms.filter(term => /^[a-z]{2,3}$/u.test(term))
    .map(term => [term, new RegExp('(?<![a-z])' + term + '(?![a-z])', 'u')]));
  const phrase = words.join(' ');
  const padded = ' ' + phrase + ' ';
  const coverage = new Map();
  const hits = [];
  for (const { item, phrases, spaced, names, text, description } of entries) {
    // 在原顺序中匹配完整短语，再计入同包覆盖。先去重会丢掉多个短语共用的词。
    const matched = new Set();
    for (const name of phrases) {
      if (padded.includes(' ' + name + ' ')) {
        for (const word of name.split(' ')) matched.add(word);
      }
    }
    const embedded = embeddedTerms(words, spaced);
    let score = 0;
    let complete = true;
    let exact = false;
    for (const term of terms) {
      if (names.has(term) || matched.has(term)) {
        score += 2;
        exact = true;
        if (!coverage.has(item.pack)) coverage.set(item.pack, new Set());
        coverage.get(item.pack).add(term);
      } else if (shortNames.has(term)) {
        const word = shortNames.get(term);
        if (word.test(text)) score++;
        else if (!word.test(description)) complete = false;
      } else if (term.includes('\0') ? [...names].some(name => name.includes(term)) : text.includes(term)) score++;
      else if (embedded.has(term)) score++;
      else if (!description.includes(term)) complete = false;
    }
    if (!complete && !exact) continue;
    if (names.has(phrase)) score += 2;
    hits.push({ item, score, complete });
  }
  return hits.filter(hit => hit.complete || coverage.get(hit.item.pack)?.size === terms.length);
}
