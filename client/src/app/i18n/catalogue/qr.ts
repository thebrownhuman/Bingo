import { Message } from '../types';

export const qrMessages = {
  'qr.title': { en: 'Scan to join', hi: 'स्कैन करके शामिल हों' },
  'qr.intro': { en: 'Scan the room\'s QR code to join the party.', hi: 'पार्टी में शामिल होने के लिए रूम का QR कोड स्कैन करें।' },
  'qr.preview': { en: 'Camera preview', hi: 'कैमरा प्रिव्यू' },
  'qr.tryAgain': { en: 'Try again', hi: 'फिर कोशिश करें' },
  'qr.typeInstead': { en: 'Type the code instead', hi: 'कोड टाइप करें' },
  'qr.insteadRoom': { en: 'type the room code instead', hi: 'रूम कोड टाइप करें' },
  'qr.starting': { en: 'Starting the camera…', hi: 'कैमरा शुरू हो रहा है…' },
  'qr.scanning': { en: 'Point your camera at the QR code on the host\'s screen.', hi: 'अपना कैमरा होस्ट की स्क्रीन पर लगे QR कोड की ओर करें।' },
  'qr.denied': { en: 'Camera access is blocked. Allow the camera for this site in your browser settings, or {instead}.', hi: 'कैमरा बंद है। ब्राउज़र सेटिंग में इस साइट के लिए कैमरा चालू करें, या {instead}।' },
  'qr.noCamera': { en: 'No camera found on this device. {Instead}.', hi: 'इस डिवाइस में कैमरा नहीं मिला। {Instead}।' },
  'qr.busy': { en: 'The camera is busy in another app. Close that app and try again, or {instead}.', hi: 'कैमरा दूसरे ऐप में चल रहा है। उस ऐप को बंद करके फिर कोशिश करें, या {instead}।' },
  'qr.insecure': { en: 'The camera only works on a secure (https) connection. {Instead}.', hi: 'कैमरा सिर्फ़ सुरक्षित (https) कनेक्शन पर चलता है। {Instead}।' },
  'qr.unsupported': { en: 'This browser can\'t use the camera here. {Instead}.', hi: 'यह ब्राउज़र यहाँ कैमरा इस्तेमाल नहीं कर सकता। {Instead}।' },
  'qr.decoder': { en: 'Couldn\'t load the QR scanner. {Instead}.', hi: 'QR स्कैनर लोड नहीं हो सका। {Instead}।' },
  'qr.failed': { en: 'Couldn\'t start the camera. Try again, or {instead}.', hi: 'कैमरा शुरू नहीं हो सका। फिर कोशिश करें, या {instead}।' },
  'qr.notOurs': { en: 'That\'s not a Bingo room code. Point at the QR code in the Bingo room.', hi: 'यह Bingo रूम का कोड नहीं है। Bingo रूम में लगे QR कोड की ओर कैमरा करें।' },
} satisfies Record<string, Message>;
