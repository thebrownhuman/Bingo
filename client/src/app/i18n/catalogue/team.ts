import { Message } from '../types';

export const teamMessages = {
  'team.red': { en: 'Red', hi: 'लाल' },
  'team.blue': { en: 'Blue', hi: 'नीला' },
  'team.tag': { en: '{team} team', hi: '{team} टीम' },
} satisfies Record<string, Message>;
