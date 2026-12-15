import { Message } from '../types';

export const installMessages = {
  'install.title': { en: 'Play it like an app', hi: 'ऐप की तरह खेलें' },
  'install.sub': { en: 'Add Bingo Party to your home screen. It opens full screen, no app store needed.', hi: 'Bingo Party को होम स्क्रीन पर जोड़ें। यह फ़ुल स्क्रीन में खुलता है, ऐप स्टोर की ज़रूरत नहीं।' },
  'install.button': { en: 'Install app', hi: 'ऐप इंस्टॉल करें' },
  'install.addHome': { en: 'Add to Home Screen', hi: 'होम स्क्रीन पर जोड़ें' },
  'install.opens': { en: 'Bingo Party then opens full screen, like an app.', hi: 'फिर Bingo Party ऐप की तरह फ़ुल स्क्रीन में खुलेगा।' },
  'install.tapShare': { en: 'Tap Share', hi: 'शेयर दबाएँ' },
  'install.safariAfter': { en: ' (on newer iPhones it\'s under the ••• button), then', hi: ' (नए iPhone में यह ••• बटन के नीचे होता है), फिर' },
  'install.chromeAfter': { en: ' in the address bar, then', hi: ' (एड्रेस बार में), फिर' },
  'install.firefoxAfter': { en: ' in the address bar (or the menu, then Share), then', hi: ' (एड्रेस बार में, या मेन्यू से शेयर), फिर' },
  'install.edgeBefore': { en: 'Tap the menu (•••) at the bottom, then Share', hi: 'नीचे मेन्यू (•••) दबाएँ, फिर शेयर' },
  'install.edgeAfter': { en: ', then', hi: ', फिर' },
  'install.otherBefore': { en: 'To add it to your home screen, open this page in Safari, then tap Share', hi: 'होम स्क्रीन पर जोड़ने के लिए यह पेज Safari में खोलें, फिर शेयर दबाएँ' },
  'install.otherAfter': { en: ' and', hi: ' और' },
} satisfies Record<string, Message>;
