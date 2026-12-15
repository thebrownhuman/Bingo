import { Message } from '../types';

export const invitePopupMessages = {
  'ip.title': { en: 'Join a game?', hi: 'गेम में शामिल होंगे?' },
  'ip.body': { en: '{name} invites you to join room {code}.', hi: '{name} आपको रूम {code} में बुला रहे हैं।' },
  'ip.notNow': { en: 'Not now', hi: 'अभी नहीं' },
  'ip.join': { en: 'Join', hi: 'शामिल हों' },
} satisfies Record<string, Message>;
