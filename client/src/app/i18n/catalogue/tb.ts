import { Message } from '../types';

export const teamBoardMessages = {
  'tb.labelMarked': { en: '{name}\'s board: {lines}. Marked: {list}.', hi: '{name} का कार्ड: {lines}। निशान लगे: {list}।' },
  'tb.labelNone': { en: '{name}\'s board: {lines}. Nothing marked yet.', hi: '{name} का कार्ड: {lines}। अभी कुछ निशान नहीं लगा।' },
  'tb.quitGame': { en: 'Quit this game.', hi: 'इस गेम से बाहर हो गए।' },
  'tb.aria': { en: 'Teammates\' boards', hi: 'टीम के साथियों के कार्ड' },
  'tb.quitLines': { en: 'Quit · {n} of {max} lines', hi: 'बाहर · {max} में से {n} लाइन' },
  'tb.swipe': { en: 'Swipe for the next board.', hi: 'अगला कार्ड देखने के लिए स्वाइप करें।' },
  'tb.none': { en: 'Your teammates\' boards show here once the game is under way.', hi: 'गेम शुरू होने पर आपके साथियों के कार्ड यहाँ दिखेंगे।' },
  'tb.done': { en: 'Done', hi: 'हो गया' },
  'tb.teamBoards': { en: '{team} boards', hi: '{team} के कार्ड' },
  'tb.boards': { en: 'Team boards', hi: 'टीम के कार्ड' },
} satisfies Record<string, Message>;
