import { Message } from '../types';

export const botMessages = {
  'bot.easy': { en: 'Easy', hi: 'आसान' },
  'bot.normal': { en: 'Normal', hi: 'सामान्य' },
  'bot.hard': { en: 'Hard', hi: 'मुश्किल' },
  'bot.lethal': { en: 'Lethal', hi: 'जानलेवा' },
  'bot.easyDetail': { en: 'Calls numbers at random. Relaxed, good for learning.', hi: 'नंबर बेतरतीब बुलाता है। आराम से, सीखने के लिए अच्छा।' },
  'bot.normalDetail': { en: 'Calls the numbers that help its own board most.', hi: 'वही नंबर बुलाता है जो उसके अपने कार्ड को सबसे ज़्यादा फ़ायदा दें।' },
  'bot.hardDetail': { en: 'Normal, plus an edge against predictable boards.', hi: 'सामान्य जैसा, पर अनुमान लगाने लायक कार्ड के खिलाफ़ बढ़त के साथ।' },
  'bot.lethalDetail': { en: 'The strongest bot. No peeking, just very hard to beat.', hi: 'सबसे ताक़तवर बॉट। कोई झाँकना नहीं, बस हराना बहुत मुश्किल।' },
  'bot.tag': { en: '{level} bot', hi: '{level} बॉट' },
} satisfies Record<string, Message>;
