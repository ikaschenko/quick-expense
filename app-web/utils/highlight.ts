export interface TextSegment {
  text: string;
  match: boolean;
}

function buildTokenRegex(tokens: string[]): RegExp | null {
  const parts = tokens
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  return parts.length === 0 ? null : new RegExp(parts.join("|"), "giu");
}

/** Splits text into plain and matched segments (case-insensitive, original casing preserved). */
export function splitByTokens(text: string, tokens: string[]): TextSegment[] {
  const regex = buildTokenRegex(tokens);
  if (!regex || !text) return [{ text, match: false }];
  const segments: TextSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(regex)) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index), match: false });
    segments.push({ text: m[0], match: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), match: false });
  return segments.length > 0 ? segments : [{ text, match: false }];
}

const PREVIEW_LEAD_CONTEXT = 15;

/**
 * Collapsed-card comment preview: the head of the comment (newlines flattened), or — when the first
 * match lies beyond the head — a window shifted so that match is visible, with "..." on cut sides.
 */
export function getCommentPreviewWindow(comment: string, tokens: string[], maxLength: number): string {
  if (!comment) return "";
  const flat = comment.replaceAll("\n", " ");
  if (flat.length <= maxLength) return flat;
  const head = `${flat.slice(0, maxLength)}...`;

  const regex = buildTokenRegex(tokens);
  const first = regex ? regex.exec(flat) : null;
  if (!first || first.index + first[0].length <= maxLength) return head;

  const matchEnd = first.index + first[0].length;
  const start = first[0].length >= maxLength
    ? first.index
    : Math.min(Math.max(first.index - PREVIEW_LEAD_CONTEXT, matchEnd - maxLength), flat.length - maxLength);
  const end = Math.min(flat.length, start + maxLength);
  return `${start > 0 ? "..." : ""}${flat.slice(start, end)}${end < flat.length ? "..." : ""}`;
}
