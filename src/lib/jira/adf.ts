// Atlassian Document Format (ADF), the JSON format that Jira Cloud's v3 API
// requires for rich text fields such as the description. Text always goes
// into text nodes and is never parsed as markup, so task text cannot inject
// formatting.
export type AdfText = {
  type: "text";
  text: string;
  marks?: { type: "strong" }[];
};
export type AdfHardBreak = { type: "hardBreak" };
export type AdfParagraph = {
  type: "paragraph";
  content: (AdfText | AdfHardBreak)[];
};
export type AdfDocument = { version: 1; type: "doc"; content: AdfParagraph[] };

const controlCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Normalizes line endings and removes control characters, which Jira may
// reject. Tabs and newlines stay.
export function cleanText(value: string) {
  return value.replace(/\r\n?/g, "\n").replace(controlCharacters, "");
}

// Cuts a string to at most maxLength Unicode characters (code points), with
// an ellipsis as the last one when it was cut. Never splits a surrogate pair.
export function truncateText(value: string, maxLength: number) {
  const characters = [...value];
  if (characters.length <= maxLength) return value;
  return `${characters.slice(0, maxLength - 1).join("")}…`;
}

// A blank line starts a new paragraph; a single newline becomes a line break
// inside the paragraph. Blank text gives no paragraphs, because ADF does not
// allow empty text nodes.
export function paragraphsFromText(text: string): AdfParagraph[] {
  return cleanText(text)
    .split(/\n{2,}/)
    .flatMap((block): AdfParagraph[] => {
      const lines = block.split("\n").filter((line) => line.trim() !== "");
      if (lines.length === 0) return [];

      const content: AdfParagraph["content"] = [];
      lines.forEach((line, index) => {
        if (index > 0) content.push({ type: "hardBreak" });
        content.push({ type: "text", text: line });
      });
      return [{ type: "paragraph", content }];
    });
}

// A paragraph that starts with a bold label, such as "Due date: ".
export function labeledParagraph(label: string, value: string): AdfParagraph {
  return {
    type: "paragraph",
    content: [
      { type: "text", text: `${label}: `, marks: [{ type: "strong" }] },
      { type: "text", text: value },
    ],
  };
}

export function adfDocument(content: AdfParagraph[]): AdfDocument {
  return { version: 1, type: "doc", content };
}