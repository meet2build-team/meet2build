import { describe, expect, it } from "vitest";
import { getExcerpt, getPassages } from "@/lib/excerpt";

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

describe("getPassages", () => {
  const question = "Иван: Мария, можеш ли да довършиш регистрацията до петък?";
  const answer = "Мария: Да, ще я довърша.";
  const text = `${question}\n${answer}\n${"Обсъждане. ".repeat(30)}\nГеорги: Ще добавя проверка.`;
  const range = (quote: string) => {
    const start = Array.from(text.slice(0, text.indexOf(quote))).length;
    return { start, end: start + Array.from(quote).length };
  };
  const quotes = (passage: { parts: { text: string; quote: boolean }[] }) =>
    passage.parts.filter((part) => part.quote).map((part) => part.text);

  it("shows nearby sources, like a request and its answer, as one passage", () => {
    const passages = getPassages(text, [range(answer), range(question)]);

    expect(passages).toHaveLength(1);
    expect(quotes(passages[0])).toEqual([question, answer]);
    expect(passages[0].parts.map((part) => part.text).join("")).toContain(`${question}\n${answer}`);
    expect(passages[0].cutBefore).toBe(false);
    expect(passages[0].cutAfter).toBe(true);
  });

  it("gives distant sources a passage each, in transcript order", () => {
    const later = "Георги: Ще добавя проверка.";
    const passages = getPassages(text, [range(later), range(question)]);

    expect(passages.map(quotes)).toEqual([[question], [later]]);
    expect(passages[1].cutBefore).toBe(true);
    expect(passages[1].cutAfter).toBe(false);
  });

  it("marks overlapping sources once", () => {
    const [passage] = getPassages(text, [range("Мария, можеш ли"), range("можеш ли да довършиш")]);
    expect(quotes(passage)).toEqual(["Мария, можеш ли да довършиш"]);
  });

  it("returns no passages for an unverified task or ranges outside the text", () => {
    expect(getPassages(text, [])).toEqual([]);
    expect(getPassages("кратко", [{ start: 2, end: 99 }, { start: 3, end: 3 }])).toEqual([]);
  });
});
