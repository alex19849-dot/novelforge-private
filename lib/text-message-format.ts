/** Only paragraphs that might contain displayed texts are offered for repair. */
const ITALIC_SPAN = /(?<!\*)\*([^*\n]+)\*(?!\*)/g;
const TEXT_CUE = /\b(?:text(?:s|ed|ing)?|message(?:s|d)?|phone|screen|send(?:s|ing)?|sent|writes?|wrote|reply|replies|replied|three dots|hearts? that)\b/i;
const SENDER_LINE = /^[A-Z][A-Z .'-]{0,30}:\s/u;

export type MessageCandidate = { index: number; paragraph: string; context: string };
export type MessageRepair = { index: number; replacement: string };

function paragraphs(text: string): string[] { return text.split(/\r?\n[ \t]*\r?\n/); }

export function textMessageCandidates(text: string): MessageCandidate[] {
  const parts = paragraphs(text);
  return parts.flatMap((paragraph, index) => {
    if (SENDER_LINE.test(paragraph) || ![...paragraph.matchAll(ITALIC_SPAN)].length) return [];
    const nearby = parts.slice(Math.max(0, index - 2), Math.min(parts.length, index + 3)).join('\n\n');
    // The model decides whether this is a message or an inner thought. This is only a cheap filter.
    if (!TEXT_CUE.test(nearby)) return [];
    return [{ index, paragraph, context: nearby.slice(0, 1900) }];
  });
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).sort();
}

export function applyTextMessageRepairs(text: string, candidates: MessageCandidate[], repairs: MessageRepair[]): string {
  const parts = text.split(/(\r?\n[ \t]*\r?\n)/);
  if (repairs.length !== candidates.length || new Set(repairs.map(r => r.index)).size !== repairs.length) {
    throw new Error('The text-message check returned an incomplete set of paragraphs.');
  }
  const allowed = new Map(candidates.map(c => [c.index, c.paragraph]));
  for (const { index, replacement } of repairs) {
    const original = allowed.get(index);
    if (original === undefined || typeof replacement !== 'string' || !replacement.trim()) {
      throw new Error('The text-message check returned an invalid paragraph.');
    }
    if (replacement === original) continue;
    const labels = [...replacement.matchAll(/(?:^|\n\n)([A-Z][A-Z .'-]{0,30}):\s/g)].map(m => m[1]);
    if (!labels.length || /\*[^*\n]+\*/.test(replacement)) {
      throw new Error('A repaired text message still lacks a sender or contains italic markup.');
    }
    const originalWords = words(original.replace(/\*/g, ''));
    const repairedWords = words(replacement.replace(/(?:^|\n\n)[A-Z][A-Z .'-]{0,30}:\s/g, '\n\n'));
    if (JSON.stringify(originalWords) !== JSON.stringify(repairedWords)) {
      throw new Error('The text-message check changed the words of the prose.');
    }
    parts[index * 2] = replacement;
  }
  return parts.join('');
}
