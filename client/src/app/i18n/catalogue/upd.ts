import { Message } from '../types';

export const updateMessages = {
  'upd.title': { en: 'New version available', hi: 'नया वर्ज़न उपलब्ध है' },
  'upd.detail': { en: 'Tap Reload to update.', hi: 'अपडेट करने के लिए "रीलोड" दबाएँ।' },
  'upd.reload': { en: 'Reload', hi: 'रीलोड' },
  'srv.push.fail': { en: 'Couldn\'t turn on alerts. Try again.', hi: 'अलर्ट चालू नहीं हो सके। फिर कोशिश करें।' },
  'srv.unexpected': { en: 'Unexpected reply from the server.', hi: 'सर्वर से अनपेक्षित जवाब मिला।' },
} satisfies Record<string, Message>;
