import { describe, expect, it } from "vitest";
import {
  adfDocument,
  cleanText,
  labeledParagraph,
  paragraphsFromText,
  truncateText,
} from "@/lib/jira/adf";

describe("cleanText", () => {
  it("normalizes line endings and removes control characters", () => {
    expect(cleanText("a\r\nb\rc\u0000d\u0007e\tf")).toBe("a\nb\ncde\tf");
  });
});

describe("truncateText", () => {
  it("keeps text that fits", () => {
    expect(truncateText("abc", 3)).toBe("abc");
  });

  it("cuts to the limit with an ellipsis", () => {
    expect(truncateText("abcdef", 4)).toBe("abc…");
  });

  it("counts characters, not UTF-16 units, and never splits an emoji", () => {
    expect(truncateText("😀😀😀😀", 3)).toBe("😀😀…");
    expect([...truncateText("задача", 4)]).toHaveLength(4);
  });
});

describe("paragraphsFromText", () => {
  it("starts a paragraph at each blank line", () => {
    expect(paragraphsFromText("one\n\ntwo")).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "one" }] },
      { type: "paragraph", content: [{ type: "text", text: "two" }] },
    ]);
  });

  it("turns a single newline into a line break", () => {
    expect(paragraphsFromText("a\nb")).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "a" },
          { type: "hardBreak" },
          { type: "text", text: "b" },
        ],
      },
    ]);
  });

  it("handles Windows line endings", () => {
    expect(paragraphsFromText("a\r\n\r\nb")).toHaveLength(2);
  });

  it("never produces empty text nodes", () => {
    expect(paragraphsFromText("")).toEqual([]);
    expect(paragraphsFromText("  \n \n\n\n  ")).toEqual([]);
    expect(paragraphsFromText("\u0000\u0001")).toEqual([]);
  });

  it("keeps markup characters as plain text", () => {
    const [paragraph] = paragraphsFromText("*bold* [link](http://x) {code}");

    expect(paragraph.content).toEqual([
      { type: "text", text: "*bold* [link](http://x) {code}" },
    ]);
  });
});

describe("labeledParagraph and adfDocument", () => {
  it("starts with a bold label", () => {
    expect(labeledParagraph("Due date", "2026-12-01")).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "Due date: ", marks: [{ type: "strong" }] },
        { type: "text", text: "2026-12-01" },
      ],
    });
  });

  it("wraps blocks in a version 1 document", () => {
    expect(adfDocument([])).toEqual({ version: 1, type: "doc", content: [] });
  });
});