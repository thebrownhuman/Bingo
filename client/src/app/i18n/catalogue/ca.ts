import { Message } from '../types';

export const calledMessages = {
  'ca.you': { en: 'you', hi: 'आप' },
  'ca.left': { en: 'a player who left', hi: 'जो खिलाड़ी चला गया' },
  'ca.autoYou': { en: 'auto-called for you', hi: 'आपके लिए अपने आप बुलाया' },
  'ca.autoFor': { en: 'auto-called for {who}', hi: '{who} के लिए अपने आप बुलाया' },
  'ca.byYou': { en: 'called by you', hi: 'आपने बुलाया' },
  'ca.by': { en: 'called by {who}', hi: '{who} ने बुलाया' },
  'ca.label': { en: 'Called numbers', hi: 'बुलाए गए नंबर' },
  'ca.none': { en: 'No numbers called yet', hi: 'अभी कोई नंबर नहीं बुलाया गया' },
  'ca.earlier': { en: 'Earlier calls, newest first', hi: 'पहले की कॉल, सबसे नई ऊपर' },
  'ca.showAll': { en: '{n} of {max} called. Show all calls', hi: '{max} में से {n} बुलाए गए। सारी कॉल देखें' },
  'ca.of': { en: 'of {max}', hi: '/ {max}' },
  'ca.allCalls': { en: 'All calls', hi: 'सारी कॉल' },
  'ca.countOf': { en: '{n} of {max} called', hi: '{max} में से {n} बुलाए गए' },
  'ca.order': { en: 'In call order, oldest first.', hi: 'कॉल के क्रम में, सबसे पुरानी पहले।' },
  'ca.youCalled': { en: 'You called', hi: 'आपने बुलाया' },
  'ca.others': { en: 'Others', hi: 'दूसरों ने' },
  'ca.autoCalled': { en: 'Auto-called', hi: 'अपने आप बुलाया' },
  'ca.noneYet': { en: 'No numbers called yet.', hi: 'अभी कोई नंबर नहीं बुलाया गया।' },
} satisfies Record<string, Message>;
