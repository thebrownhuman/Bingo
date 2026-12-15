import { Message } from '../types';

export const emojiPickerMessages = {
  'ep.emoji': { en: 'Emoji', hi: 'इमोजी' },
  'ep.emojiN': { en: 'Emoji {n}', hi: 'इमोजी {n}' },
  'ep.background': { en: 'Background', hi: 'बैकग्राउंड' },
  'ep.coral': { en: 'Coral', hi: 'मूँगिया' },
  'ep.tangerine': { en: 'Tangerine', hi: 'संतरी' },
  'ep.sunflower': { en: 'Sunflower', hi: 'सूरजमुखी' },
  'ep.lime': { en: 'Lime', hi: 'नींबू' },
  'ep.mint': { en: 'Mint', hi: 'पुदीना' },
  'ep.teal': { en: 'Teal', hi: 'हरा-नीला' },
  'ep.sky': { en: 'Sky', hi: 'आसमानी' },
  'ep.indigo': { en: 'Indigo', hi: 'नील' },
  'ep.grape': { en: 'Grape', hi: 'अंगूरी' },
  'ep.rose': { en: 'Rose', hi: 'गुलाबी' },
  'ep.slate': { en: 'Slate', hi: 'स्लेटी' },
  'ep.sand': { en: 'Sand', hi: 'रेतीला' },
} satisfies Record<string, Message>;
