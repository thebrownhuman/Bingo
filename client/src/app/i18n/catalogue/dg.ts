import { Message } from '../types';

export const dailyGuestMessages = {
  'dg.title': { en: 'Daily challenge', hi: 'डेली चैलेंज' },
  'dg.tag': { en: 'Same three bots for everyone today. Five lines wins.', hi: 'आज सबके लिए वही तीन बॉट। पाँच लाइन बनाने वाला जीतता है।' },
  'dg.guest': { en: 'Play as a guest', hi: 'मेहमान बनकर खेलें' },
  'dg.starting': { en: 'Starting…', hi: 'शुरू हो रहा है…' },
  'dg.play': { en: 'Play today\'s daily', hi: 'आज का डेली खेलें' },
  'dg.foot': { en: 'Guest games are practice: sign in to get on today\'s board and keep a streak.', hi: 'मेहमान गेम सिर्फ़ प्रैक्टिस हैं: आज के बोर्ड पर आने और स्ट्रीक बनाए रखने के लिए लॉग इन करें।' },
  'srv.dg.fail': { en: 'Couldn\'t start the daily.', hi: 'डेली शुरू नहीं हो सका।' },
} satisfies Record<string, Message>;
