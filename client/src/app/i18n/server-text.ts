import { MESSAGES, MessageKey } from './messages';
import { MessageParams } from './types';

/**
 * Text that arrives in English (server errors and notices, the app's own
 * stored flash messages) is shown in Hindi by looking it up here. The server
 * keeps sending English; each known sentence has a `srv.*` entry in the
 * catalogue, with `{name}` for the changing parts. Unknown text is shown as it
 * came. See docs/i18n.md.
 */
interface Rule {
  re: RegExp;
  key: MessageKey;
  names: string[];
}

const EXACT = new Map<string, MessageKey>();
const PATTERNS: Rule[] = [];

for (const key of Object.keys(MESSAGES) as MessageKey[]) {
  if (!key.startsWith('srv.')) continue;
  const en = MESSAGES[key].en;
  const names: string[] = [];
  if (!/\{\w+\}/.test(en)) {
    EXACT.set(en, key);
    continue;
  }
  const source = en
    .split(/(\{\w+\})/)
    .map((part) => {
      const name = /^\{(\w+)\}$/.exec(part)?.[1];
      if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(name);
      return '(.+?)';
    })
    .join('');
  PATTERNS.push({ re: new RegExp(`^${source}$`), key, names });
}

/** The catalogue entry for this English text, with the values its placeholders matched, or null. */
export function matchServerText(text: string): { key: MessageKey; params?: MessageParams } | null {
  const exact = EXACT.get(text);
  if (exact) return { key: exact };
  for (const rule of PATTERNS) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const params: MessageParams = {};
    rule.names.forEach((name, i) => (params[name] = m[i + 1]));
    return { key: rule.key, params };
  }
  return null;
}
