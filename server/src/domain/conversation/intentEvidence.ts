import type { ConversationIntent } from '../extraction/types.js';
import type { PossibleItem } from './targetedReply.js';

// Mention offsets refer to the original text, including Hebrew clitics and whitespace.
// Multiple mentions of the same type must be considered before making a decision.
const nouns: Record<PossibleItem, RegExp> = {
  refrigerator: /מקרר(?:ים)?/u,
  box: /ארגז(?:ים)?(?!\s+מצעים)|קרטו(?:ן|נים)/u,
  wardrobe: /ארו(?:ן|נות)/u,
  bed: /מיט(?:ה|ת|ות)/u,
  dresser: /שיד(?:ה|ת|ות)/u,
  sofa: /ספ(?:ה|ת|ות)/u,
  chair: /כיסא(?:ות)?|כסא(?:ות)?/u,
  washing_machine: /מכונ(?:ת|ות)\s+ה?כביסה|מכונה/u,
  television: /טל(?:וויה|ויזיה|וויזיה|ביזיה)|מסך(?!\s+מחשב)(?:\s+טלוויזיה)?/u,
};
const patterns = Object.entries(nouns).map(([type, noun]) =>
  [type as PossibleItem, new RegExp('(?<!\\p{L})ו?ש?[בלמ]?ה?(?:' + noun.source + ')(?!\\p{L})', 'gu')] as const);

export function mentions(clause: string) {
  return patterns.flatMap(([type, re]) => Array.from(clause.matchAll(re), match =>
    ({ type, start: match.index, end: match.index + match[0].length })))
    .sort((a, b) => a.start - b.start);
}

// Retain question marks and decimal separators. Splitting before an independent
// instruction separates a negated request from the next affirmative one.
const boundary = /[;\n\r!！،؛…–—]+|(?<!\d)[.,:]|[.,:](?!\d)|(?<=[?？])\s*|\s+(?:אבל|אלא|אך|ולכן)\s+|\s+ו(?=(?:אל |לא |ת(?:חז|תקשר|וסיפ|וריד|סיר|עביר|וציא|ובילו)|קחו |אשמח |אפשר |כמה |האם |בבקשה ))/u;

export function clausesOf(text: string) {
  return text.split(boundary).map(part => part.trim()).filter(Boolean);
}

// Validation already guarantees literal evidence from this turn. Match its unique
// interval BEFORE normalizing whitespace. A cross-clause proposal can follow its
// named item, but never copy a request to a neighbouring, potentially negated clause.
export function evidenceByClause(text: string, proposals: readonly ConversationIntent[]) {
  let cursor = 0;
  const clauses = clausesOf(text).map(part => {
    const start = text.indexOf(part, cursor);
    cursor = start + part.length;
    return { start, end: cursor, text: part, proposals: [] as ConversationIntent[] };
  });
  for (const proposal of proposals) {
    const { evidence, item } = proposal;
    const start = text.indexOf(evidence);
    if (!evidence || start < 0 || text.indexOf(evidence, start + 1) >= 0) continue;
    const end = start + evidence.length;
    const touched = clauses.filter(c => c.start < end && start < c.end);
    if (touched.length === 1) {
      touched[0].proposals.push(proposal);
    } else if (item && proposal.kind === 'possible') {
      // Only a protective proposal may span clauses. Confirmation, withdrawal
      // and workflow requests still need clear local evidence.
      const anchors = mentions(evidence).filter(m => m.type === item);
      if (anchors.length !== 1) continue;
      touched.find(c => c.start <= start + anchors[0].start && start + anchors[0].end <= c.end)
        ?.proposals.push(proposal);
    }
  }
  return clauses;
}
