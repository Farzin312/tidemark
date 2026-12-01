import { Fragment, type ReactNode } from 'react';
import { cx } from '../ui/kit';

/**
 * Safe Markdown for Coach replies. A deliberately small grammar — paragraphs, `-`/`*`/`•` bullets, `1.` lists,
 * `#` headings (shown as a bold line), `**bold**` and `` `code` `` — rendered as React text nodes, so any HTML in
 * the reply stays inert text. No links, images or raw HTML, ever.
 */

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'h'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,4}\s+(.*?)\s*#*\s*$/;

function parse(text: string): Block[] {
  const blocks: Block[] = [];
  let current = null as Block | null;
  const flush = (): null => {
    if (current) blocks.push(current);
    return null;
  };

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (line.trim() === '') {
      current = flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      current = flush();
      blocks.push({ kind: 'h', text: heading[1] ?? '' });
      continue;
    }
    const bullet = BULLET.exec(line);
    // `**bold**` at the start of a line is emphasis, not a bullet.
    if (bullet && !/^\s*\*\*/.test(line)) {
      if (current?.kind !== 'ul') {
        current = flush();
        current = { kind: 'ul', items: [] };
      }
      current.items.push(bullet[1] ?? '');
      continue;
    }
    const ordered = ORDERED.exec(line);
    if (ordered) {
      if (current?.kind !== 'ol') {
        current = flush();
        current = { kind: 'ol', start: Number(ordered[1]) || 1, items: [] };
      }
      current.items.push(ordered[2] ?? '');
      continue;
    }
    // An indented line right after a list item continues that item.
    if ((current?.kind === 'ul' || current?.kind === 'ol') && /^\s{2,}\S/.test(raw) && current.items.length > 0) {
      current.items[current.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (current?.kind !== 'p') {
      current = flush();
      current = { kind: 'p', lines: [] };
    }
    current.lines.push(line.trim());
  }
  current = flush();
  return blocks;
}

/** `**bold**` and `` `code` `` inside one line. Everything else is literal text. */
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={i} className="font-semibold text-ink">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
          return (
            <code key={i} className="num rounded-[5px] bg-surface px-1 py-px text-[0.88em] text-ink">
              {part.slice(1, -1)}
            </code>
          );
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

export function Markdown({ text, className }: { text: string; className?: string }): ReactNode {
  const blocks = parse(text);
  return (
    <div className={cx('coach-prose', className)}>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'h':
            return (
              <p key={i} className="font-semibold tracking-[-0.01em] text-ink">
                <Inline text={block.text} />
              </p>
            );
          case 'ul':
            return (
              <ul key={i}>
                {block.items.map((item, j) => (
                  <li key={j}>
                    <Inline text={item} />
                  </li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={i} start={block.start}>
                {block.items.map((item, j) => (
                  <li key={j}>
                    <Inline text={item} />
                  </li>
                ))}
              </ol>
            );
          case 'p':
            return (
              <p key={i}>
                {block.lines.map((line, j) => (
                  <Fragment key={j}>
                    {j > 0 ? <br /> : null}
                    <Inline text={line} />
                  </Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
