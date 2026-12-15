import { Message } from '../types';

export const passwordRuleMessages = {
  'pr.min': { en: 'At least {n} characters', hi: 'कम से कम {n} अक्षर' },
  'pr.max': { en: 'No more than {n} bytes', hi: '{n} बाइट से ज़्यादा नहीं' },
  'pr.done': { en: ': done', hi: ': हो गया' },
  'pr.notYet': { en: ': not yet', hi: ': अभी नहीं' },
} satisfies Record<string, Message>;
