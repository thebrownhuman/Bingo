import { Message } from '../types';

/** The "Share result" button on the result screen and the picture it makes (core/share-card.ts). */
export const shareCardMessages = {
  'share.button': { en: 'Share result', hi: 'नतीजा शेयर करें' },
  'share.title': { en: 'Bingo Party', hi: 'Bingo Party' },
  'share.winners': { en: 'Winners: {names}', hi: 'विजेता: {names}' },
  'share.winner': { en: 'Winner: {names}', hi: 'विजेता: {names}' },
  'share.noWinner': { en: 'Nobody finished', hi: 'किसी की लाइनें पूरी नहीं हुईं' },
  'share.place': { en: 'Your place: {rank} of {total}', hi: 'आपकी जगह: {total} में से {rank}' },
  'share.calls.one': { en: '{n} call', hi: '{n} कॉल' },
  'share.calls.other': { en: '{n} calls', hi: '{n} कॉल' },
  'share.yourBoard': { en: 'My board', hi: 'मेरा कार्ड' },
  'share.shared': { en: 'Result shared.', hi: 'नतीजा शेयर हो गया।' },
  'share.saved': { en: 'Result picture saved to your device.', hi: 'नतीजे की तस्वीर आपके डिवाइस में सेव हो गई।' },
  'share.failed': { en: 'Could not make the picture. Try again.', hi: 'तस्वीर नहीं बन पाई। फिर कोशिश करें।' },
} satisfies Record<string, Message>;
