import { Message } from '../types';

export const guestNameMessages = {
  'gn.hint': { en: '{min}-{max} characters: letters, numbers, spaces, _ - . or \'', hi: '{min} से {max} अक्षर: अक्षर, अंक, स्पेस, _ - . या \'' },
  'gn.empty': { en: 'Enter a name.', hi: 'नाम डालें।' },
  'gn.short': { en: 'Use at least {n} characters.', hi: 'कम से कम {n} अक्षर रखें।' },
  'gn.long': { en: 'Use at most {n} characters.', hi: 'ज़्यादा से ज़्यादा {n} अक्षर रखें।' },
  'gn.chars': { en: 'Use letters, numbers, spaces, _ - . or \', starting with a letter or number.', hi: 'अक्षर, अंक, स्पेस, _ - . या \' इस्तेमाल करें; शुरुआत अक्षर या अंक से हो।' },
} satisfies Record<string, Message>;
