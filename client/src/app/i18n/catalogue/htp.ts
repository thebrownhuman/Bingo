import { Message } from '../types';

export const howToPlayMessages = {
  'htp.thisRoom': { en: 'This room', hi: 'यह रूम' },
  'htp.s1h': { en: 'Get 2 to 8 players in a room', hi: 'रूम में 2 से 8 खिलाड़ी जोड़ें' },
  'htp.s1': { en: 'Anyone the admin added can host. Share the 4-character code, link or QR.', hi: 'एडमिन ने जिसे जोड़ा है, वह होस्ट बन सकता है। 4 अक्षर का कोड, लिंक या QR शेयर करें।' },
  'htp.s2h': { en: 'Arrange your board', hi: 'अपना कार्ड सजाएँ' },
  'htp.s2': { en: 'Numbers 1 to 25 on a 5×5 grid, or 1 to 36 on 6×6 when the host picks the bigger board. Tap two to swap, drag, or shuffle. Then tap I\'m ready.', hi: '5×5 ग्रिड पर 1 से 25 तक के नंबर, या होस्ट बड़ा कार्ड चुने तो 6×6 पर 1 से 36 तक। दो नंबर छूकर अदला-बदली करें, खींचें या शफ़ल करें। फिर "मैं तैयार हूँ" दबाएँ।' },
  'htp.s3h': { en: 'Take turns calling', hi: 'बारी-बारी से नंबर बुलाएँ' },
  'htp.s3': { en: 'You have a set time to call any number: 30 seconds unless the host picks another (10 seconds in a Speed room). Everyone crosses it off their board. Run out of time and one is called for you.', hi: 'कोई भी नंबर बुलाने के लिए आपके पास तय समय होता है: 30 सेकंड, जब तक होस्ट कुछ और न चुने (स्पीड रूम में 10 सेकंड)। सब अपने कार्ड पर उसे काट देते हैं। समय निकल जाए तो आपके लिए एक नंबर अपने आप बुला दिया जाता है।' },
  'htp.s4h': { en: 'Finish lines, spell BINGO', hi: 'लाइनें पूरी करें, BINGO बनाएँ' },
  'htp.s4': { en: 'Each full row, column or diagonal earns a letter. Five lines wins (six on 6×6). Same call, two boards done? You share the win.', hi: 'हर पूरी पंक्ति, कॉलम या डायगोनल से एक अक्षर मिलता है। पाँच लाइनें पूरी करने पर जीत (6×6 पर छह)। एक ही कॉल पर दो कार्ड पूरे हों तो जीत बँट जाती है।' },
  'htp.s4p': { en: 'Or the host picks a pattern (Four corners, X, Plus, Frame, Full house): then the first to mark every cell of the outlined shape wins.', hi: 'या होस्ट कोई पैटर्न चुनता है (चारों कोने, X, प्लस, फ़्रेम, फ़ुल हाउस): तब जो पहले उस घिरे आकार के सारे खाने काटे, वह जीतता है।' },
  'htp.s5h': { en: 'Phone locked? You stay in', hi: 'फ़ोन लॉक हो गया? आप गेम में ही रहते हैं' },
  'htp.s5': { en: 'After 30 seconds you show as Away and your turns are called for you. Come back any time and you can still win. Before the game starts, you have 30 seconds to come back.', hi: '30 सेकंड बाद आप "दूर" दिखते हैं और आपकी बारी की कॉल अपने आप हो जाती है। कभी भी लौट आइए, आप अब भी जीत सकते हैं। गेम शुरू होने से पहले लौटने के लिए 30 सेकंड मिलते हैं।' },
  'htp.s6h': { en: 'Host tools', hi: 'होस्ट के औज़ार' },
  'htp.s6': { en: 'The host can remove a player and end a game early. An ended game has no winner and goes back to setup.', hi: 'होस्ट किसी खिलाड़ी को हटा सकता है और गेम समय से पहले खत्म कर सकता है। खत्म किया गया गेम बिना विजेता के सेटअप पर लौट जाता है।' },
  'htp.gotIt': { en: 'Got it', hi: 'समझ गया' },
} satisfies Record<string, Message>;
