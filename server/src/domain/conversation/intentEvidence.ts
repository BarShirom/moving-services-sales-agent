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
  table: /שולח(?:ן|נות)/u,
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

// Give each qualifier one home. A conjunction attached to a noun starts
// that subject, while a new instruction or preposed qualifier starts earlier.
// Keep the original mention offsets for matching literal proposal evidence.
export function itemSpans(clause: string) {
  const found = mentions(clause);
  const cuts = found.map(({ start }, i) => {
    if (!i) return 0;
    const end = found[i - 1].end;
    const gap = clause.slice(end, start);
    const connector = /\s(?:ו(?:את|גם|אולי|כנראה|יתכן|ייתכן)|ו?בלי|ו?ללא|לגבי|אל|לא להעביר|תוסיפו|תוציאו|להוסיף|להעביר|להסיר|תסירו|תעבירו|או)(?=\s)/u.exec(gap);
    if (connector) return end + connector.index;
    if (clause[start] === 'ו') return start;
    const prefix = /\s(?:(?:אולי|כנראה|ייתכן|יתכן) (?:גם |את )|גם |את |ו\S+ |ו?\d+ )/u.exec(gap);
    return prefix ? end + prefix.index : start;
  });
  return found.map(({ start, end, type }, i) => ({
    type, noun: clause.slice(start, end),
    before: clause.slice(cuts[i], start).trim(),
    after: clause.slice(end, cuts[i + 1]).trim(),
  }));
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
