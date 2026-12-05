import type { ReactNode } from "react";

/**
 * Безопасный разбор простого Markdown из контракта (`**жирный**`, `*курсив*`, переносы строк)
 * без `dangerouslySetInnerHTML`.
 */
export function renderInlineMarkdown(text: string): ReactNode[] {
  const lines = text.split("\n");
  let offset = 0;

  return lines.map((line) => {
    const lineStart = offset;
    offset += line.length + 1;
    return (
      <span key={`line-${lineStart}`}>
        {lineStart > 0 ? <br /> : null}
        {parseLine(line, lineStart)}
      </span>
    );
  });
}

function parseLine(line: string, lineStart: number): ReactNode[] {
  const tokens: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;

  for (const match of line.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      tokens.push(line.slice(lastIndex, start));
    }

    const token = match[0];
    const key = `tok-${lineStart + start}`;
    if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(
        <strong key={key} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      tokens.push(
        <em key={key} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      tokens.push(token);
    }

    lastIndex = start + token.length;
  }

  if (lastIndex < line.length) {
    tokens.push(line.slice(lastIndex));
  }

  return tokens;
}
