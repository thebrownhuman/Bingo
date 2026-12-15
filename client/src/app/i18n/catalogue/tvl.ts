import { Message } from '../types';

export const tvLandingMessages = {
  'tvl.lobby': { en: 'Go to the lobby', hi: 'लॉबी में जाएँ' },
  'tvl.finding': { en: 'Finding your room…', hi: 'आपका रूम ढूँढ रहे हैं…' },
  'srv.tvl.bad': { en: 'That TV code isn\'t right. Scan the code on the TV again.', hi: 'यह टीवी कोड सही नहीं है। टीवी पर लगा कोड फिर से स्कैन करें।' },
  'srv.tvl.open': { en: 'Open the room you host first, then choose Show on TV from its menu and scan the TV again.', hi: 'पहले अपना होस्ट किया रूम खोलें, फिर उसके मेनू से "टीवी पर दिखाएँ" चुनें और टीवी को फिर से स्कैन करें।' },
} satisfies Record<string, Message>;
