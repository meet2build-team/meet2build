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
