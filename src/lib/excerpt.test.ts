import { describe, expect, it } from "vitest";
import { getExcerpt } from "@/lib/excerpt";

describe("getExcerpt", () => {
  it("cuts the quote with the text around it", () => {
    const text = "Иван: Мария, ще подготвиш ли презентацията до петък?";
    const start = text.indexOf("презентацията");
    const excerpt = getExcerpt(text, start, start + "презентацията".length);

    expect(excerpt).toEqual({
      before: "Иван: Мария, ще подготвиш ли ",
      quote: "презентацията",
      after: " до петък?",
      cutBefore: false,
      cutAfter: false,
    });
  });

  it("counts characters as code points, like the database", () => {
    // The emoji is two UTF-16 units but one character in PostgreSQL.
    const excerpt = getExcerpt("😀 задача", 2, 8);

    expect(excerpt?.quote).toBe("задача");
    expect(excerpt?.before).toBe("😀 ");
  });

  it("marks where the context was shortened", () => {
    const text = `${"а".repeat(200)}ЦЕЛ${"б".repeat(200)}`;
    const excerpt = getExcerpt(text, 200, 203);

    expect(excerpt?.quote).toBe("ЦЕЛ");
    expect(excerpt?.before).toHaveLength(80);
    expect(excerpt?.after).toHaveLength(80);
    expect(excerpt?.cutBefore).toBe(true);
    expect(excerpt?.cutAfter).toBe(true);
  });

  it("returns null for an unverified proposal", () => {
    expect(getExcerpt("текст", null, null)).toBeNull();
  });

  it("returns null when the range does not fit the text", () => {
    expect(getExcerpt("кратко", 3, 50)).toBeNull();
    expect(getExcerpt("кратко", 4, 4)).toBeNull();
  });
});
