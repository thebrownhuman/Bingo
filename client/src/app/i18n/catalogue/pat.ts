import { Message } from '../types';

/** Patterns: the winning shape the host picks (core/patterns.ts). */
export const patternMessages = {
  'pat.classic': { en: 'Classic', hi: 'क्लासिक' },
  'pat.corners': { en: 'Four corners', hi: 'चारों कोने' },
  'pat.x': { en: 'X', hi: 'X' },
  'pat.plus': { en: 'Plus', hi: 'प्लस' },
  'pat.frame': { en: 'Frame', hi: 'फ़्रेम' },
  'pat.full': { en: 'Full house', hi: 'फ़ुल हाउस' },
  'pat.label': { en: 'Pattern', hi: 'पैटर्न' },
  'pat.pickLabel': { en: 'Pattern: {name}', hi: 'पैटर्न: {name}' },
  'pat.noteClassic': { en: '{n} lines win: rows, columns or diagonals.', hi: '{n} लाइन पूरी करने पर जीत: पंक्ति, कॉलम या तिरछी।' },
  'pat.note': { en: 'Mark all {n} cells of the shape to win.', hi: 'जीतने के लिए आकार के सभी {n} खाने काटें।' },
  'pat.ofCells': { en: 'of {max} cells', hi: '/ {max} खाने' },
  'pat.boardCells': { en: 'Your board. {n} of {max} pattern cells marked.', hi: 'आपका कार्ड। पैटर्न के {max} में से {n} खाने कटे।' },
  'pat.cellsOf': { en: '{n} of {max} cells', hi: '{max} में से {n} खाने' },
  'pat.toWin': { en: '{name} to win', hi: 'जीत के लिए {name}' },
  'pat.wonWith': { en: 'Pattern: {name}', hi: 'पैटर्न: {name}' },
  'pat.cellInPattern': { en: ', in the pattern', hi: ', पैटर्न में' },
  // Rival toasts are built in English (components/edge-effects) and shown through `tr`.
  'srv.patRival': { en: '{name} needs one more cell!', hi: '{name} को बस एक खाना और चाहिए!' },
  'srv.patRivalDetail': { en: 'One more pattern cell and they win.', hi: 'पैटर्न का एक खाना और, और वे जीत जाएँगे।' },
  'srv.rivalLines': { en: '{name} has {n} lines!', hi: '{name} की {n} लाइनें पूरी!' },
  'srv.rivalLinesDetail': { en: 'One more line and they win.', hi: 'एक लाइन और, और वे जीत जाएँगे।' },
} satisfies Record<string, Message>;
