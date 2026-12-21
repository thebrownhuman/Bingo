import { Message } from './types';
import { commonMessages } from './catalogue/common';
import { settingsNoticeMessages } from './catalogue/sn';
import { updateMessages } from './catalogue/upd';
import { lanMessages } from './catalogue/lan';
import { offlineMessages } from './catalogue/off';
import { godModeMessages } from './catalogue/gm';
import { avatarEditorMessages } from './catalogue/ae';
import { emojiPickerMessages } from './catalogue/ep';
import { tvMessages } from './catalogue/tv';
import { tvLandingMessages } from './catalogue/tvl';
import { boardSetupMessages } from './catalogue/bs';
import { leaderboardMessages } from './catalogue/lb';
import { dailyGuestMessages } from './catalogue/dg';
import { changePasswordMessages } from './catalogue/cp';
import { passwordRuleMessages } from './catalogue/pr';
import { guestJoinMessages } from './catalogue/gj';
import { guestNameMessages } from './catalogue/gn';
import { botLevelDialogMessages } from './catalogue/bld';
import { sessionMessages } from './catalogue/sess';
import { teamBoardMessages } from './catalogue/tb';
import { turnMessages } from './catalogue/turn';
import { reactionMessages } from './catalogue/rx';
import { tvPairMessages } from './catalogue/tvp';
import { qrMessages } from './catalogue/qr';
import { hintMessages } from './catalogue/hint';
import { inviteOnlineMessages } from './catalogue/io';
import { invitePopupMessages } from './catalogue/ip';
import { autoStartMessages } from './catalogue/as';
import { inviteMessages } from './catalogue/inv';
import { howToPlayMessages } from './catalogue/htp';
import { howItEndedMessages } from './catalogue/hie';
import { calledMessages } from './catalogue/ca';
import { coachMessages } from './catalogue/coach';
import { gameOverMessages } from './catalogue/go';
import { shareCardMessages } from './catalogue/sh';
import { menuMessages } from './catalogue/menu';
import { playerListMessages } from './catalogue/pl';
import { roomMessages } from './catalogue/room';
import { roomSettingsMessages } from './catalogue/rs';
import { seriesMessages } from './catalogue/series';
import { teamMessages } from './catalogue/team';
import { signInMessages } from './catalogue/signin';
import { profileMessages } from './catalogue/profile';
import { botMessages } from './catalogue/bots';
import { gamenightMessages } from './catalogue/gamenight';
import { dailyMessages } from './catalogue/daily';
import { installMessages } from './catalogue/install';
import { pdlgMessages } from './catalogue/pdlg';
import { statsMessages } from './catalogue/stats';
import { lobbyMessages } from './catalogue/lobby';
import { loginMessages } from './catalogue/login';
import { serverMessages } from './catalogue/server';
import { patternMessages } from './catalogue/pat';

/**
 * Every message of the app, English and Hindi side by side. Each area of the
 * app has its own file under `catalogue/`, with keys prefixed by that area
 * (`login.title` lives in `catalogue/login.ts`); this file only joins them.
 * Add a message there, never here. See docs/i18n.md.
 */
export const MESSAGES = {
  ...commonMessages,
  ...settingsNoticeMessages,
  ...patternMessages,
  ...updateMessages,
  ...lanMessages,
  ...offlineMessages,
  ...godModeMessages,
  ...avatarEditorMessages,
  ...emojiPickerMessages,
  ...tvMessages,
  ...tvLandingMessages,
  ...boardSetupMessages,
  ...leaderboardMessages,
  ...dailyGuestMessages,
  ...changePasswordMessages,
  ...passwordRuleMessages,
  ...guestJoinMessages,
  ...guestNameMessages,
  ...botLevelDialogMessages,
  ...sessionMessages,
  ...teamBoardMessages,
  ...turnMessages,
  ...reactionMessages,
  ...tvPairMessages,
  ...qrMessages,
  ...hintMessages,
  ...inviteOnlineMessages,
  ...invitePopupMessages,
  ...autoStartMessages,
  ...inviteMessages,
  ...howToPlayMessages,
  ...howItEndedMessages,
  ...calledMessages,
  ...coachMessages,
  ...gameOverMessages,
  ...shareCardMessages,
  ...menuMessages,
  ...playerListMessages,
  ...roomMessages,
  ...roomSettingsMessages,
  ...seriesMessages,
  ...teamMessages,
  ...signInMessages,
  ...profileMessages,
  ...botMessages,
  ...gamenightMessages,
  ...dailyMessages,
  ...installMessages,
  ...pdlgMessages,
  ...statsMessages,
  ...lobbyMessages,
  ...loginMessages,
  ...serverMessages,
} satisfies Record<string, Message>;

export type MessageKey = keyof typeof MESSAGES;

/** The base of every `<base>.one` / `<base>.other` pair, for `tn()`. */
type StripOne<K> = K extends `${infer B}.one` ? B : never;
export type PluralKey = StripOne<MessageKey>;
