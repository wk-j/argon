import { Code, type Language, Link } from "@wk-j/helium";
import { target } from "../lib/format";
import "./text.css";

const hidden = /(\[REDACTED:[^\]\n]+\])/;

/** Text with hidden secrets shown as labels, so they do not read as data. */
export function Safe({ text }: { text: string }) {
  if (!text.includes("[REDACTED:")) return text;
  return text.split(hidden).map((part, i) =>
    i % 2 ? (
      // biome-ignore lint: parts never reorder
      <span className="hidden" key={i} title="Hidden before it was stored">
        {part.slice(10, -1)} hidden
      </span>
    ) : (
      part
    ),
  );
}

const languageOf = (text: string): Language | undefined => (/^\s*[[{]/.test(text) ? "json" : /^\s*</.test(text) ? "html" : undefined);

/** Stands for a label while the colours are found, so that it stays one word wherever it is. No text has these characters. */
const firstPlace = 0xf0000;
const places = /[\u{F0000}-\u{FFFFD}]/gu;

/** A body, with the colours of JSON or HTML. Hidden secrets are shown as in Safe. */
export function SafeCode({ text }: { text: string }) {
  const labels: string[] = [];
  const code = text
    .split(hidden)
    .map((part, i) => (i % 2 ? String.fromCodePoint(firstPlace + labels.push(part) - 1) : part))
    .join("");
  return (
    <Code language={languageOf(code)} show={labels.length ? (word) => <Safe text={word.replace(places, (place) => labels[place.codePointAt(0)! - firstPlace] ?? place)} /> : undefined}>
      {code}
    </Code>
  );
}

/** What was sent and where to: POST /v1/orders. In full it names the server, too. */
export function RequestLine({ of: { method, url }, full }: { of: { method: string; url: string }; full?: boolean }) {
  return (
    <code>
      {method} <Safe text={full ? url : target(url)} />
    </code>
  );
}

interface WhyProps {
  as?: "span" | "strong" | "h1" | "h2";
  /** Makes it a link. */
  to?: string;
  children: string;
}

/** The reason that an agent gave for a request. They write them in lower case; here each begins with a capital. */
export function Why({ as: Tag = "span", to, children }: WhyProps) {
  return to === undefined ? <Tag className="why">{children}</Tag> : <Link to={to} className="why">{children}</Link>;
}
