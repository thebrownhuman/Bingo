import { BotLevel, PublicPlayer } from '../../core/models';

/** The levels, in picker order, with short and honest descriptions. */
export const BOT_LEVELS: readonly { level: BotLevel; label: string; detail: string }[] = [
  { level: 'easy', label: 'Easy', detail: 'Calls numbers at random. Relaxed, good for learning.' },
  { level: 'normal', label: 'Normal', detail: 'Calls the numbers that help its own board most.' },
  { level: 'hard', label: 'Hard', detail: 'Normal, plus an edge against predictable boards.' },
  { level: 'lethal', label: 'Lethal', detail: 'The strongest bot. No peeking, just very hard to beat.' },
];

export function botLevelLabel(level: BotLevel): string {
  return BOT_LEVELS.find((l) => l.level === level)?.label ?? level;
}

/** "Easy bot" for a bot seat, null for a person. */
export function botTag(player: Pick<PublicPlayer, 'bot'> | null | undefined): string | null {
  return player?.bot ? `${botLevelLabel(player.bot.level)} bot` : null;
}
