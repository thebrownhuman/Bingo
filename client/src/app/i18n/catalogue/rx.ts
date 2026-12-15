import { Message } from '../types';

export const reactionMessages = {
  'rx.send': { en: 'Send a reaction', hi: 'रिएक्शन भेजें' },
  'rx.with': { en: 'React with {label}', hi: '{label} रिएक्शन दें' },
  'rx.clap': { en: 'Clap', hi: 'ताली' },
  'rx.laugh': { en: 'Laugh', hi: 'हँसी' },
  'rx.wow': { en: 'Wow', hi: 'वाह' },
  'rx.fire': { en: 'Fire', hi: 'आग' },
  'rx.party': { en: 'Party', hi: 'पार्टी' },
  'rx.cry': { en: 'Cry', hi: 'रोना' },
} satisfies Record<string, Message>;
