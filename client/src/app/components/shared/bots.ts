import { BotLevel, PublicPlayer } from '../../core/models';
import { MessageKey } from '../../i18n/messages';
import { translate } from '../../i18n/translate';
import { Lang } from '../../i18n/types';

/** The levels, in picker order, with short and honest descriptions. */
export const BOT_LEVELS: readonly { level: BotLevel; label: string; detail: string; labelKey: MessageKey; detailKey: MessageKey }[] = [
  { level: 'easy', label: 'Easy', detail: 'Calls numbers at random. Relaxed, good for learning.', labelKey: 'bot.easy', detailKey: 'bot.easyDetail' },
  { level: 'normal', label: 'Normal', detail: 'Calls the numbers that help its own board most.', labelKey: 'bot.normal', detailKey: 'bot.normalDetail' },
  { level: 'hard', label: 'Hard', detail: 'Normal, plus an edge against predictable boards.', labelKey: 'bot.hard', detailKey: 'bot.hardDetail' },
  { level: 'lethal', label: 'Lethal', detail: 'The strongest bot. No peeking, just very hard to beat.', labelKey: 'bot.lethal', detailKey: 'bot.lethalDetail' },
];

export function botLevelLabel(level: BotLevel, lang: Lang = 'en'): string {
  const l = BOT_LEVELS.find((x) => x.level === level);
  return l ? translate(lang, l.labelKey) : level;
}

/** "Easy bot" for a bot seat, null for a person. */
export function botTag(player: Pick<PublicPlayer, 'bot'> | null | undefined, lang: Lang = 'en'): string | null {
  return player?.bot ? translate(lang, 'bot.tag', { level: botLevelLabel(player.bot.level, lang) }) : null;
}
