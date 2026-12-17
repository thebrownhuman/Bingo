import { translate } from './translate';
import { MessageKey } from './messages';

/**
 * The settings-change notices the server builds from fragments
 * ("Ava set the turn limit to 15 seconds and bot speed to fast. Ava turned Blind on.").
 * They cannot be one catalogue sentence each, so this splits the English text back into its
 * fragments and rebuilds it in Hindi. Anything it does not recognise returns null (shown as it came).
 */
const SETS: { re: RegExp; key: MessageKey; map?: (v: string) => string }[] = [
  { re: /^the turn limit to (\d+) seconds$/, key: 'sn.turn' },
  { re: /^bot speed to (relaxed|normal|fast)$/, key: 'sn.botSpeed', map: (v) => translate('hi', `sn.bs.${v}` as MessageKey) },
  { re: /^hints to (off|unlimited|\d+ per game)$/, key: 'sn.hints', map: hintsWord },
  { re: /^the board to (\d+)x\d+$/, key: 'sn.board' },
  { re: /^the pattern to (Classic|Four corners|X|Plus|Frame|Full house)$/, key: 'sn.pattern', map: (v) => translate('hi', PATTERN_KEYS[v]) },
  { re: /^the series to (off|best of \d+)$/, key: 'sn.series', map: (v) => (v === 'off' ? translate('hi', 'sn.off') : translate('hi', 'sn.bestOf', { n: v.slice(8) })) },
];

const PATTERN_KEYS: Record<string, MessageKey> = {
  Classic: 'pat.classic',
  'Four corners': 'pat.corners',
  X: 'pat.x',
  Plus: 'pat.plus',
  Frame: 'pat.frame',
  'Full house': 'pat.full',
};

function hintsWord(v: string): string {
  if (v === 'off') return translate('hi', 'sn.off');
  if (v === 'unlimited') return translate('hi', 'sn.unlimited');
  return translate('hi', 'sn.perGame', { n: parseInt(v, 10) });
}

const SWITCH = /^turned (Speed|Blind) (on|off)$/;

export function translateSettingsNotice(text: string): string | null {
  const m = /^(.+?) (set .+|turned (?:Speed|Blind) .+)\.$/.exec(text);
  if (!m) return null;
  const host = m[1];
  const sets: string[] = [];
  const switches: string[] = [];
  let rest = m[2];
  if (rest.startsWith('set ')) {
    // "set A and B and turned Speed on": the sets end where a "turned ..." begins
    const turned = rest.indexOf(' and turned ');
    const setPart = turned === -1 ? rest.slice(4) : rest.slice(4, turned);
    rest = turned === -1 ? '' : rest.slice(turned + 5);
    for (const piece of setPart.split(' and ')) {
      const hit = SETS.map((s) => ({ s, r: s.re.exec(piece) })).find((x) => x.r);
      if (!hit?.r) return null;
      const v = hit.r[1];
      sets.push(translate('hi', hit.s.key, { v: hit.s.map ? hit.s.map(v) : v }));
    }
  }
  if (rest) {
    for (const piece of rest.split(' and ')) {
      const s = SWITCH.exec(piece);
      if (!s) return null;
      const word = translate('hi', s[1] === 'Speed' ? 'sn.speed' : 'sn.blind');
      switches.push(translate('hi', s[2] === 'on' ? 'sn.on' : 'sn.offSwitch', { what: word }));
    }
  }
  if (!sets.length && !switches.length) return null;
  const head = sets.length
    ? translate('hi', 'sn.set', { host, things: sets.join(' और ') })
    : translate('hi', 'sn.host', { host, what: switches.shift() ?? '' });
  return [head, ...switches].join(' और ') + '।';
}
