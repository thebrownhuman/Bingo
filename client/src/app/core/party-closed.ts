/**
 * What a guest sees when the host closes the party. The app shell puts it on
 * the room's join screen, which then shows a closed screen instead of the
 * join form. Its own tiny module so both lazy screens can share it.
 */
import { translate } from '../i18n/translate';

export const GUEST_HOST_CLOSED_MESSAGE = 'The host closed the party.';

/** True for the closed notice in any language. */
export function isHostClosedNotice(message: string | null): boolean {
  return message !== null && (message === GUEST_HOST_CLOSED_MESSAGE || message === translate('hi', 'sess.hostClosedGuest'));
}
