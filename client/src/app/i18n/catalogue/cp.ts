import { Message } from '../types';

export const changePasswordMessages = {
  'cp.tag': { en: 'One more step before you play.', hi: 'खेलने से पहले एक कदम और।' },
  'cp.why': { en: 'Your password was set for you. Choose your own to keep playing.', hi: 'आपका पासवर्ड आपके लिए रखा गया था। खेलते रहने के लिए अपना पासवर्ड चुनें।' },
  'cp.title': { en: 'Choose a new password', hi: 'नया पासवर्ड चुनें' },
  'cp.signedInAs': { en: 'Signed in as', hi: 'लॉग इन:' },
  'cp.current': { en: 'Current password', hi: 'मौजूदा पासवर्ड' },
  'cp.currentHint': { en: 'The one you just signed in with.', hi: 'जिससे आपने अभी लॉग इन किया।' },
  'cp.new': { en: 'New password', hi: 'नया पासवर्ड' },
  'cp.confirm': { en: 'Confirm new password', hi: 'नया पासवर्ड दोबारा डालें' },
  'cp.saving': { en: 'Saving…', hi: 'सेव हो रहा है…' },
  'cp.save': { en: 'Save and continue', hi: 'सेव करें और आगे बढ़ें' },
  'cp.signOut': { en: 'Sign out', hi: 'लॉग आउट' },
  'cp.changed': { en: 'Password changed', hi: 'पासवर्ड बदल गया' },
  'cp.changedSub': { en: 'Use your new password from now on.', hi: 'अब से नया पासवर्ड इस्तेमाल करें।' },
  'srv.cp.fail': { en: 'Could not change your password. Try again.', hi: 'आपका पासवर्ड बदला नहीं जा सका। फिर कोशिश करें।' },
  'srv.cp.enterCurrent': { en: 'Enter your current password.', hi: 'अपना मौजूदा पासवर्ड डालें।' },
  'srv.cp.enterNew': { en: 'Enter a new password.', hi: 'नया पासवर्ड डालें।' },
  'srv.cp.different': { en: 'Choose a password that is different from your current one.', hi: 'ऐसा पासवर्ड चुनें जो मौजूदा से अलग हो।' },
  'srv.cp.mismatch': { en: 'New passwords do not match.', hi: 'नए पासवर्ड मेल नहीं खाते।' },
} satisfies Record<string, Message>;
