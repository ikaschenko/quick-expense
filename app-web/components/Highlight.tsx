import { splitByTokens } from "../utils/highlight";

interface HighlightProps {
  text: string;
  tokens?: string[];
}

/** Renders text with every occurrence of the search tokens wrapped in a yellow <mark>. */
export function Highlight({ text, tokens }: HighlightProps) {
  if (!tokens || tokens.length === 0) return <>{text}</>;
  return (
    <>
      {splitByTokens(text, tokens).map((segment, i) =>
        segment.match ? (
          <mark key={i} className="search-highlight">{segment.text}</mark>
        ) : (
          segment.text
        ),
      )}
    </>
  );
}
