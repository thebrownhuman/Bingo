import { Message } from '../types';

export const godModeMessages = {
  'gm.options': { en: 'Game options', hi: 'गेम विकल्प' },
  'gm.god': { en: 'God mode', hi: 'गॉड मोड' },
  'gm.suggest': { en: 'Suggestions', hi: 'सुझाव' },
  'gm.swaps': { en: 'Your swaps', hi: 'आपकी अदला-बदली' },
  'gm.beforeFirst': { en: 'before the first call', hi: 'पहली कॉल से पहले' },
  'gm.afterCallN': { en: 'after call {n} ({num})', hi: 'कॉल {n} ({num}) के बाद' },
  'gm.afterCall': { en: 'after call {n}', hi: 'कॉल {n} के बाद' },
  'gm.swapPair': { en: 'Swap the marked pair', hi: 'निशान वाली जोड़ी बदलें' },
  'gm.try': { en: 'Try {n}', hi: '{n} आज़माएँ' },
  'gm.tryPct': { en: 'Try {n} · {pct}%', hi: '{n} आज़माएँ · {pct}%' },
  'srv.gm.failed': { en: 'That did not work. Try again.', hi: 'यह नहीं हो सका। फिर कोशिश करें।' },
  'srv.gm.offline': { en: 'You\'re offline.', hi: 'आप ऑफ़लाइन हैं।' },
  'gm.swapPairLeft': { en: 'Swap the marked pair · {n} left', hi: 'निशान वाली जोड़ी बदलें · {n} बाकी' },
  'gm.tryPctGain': { en: 'Try {n} · {pct}% · +{gain}', hi: '{n} आज़माएँ · {pct}% · +{gain}' },
} satisfies Record<string, Message>;
