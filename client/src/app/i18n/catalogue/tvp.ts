import { Message } from '../types';

export const tvPairMessages = {
  'tvp.title': { en: 'Show on TV', hi: 'टीवी पर दिखाएँ' },
  'tvp.openBefore': { en: 'On the TV or big screen, open', hi: 'टीवी या बड़ी स्क्रीन पर खोलें' },
  'tvp.openAfter': { en: '— then scan its code here.', hi: '— फिर उसका कोड यहाँ स्कैन करें।' },
  'tvp.showing.one': { en: 'Showing on {n} TV', hi: '{n} टीवी पर दिख रहा है' },
  'tvp.showing.other': { en: 'Showing on {n} TVs', hi: '{n} टीवी पर दिख रहा है' },
  'tvp.scan': { en: 'Scan the TV\'s code', hi: 'टीवी का कोड स्कैन करें' },
  'tvp.typeCode': { en: 'Or type the code on the TV', hi: 'या टीवी पर दिखा कोड टाइप करें' },
  'tvp.pair': { en: 'Pair', hi: 'जोड़ें' },
  'tvp.stop': { en: 'Stop showing on TV', hi: 'टीवी पर दिखाना बंद करें' },
  'tvp.scanTitle': { en: 'Scan the TV', hi: 'टीवी स्कैन करें' },
  'tvp.scanIntro': { en: 'Scan the QR code on the TV to show this room there.', hi: 'इस रूम को टीवी पर दिखाने के लिए टीवी पर लगा QR कोड स्कैन करें।' },
  'tvp.scanPrompt': { en: 'Point your camera at the QR code on the TV.', hi: 'अपना कैमरा टीवी पर लगे QR कोड की ओर करें।' },
  'tvp.rejected': { en: 'That\'s not a Bingo TV code. Point at the QR code on the TV.', hi: 'यह Bingo टीवी कोड नहीं है। टीवी पर लगे QR कोड की ओर कैमरा करें।' },
  'tvp.insteadTv': { en: 'type the TV code instead', hi: 'टीवी का कोड टाइप करें' },
  'tvp.typeHint': { en: 'Type the 8 letters and numbers shown on the TV.', hi: 'टीवी पर दिखे 8 अक्षर और अंक टाइप करें।' },
  'tvp.stopped': { en: 'Stopped showing on TV', hi: 'टीवी पर दिखाना बंद किया' },
  'tvp.shown': { en: 'Showing on TV', hi: 'टीवी पर दिख रहा है' },
  'srv.tvp.stop': { en: 'Couldn\'t stop showing on TV.', hi: 'टीवी पर दिखाना बंद नहीं हो सका।' },
  'srv.tvp.pair': { en: 'That TV code didn\'t work.', hi: 'यह टीवी कोड काम नहीं किया।' },
} satisfies Record<string, Message>;
