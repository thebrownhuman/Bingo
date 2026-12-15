import { Message } from '../types';

export const guestNameMessages = {
  'gname.hint': { en: '{min}-{max} characters: letters, numbers, spaces, _ - . or \'', hi: '{min} से {max} अक्षर: अक्षर, अंक, स्पेस, _ - . या \'' },
  'gname.empty': { en: 'Enter a name.', hi: 'नाम डालें।' },
  'gname.short': { en: 'Use at least {n} characters.', hi: 'कम से कम {n} अक्षर रखें।' },
  'gname.long': { en: 'Use at most {n} characters.', hi: 'ज़्यादा से ज़्यादा {n} अक्षर रखें।' },
  'gname.chars': { en: 'Use letters, numbers, spaces, _ - . or \', starting with a letter or number.', hi: 'अक्षर, अंक, स्पेस, _ - . या \' इस्तेमाल करें; शुरुआत अक्षर या अंक से हो।' },
} satisfies Record<string, Message>;
