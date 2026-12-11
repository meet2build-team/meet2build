// Finds task proposals that probably describe the same task: similar titles
// or overlapping source excerpts. The comparison (#71) pairs the proposals of
// two runs with it, and the task review (#72) warns about possible
// duplicates. A backend duplicate check can replace it later.

export type ComparableProposal = {
  id: string;
  title: string;
  transcript_version_id: string;
  source_start: number | null;
  source_end: number | null;
  sources?: { start: number; end: number }[];
};

// Short words ("на", "за", "до", "със") carry no meaning for the comparison.
const MIN_WORD_LENGTH = 4;
// Bulgarian words change their ending ("презентация", "презентацията"), so
// only the beginning of each word is compared.
const STEM_LENGTH = 5;
// From this score up, two proposals are treated as the same task.
export const SIMILARITY_THRESHOLD = 0.5;

function stems(title: string): Set<string> {
  const words = title
    .toLocaleLowerCase("bg")
    // Latin and Cyrillic letters and digits; everything else separates words.
    .split(/[^0-9a-zа-яѐ-џ]+/)
    .filter((word) => Array.from(word).length >= MIN_WORD_LENGTH);
  return new Set(words.map((word) => Array.from(word).slice(0, STEM_LENGTH).join("")));
}

// The share of word stems the two titles have in common, from 0 to 1.
export function titleSimilarity(a: string, b: string): number {
  const left = stems(a);
  const right = stems(b);
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const stem of left) {
    if (right.has(stem)) {
      shared += 1;
    }
  }
  return shared / (left.size + right.size - shared);
}

function sourcesOf(proposal: ComparableProposal) {
  if (proposal.sources && proposal.sources.length > 0) {
    return proposal.sources;
  }
  return proposal.source_start === null || proposal.source_end === null
    ? []
    : [{ start: proposal.source_start, end: proposal.source_end }];
}

// Two proposals share an excerpt when any source of one overlaps any source
// of the other (#65): two models often quote different lines of the same
// agreement first. Excerpts can only overlap within the same transcript
// version.
export function excerptsOverlap(a: ComparableProposal, b: ComparableProposal): boolean {
  if (a.transcript_version_id !== b.transcript_version_id) {
    return false;
  }
  const right = sourcesOf(b);
  return sourcesOf(a).some((x) => right.some((y) => x.start < y.end && y.start < x.end));
}

export function similarity(a: ComparableProposal, b: ComparableProposal): number {
  return excerptsOverlap(a, b) ? 1 : titleSimilarity(a.title, b.title);
}

export function isSimilar(a: ComparableProposal, b: ComparableProposal): boolean {
  return similarity(a, b) >= SIMILARITY_THRESHOLD;
}

export type ProposalPair<T> = { left: T | null; right: T | null };

// Pairs the proposals of two runs: the most similar pairs first, each
// proposal at most once. The result keeps the order of the left run; the
// proposals only the right run produced come at the end.
export function pairProposals<T extends ComparableProposal>(
  left: T[],
  right: T[],
): ProposalPair<T>[] {
  const candidates: { leftIndex: number; rightIndex: number; score: number }[] = [];
  left.forEach((a, leftIndex) => {
    right.forEach((b, rightIndex) => {
      const score = similarity(a, b);
      if (score >= SIMILARITY_THRESHOLD) {
        candidates.push({ leftIndex, rightIndex, score });
      }
    });
  });
  candidates.sort((x, y) => y.score - x.score);

  const partnerOfLeft = new Map<number, number>();
  const usedRight = new Set<number>();
  for (const candidate of candidates) {
    if (partnerOfLeft.has(candidate.leftIndex) || usedRight.has(candidate.rightIndex)) {
      continue;
    }
    partnerOfLeft.set(candidate.leftIndex, candidate.rightIndex);
    usedRight.add(candidate.rightIndex);
  }

  const pairs: ProposalPair<T>[] = left.map((a, leftIndex) => {
    const rightIndex = partnerOfLeft.get(leftIndex);
    return { left: a, right: rightIndex === undefined ? null : right[rightIndex] };
  });
  right.forEach((b, rightIndex) => {
    if (!usedRight.has(rightIndex)) {
      pairs.push({ left: null, right: b });
    }
  });
  return pairs;
}
