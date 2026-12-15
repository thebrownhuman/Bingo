import { Message } from '../types';

export const autoStartMessages = {
  'as.announce.one': { en: 'Everyone\'s ready. The game starts in {n} second.', hi: 'सब तैयार हैं। गेम {n} सेकंड में शुरू होगा।' },
  'as.announce.other': { en: 'Everyone\'s ready. The game starts in {n} seconds.', hi: 'सब तैयार हैं। गेम {n} सेकंड में शुरू होगा।' },
  'as.hostHint': { en: 'Press Wait to hold it.', hi: 'रोकने के लिए "रुकें" दबाएँ।' },
  'as.startNow': { en: 'Start now', hi: 'अभी शुरू करें' },
  'as.wait': { en: 'Wait', hi: 'रुकें' },
  'as.startingIn': { en: 'Starting in {n}…', hi: '{n} में शुरू…' },
  'srv.as.hold': { en: 'Could not hold the countdown.', hi: 'काउंटडाउन नहीं रोका जा सका।' },
} satisfies Record<string, Message>;
