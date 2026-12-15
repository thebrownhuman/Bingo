import { Message } from '../types';

export const hintMessages = {
  'hint.button': { en: 'Hint', hi: 'हिंट' },
  'hint.get': { en: 'Get a hint', hi: 'हिंट लें' },
  'hint.none': { en: 'No hints left this game', hi: 'इस गेम में कोई हिंट नहीं बचा' },
  'hint.getLeft': { en: 'Get a hint, {n} left', hi: 'हिंट लें, {n} बचे हैं' },
  'srv.hint.fail': { en: 'No hint this time. Try again.', hi: 'इस बार हिंट नहीं मिला। फिर कोशिश करें।' },
} satisfies Record<string, Message>;
