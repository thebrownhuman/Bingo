import { Message } from '../types';

export const boardSetupMessages = {
  'bs.position': { en: 'row {row}, column {col}', hi: 'पंक्ति {row}, कॉलम {col}' },
  'bs.title': { en: 'Arrange your board', hi: 'अपना कार्ड सजाएँ' },
  'bs.help': { en: 'Tap two numbers to swap them, or drag one onto another.', hi: 'दो नंबर दबाकर उन्हें बदलें, या एक को दूसरे पर खींचें।' },
  'bs.swapBefore': { en: 'Swap', hi: 'बदलें:' },
  'bs.swapAfter': { en: 'with…', hi: 'किसके साथ…' },
  'bs.aria': { en: 'Your board, arrange mode', hi: 'आपका कार्ड, सजाने का मोड' },
  'bs.shuffle': { en: 'Shuffle', hi: 'मिलाएँ' },
  'bs.numbers': { en: 'Numbers 1 to {n}, each once.', hi: '1 से {n} तक के नंबर, हर एक बार।' },
  'bs.ready': { en: 'I\'m ready', hi: 'मैं तैयार हूँ' },
  'bs.hint': { en: 'You can rearrange until the game starts.', hi: 'गेम शुरू होने तक आप दोबारा सजा सकते हैं।' },
  'bs.nowSize': { en: 'The board is now {n} by {n}', hi: 'कार्ड अब {n} × {n} का है' },
  'bs.shuffled': { en: 'Board shuffled', hi: 'कार्ड मिला दिया गया' },
  'bs.cleared': { en: 'Selection cleared', hi: 'चुनाव हटा दिया गया' },
  'bs.cell': { en: 'Number {value}, {pos}', hi: 'नंबर {value}, {pos}' },
  'bs.cellSelected': { en: 'Number {value}, {pos}, selected', hi: 'नंबर {value}, {pos}, चुना हुआ' },
  'bs.swapped': { en: 'Swapped {a} and {b}', hi: '{a} और {b} बदल गए' },
  'bs.selected': { en: '{n} selected. Choose a number to swap with.', hi: '{n} चुना गया। बदलने के लिए दूसरा नंबर चुनें।' },
  'bs.moving': { en: 'Moving {n}. Drop it on another number to swap.', hi: '{n} को खींच रहे हैं। बदलने के लिए इसे दूसरे नंबर पर छोड़ें।' },
} satisfies Record<string, Message>;
