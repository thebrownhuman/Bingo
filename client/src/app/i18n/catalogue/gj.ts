import { Message } from '../types';

export const guestJoinMessages = {
  'gj.tag': { en: 'You\'re invited to play. Five lines wins.', hi: 'आपको खेलने का न्योता है। पाँच लाइन बनाने वाला जीतता है।' },
  'gj.invite': { en: 'Invite', hi: 'न्योता' },
  'gj.room': { en: 'Room', hi: 'रूम' },
  'gj.gone': { en: 'Room {code} is gone, so there is nothing left to join. Thanks for playing!', hi: 'रूम {code} अब नहीं है, इसलिए जुड़ने के लिए कुछ बचा नहीं। खेलने के लिए शुक्रिया!' },
  'gj.signIn': { en: 'Sign in with an account', hi: 'खाते से लॉग इन करें' },
  'gj.title': { en: 'Join as a guest', hi: 'मेहमान बनकर जुड़ें' },
  'gj.name': { en: 'Your name', hi: 'आपका नाम' },
  'gj.look': { en: 'Your look', hi: 'आपका लुक' },
  'gj.lookSub': { en: 'Pick an emoji for this game', hi: 'इस गेम के लिए इमोजी चुनें' },
  'gj.change': { en: 'Change', hi: 'बदलें' },
  'gj.joining': { en: 'Joining…', hi: 'जुड़ रहे हैं…' },
  'gj.join': { en: 'Join as guest', hi: 'मेहमान बनकर जुड़ें' },
  'gj.foot': { en: 'Guests play in this room only. Nothing is saved after the party.', hi: 'मेहमान सिर्फ़ इसी रूम में खेलते हैं। पार्टी के बाद कुछ सेव नहीं होता।' },
  'gj.otherCode': { en: 'Use a different room code', hi: 'दूसरा रूम कोड इस्तेमाल करें' },
  'srv.gj.joinFail': { en: 'Couldn\'t join that room.', hi: 'उस रूम में जुड़ नहीं सके।' },
} satisfies Record<string, Message>;
