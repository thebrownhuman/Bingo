import { Message } from '../types';

export const pdlgMessages = {
  'pdlg.player': { en: 'Player', hi: 'खिलाड़ी' },
  'pdlg.noGames': { en: 'No games yet. Your wins and history show up here.', hi: 'अभी कोई गेम नहीं। आपकी जीत और हिस्ट्री यहाँ दिखेगी।' },
  'pdlg.loading': { en: 'Loading your games', hi: 'आपके गेम लोड हो रहे हैं' },
  'pdlg.changePassword': { en: 'Change password', hi: 'पासवर्ड बदलें' },
  'pdlg.current': { en: 'Current password', hi: 'मौजूदा पासवर्ड' },
  'pdlg.new': { en: 'New password', hi: 'नया पासवर्ड' },
  'pdlg.confirm': { en: 'Confirm new password', hi: 'नया पासवर्ड दोबारा लिखें' },
  'pdlg.changed': { en: 'Password changed. Your other devices were signed out.', hi: 'पासवर्ड बदल गया। आपके बाकी डिवाइस से लॉग आउट हो गया है।' },
  'pdlg.signOut': { en: 'Sign out', hi: 'लॉग आउट' },
  'srv.pdlg.loadGames': { en: 'Could not load your games.', hi: 'आपके गेम लोड नहीं हो सके।' },
  'srv.pdlg.needBoth': { en: 'Enter your current and new password.', hi: 'मौजूदा और नया पासवर्ड लिखें।' },
  'srv.pdlg.mismatch': { en: 'New passwords do not match.', hi: 'नए पासवर्ड मेल नहीं खाते।' },
} satisfies Record<string, Message>;
