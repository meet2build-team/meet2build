// The part of a transcript a task proposal came from, with a little text
// around it (#70). SourceExcerpt in src/components/source-excerpt.tsx shows it.

export type Excerpt = {
  before: string;
  quote: string;
  after: string;
  cutBefore: boolean;
  cutAfter: boolean;
};

// How many characters of context to show on each side of the quote.
const CONTEXT = 80;

// source_start and source_end count characters (code points) in the
// transcript version the analysis read, not in the latest version, so the
// caller passes that version's text. null means the analysis could not find
// the quote in the text: the proposal is unverified.
export function getExcerpt(
  text: string,
  start: number | null,
  end: number | null,
): Excerpt | null {
  if (start === null || end === null) {
    return null;
  }
  const chars = Array.from(text);
  if (start < 0 || end <= start || end > chars.length) {
    return null;
  }
  const from = Math.max(0, start - CONTEXT);
  const to = Math.min(chars.length, end + CONTEXT);
  return {
    before: chars.slice(from, start).join(""),
    quote: chars.slice(start, end).join(""),
    after: chars.slice(end, to).join(""),
    cutBefore: from > 0,
    cutAfter: to < chars.length,
  };
}
export type PassagePart = { text: string; quote: boolean };

export type Passage = {
  parts: PassagePart[];
  cutBefore: boolean;
  cutAfter: boolean;
};

export type SourceRange = { start: number; end: number };

export function getPassages(text: string, ranges: SourceRange[]): Passage[] {
  const chars = Array.from(text);
  const valid = ranges
    .filter((range) => range.start >= 0 && range.end > range.start && range.end <= chars.length)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  // Overlapping quotes are marked as one.
  const merged: SourceRange[] = [];
  for (const range of valid) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  const groups: SourceRange[][] = [];
  for (const range of merged) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (group && previous && range.start - CONTEXT <= previous.end + CONTEXT) {
      group.push(range);
    } else {
      groups.push([range]);
    }
  }

  return groups.map((group) => {
    const from = Math.max(0, group[0].start - CONTEXT);
    const to = Math.min(chars.length, group[group.length - 1].end + CONTEXT);
    const parts: PassagePart[] = [];
    let at = from;

    for (const range of group) {
      if (range.start > at) parts.push({ text: chars.slice(at, range.start).join(""), quote: false });
      parts.push({ text: chars.slice(range.start, range.end).join(""), quote: true });
      at = range.end;
    }
    if (to > at) parts.push({ text: chars.slice(at, to).join(""), quote: false });

    return { parts, cutBefore: from > 0, cutAfter: to < chars.length };
  });
}
