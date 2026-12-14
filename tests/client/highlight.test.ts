import { getCommentPreviewWindow, splitByTokens } from "../../app-web/utils/highlight";

describe("splitByTokens", () => {
  it("returns a single plain segment when there are no tokens", () => {
    expect(splitByTokens("Lunch", [])).toEqual([{ text: "Lunch", match: false }]);
  });

  it("returns a single plain segment for empty text", () => {
    expect(splitByTokens("", ["a"])).toEqual([{ text: "", match: false }]);
  });

  it("matches case-insensitively and preserves original casing", () => {
    expect(splitByTokens("Big LUNCH today", ["lunch"])).toEqual([
      { text: "Big ", match: false },
      { text: "LUNCH", match: true },
      { text: " today", match: false },
    ]);
  });

  it("highlights every occurrence of several tokens", () => {
    const matched = splitByTokens("taxi to airport, taxi back", ["taxi", "airport"])
      .filter((s) => s.match)
      .map((s) => s.text);
    expect(matched).toEqual(["taxi", "airport", "taxi"]);
  });

  it("prefers the longest token when tokens overlap", () => {
    expect(splitByTokens("paypal", ["pay", "paypal"])).toEqual([{ text: "paypal", match: true }]);
  });

  it.each(["a.b", "(x", "$5", "a+b", "[1]", String.raw`a\b`])("treats %s literally, not as a regex", (token) => {
    const text = `before ${token} after`;
    const matched = splitByTokens(text, [token]).filter((s) => s.match);
    expect(matched).toEqual([{ text: token, match: true }]);
  });

  it("does not treat a dot as a wildcard", () => {
    expect(splitByTokens("axb", ["a.b"])).toEqual([{ text: "axb", match: false }]);
  });

  it("matches Cyrillic text case-insensitively", () => {
    expect(splitByTokens("Продукты", ["прод"])).toEqual([
      { text: "Прод", match: true },
      { text: "укты", match: false },
    ]);
  });
});

describe("getCommentPreviewWindow", () => {
  const long = `${"a".repeat(60)} needle ${"b".repeat(60)}`;

  it("returns an empty string for an empty comment", () => {
    expect(getCommentPreviewWindow("", ["x"], 20)).toBe("");
  });

  it("returns a short comment unchanged and flattens newlines", () => {
    expect(getCommentPreviewWindow("one\ntwo", [], 20)).toBe("one two");
  });

  it("returns the truncated head when there are no tokens", () => {
    expect(getCommentPreviewWindow("x".repeat(30), [], 20)).toBe(`${"x".repeat(20)}...`);
  });

  it("returns the head when the first match is inside it", () => {
    expect(getCommentPreviewWindow("needle " + "x".repeat(40), ["needle"], 20)).toBe(`needle ${"x".repeat(13)}...`);
  });

  it("returns the head when no token matches", () => {
    expect(getCommentPreviewWindow(long, ["zzz"], 20)).toBe(`${"a".repeat(20)}...`);
  });

  it("shifts the window so a match beyond the head is visible, with ellipses on both cut sides", () => {
    const preview = getCommentPreviewWindow(long, ["needle"], 20);
    expect(preview.startsWith("...")).toBe(true);
    expect(preview.endsWith("...")).toBe(true);
    expect(preview).toContain("needle");
  });

  it("shows a match that straddles the head boundary in full", () => {
    const text = `${"a".repeat(18)}needle${"b".repeat(40)}`;
    expect(getCommentPreviewWindow(text, ["needle"], 20)).toContain("needle");
  });

  it("omits the trailing ellipsis when the match is at the very end", () => {
    const text = `${"a".repeat(60)}needle`;
    const preview = getCommentPreviewWindow(text, ["needle"], 20);
    expect(preview.startsWith("...")).toBe(true);
    expect(preview.endsWith("needle")).toBe(true);
  });

  it("starts at the match when the match is longer than the window", () => {
    const token = "n".repeat(25);
    expect(getCommentPreviewWindow(`${"a".repeat(30)}${token}`, [token], 20)).toBe(`...${"n".repeat(20)}...`);
  });
});
