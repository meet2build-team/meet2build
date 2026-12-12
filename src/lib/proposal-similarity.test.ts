import { describe, expect, it } from "vitest";
import {
  excerptsOverlap,
  isSimilar,
  pairProposals,
  titleSimilarity,
  type ComparableProposal,
} from "@/lib/proposal-similarity";

function proposal(
  id: string,
  title: string,
  range: [number, number] | null = null,
  version = "v1",
): ComparableProposal {
  return {
    id,
    title,
    transcript_version_id: version,
    source_start: range ? range[0] : null,
    source_end: range ? range[1] : null,
  };
}

describe("titleSimilarity", () => {
  it("ignores word endings and short words", () => {
    expect(titleSimilarity("Обновяване на документацията", "Обнови документацията")).toBe(1);
  });

  it("is low for different tasks", () => {
    expect(titleSimilarity("Тест на входа", "Подготовка на презентацията")).toBe(0);
  });

  it("is 0 when a title has no meaningful words", () => {
    expect(titleSimilarity("до", "Тест на входа")).toBe(0);
  });
});

describe("excerptsOverlap", () => {
  it("finds overlapping ranges in the same version", () => {
    expect(excerptsOverlap(proposal("a", "x", [10, 30]), proposal("b", "y", [25, 40]))).toBe(true);
  });

  it("does not compare ranges of different versions", () => {
    expect(
      excerptsOverlap(proposal("a", "x", [10, 30], "v1"), proposal("b", "y", [10, 30], "v2")),
    ).toBe(false);
  });

  it("treats touching ranges and unverified proposals as separate", () => {
    expect(excerptsOverlap(proposal("a", "x", [10, 20]), proposal("b", "y", [20, 30]))).toBe(false);
    expect(excerptsOverlap(proposal("a", "x"), proposal("b", "y", [0, 5]))).toBe(false);
  });
});

function withSources(id: string, title: string, ranges: [number, number][], version = "v1") {
  return {
    ...proposal(id, title, ranges[0], version),
    sources: ranges.map(([start, end]) => ({ start, end })),
  };
}

describe("excerptsOverlap with several sources", () => {
  it("finds an overlap in any source, not only the first", () => {
    const problem: [number, number] = [100, 160];
    const promise: [number, number] = [161, 210];

    expect(
      excerptsOverlap(withSources("a", "x", [problem, promise]), withSources("b", "y", [promise])),
    ).toBe(true);
  });

  it("still compares only sources of the same version", () => {
    expect(
      excerptsOverlap(withSources("a", "x", [[0, 9], [10, 20]]), withSources("b", "y", [[10, 20]], "v2")),
    ).toBe(false);
  });

  it("uses the first source of proposals saved without a source list", () => {
    expect(excerptsOverlap(withSources("a", "x", [[50, 60], [10, 20]]), proposal("b", "y", [15, 18]))).toBe(true);
  });
});

describe("pairProposals", () => {
  it("pairs the same task of two models that quoted different lines first", () => {
    const left = [withSources("l", "Проверка на файловете", [[100, 160], [161, 210]])];
    const right = [withSources("r", "Добави валидация на размера при качване", [[161, 210]])];

    expect(pairProposals(left, right)).toEqual([{ left: left[0], right: right[0] }]);
  });

  it("pairs the same task by its excerpt even with another title", () => {
    const left = [
      proposal("l1", "Подготовка на презентацията", [222, 256]),
      proposal("l2", "Обновяване на документацията"),
    ];
    const right = [
      proposal("r1", "Проверка на входа в системата", [271, 307]),
      proposal("r2", "Презентация за демото", [222, 256]),
    ];

    const pairs = pairProposals(left, right);

    expect(pairs.map((pair) => [pair.left?.id ?? null, pair.right?.id ?? null])).toEqual([
      ["l1", "r2"],
      ["l2", null],
      [null, "r1"],
    ]);
  });

  it("uses each proposal at most once", () => {
    const left = [proposal("l1", "Тест на входа"), proposal("l2", "Тестване на входа")];
    const right = [proposal("r1", "Тест на входа")];

    const pairs = pairProposals(left, right);

    expect(pairs.filter((pair) => pair.left && pair.right)).toHaveLength(1);
    expect(pairs).toHaveLength(2);
  });
});

describe("isSimilar", () => {
  it("marks a reworded duplicate", () => {
    expect(isSimilar(proposal("a", "Тест на входа"), proposal("b", "Тест на входа от телефон"))).toBe(
      true,
    );
  });

  it("keeps different tasks apart", () => {
    expect(isSimilar(proposal("a", "Тест на входа"), proposal("b", "Подготовка на демото"))).toBe(
      false,
    );
  });
});
