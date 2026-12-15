import { Message } from '../types';

export const inviteMessages = {
  'inv.copied': { en: 'Invite link copied', hi: 'इन्वाइट लिंक कॉपी हो गया' },
  'inv.copyFail': { en: 'Couldn\'t copy the link', hi: 'लिंक कॉपी नहीं हो सका' },
  'inv.shareTitle': { en: 'Join my Bingo party', hi: 'मेरी Bingo पार्टी में आइए' },
  'inv.shareText': { en: 'Join my Bingo party — room {code}', hi: 'मेरी Bingo पार्टी में आइए — रूम {code}' },
  'inv.shareFail': { en: 'Couldn\'t share', hi: 'शेयर नहीं हो सका' },
  'inv.sendLink': { en: 'Send this link: {link}', hi: 'यह लिंक भेजें: {link}' },
  'inv.qrLabel': { en: 'QR code for the invite link to room {code}', hi: 'रूम {code} के इन्वाइट लिंक का QR कोड' },
  'inv.qrFail': { en: 'Couldn\'t draw the QR code. Share the link instead.', hi: 'QR कोड नहीं बन सका। इसके बजाय लिंक शेयर करें।' },
  'inv.codeLabel': { en: 'Room code {code}', hi: 'रूम कोड {code}' },
  'inv.title': { en: 'Invite friends', hi: 'दोस्तों को बुलाएँ' },
  'inv.sub': { en: 'Share the code or link, or let friends scan the QR.', hi: 'कोड या लिंक शेयर करें, या दोस्तों से QR स्कैन करवाएँ।' },
  'inv.link': { en: 'Invite link', hi: 'इन्वाइट लिंक' },
  'inv.showQr': { en: 'Show QR', hi: 'QR दिखाएँ' },
  'inv.inviteTo': { en: 'Invite to {code}', hi: '{code} में बुलाएँ' },
} satisfies Record<string, Message>;
