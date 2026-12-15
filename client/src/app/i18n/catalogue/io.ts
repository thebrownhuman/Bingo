import { Message } from '../types';

export const inviteOnlineMessages = {
  'io.none': { en: 'No one else is online right now', hi: 'अभी और कोई ऑनलाइन नहीं है' },
  'io.invited.one': { en: 'Invited {n} player', hi: '{n} खिलाड़ी को बुलाया' },
  'io.invited.other': { en: 'Invited {n} players', hi: '{n} खिलाड़ियों को बुलाया' },
  'io.button': { en: 'Invite everyone online', hi: 'ऑनलाइन सबको बुलाएँ' },
  'io.tryAgain': { en: 'Try again in {time}', hi: '{time} बाद फिर कोशिश करें' },
  'srv.io.send': { en: 'Could not send the invite.', hi: 'इन्वाइट नहीं भेजा जा सका।' },
} satisfies Record<string, Message>;
