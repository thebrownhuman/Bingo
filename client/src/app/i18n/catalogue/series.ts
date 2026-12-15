import { Message } from '../types';

export const seriesMessages = {
  'ser.bo3': { en: 'Best of 3', hi: '3 में से सर्वश्रेष्ठ' },
  'ser.bo5': { en: 'Best of 5', hi: '5 में से सर्वश्रेष्ठ' },
  'ser.bo3Short': { en: 'Bo3', hi: '3 में' },
  'ser.bo5Short': { en: 'Bo5', hi: '5 में' },
  'ser.gameOf': { en: 'Game {n} of {of}', hi: 'गेम {n} / {of}' },
  'ser.gameBest': { en: 'Game {n} · best of {of}', hi: 'गेम {n} · {of} में से सर्वश्रेष्ठ' },
  'ser.teamWins': { en: '{team} team wins the series {score}', hi: '{team} टीम ने सीरीज़ जीती, {score}' },
  'ser.share': { en: '{names} share the series {score}', hi: '{names} ने सीरीज़ साझा की, {score}' },
  'ser.youWin': { en: 'You win the series {score}', hi: 'आपने सीरीज़ जीती, {score}' },
  'ser.wins': { en: '{name} wins the series {score}', hi: '{name} ने सीरीज़ जीती, {score}' },
  'ser.leftParen': { en: '(left)', hi: '(छोड़ गए)' },
  'ser.label': { en: 'Best of {of} series, first to {target} wins.', hi: '{of} में से सर्वश्रेष्ठ सीरीज़, पहले {target} जीत वाला जीतेगा।' },
  'ser.noGames': { en: 'No games yet.', hi: 'अभी कोई गेम नहीं।' },
  'ser.champion': { en: 'Champion', hi: 'चैंपियन' },
  'ser.left': { en: 'left', hi: 'छोड़ गए' },
  'ser.winUnit.one': { en: 'win', hi: 'जीत' },
  'ser.winUnit.other': { en: 'wins', hi: 'जीत' },
  'ser.caption': { en: 'Best of {of} series score, first to {target} wins', hi: '{of} में से सर्वश्रेष्ठ सीरीज़ का स्कोर, पहले {target} जीत वाला जीतेगा' },
} satisfies Record<string, Message>;
