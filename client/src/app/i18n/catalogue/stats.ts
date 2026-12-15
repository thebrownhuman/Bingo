import { Message } from '../types';

export const statsMessages = {
  'stats.played': { en: 'Played', hi: 'खेले' },
  'stats.won': { en: 'Won', hi: 'जीते' },
  'stats.lost': { en: 'Lost', hi: 'हारे' },
  'stats.winRate': { en: 'Win rate', hi: 'जीत दर' },
  'stats.with': { en: 'With {names}', hi: '{names} के साथ' },
  'stats.everyoneLeft': { en: 'Everyone else left', hi: 'बाकी सब चले गए' },
} satisfies Record<string, Message>;
