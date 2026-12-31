import type { ReactNode } from "react";
import { classes } from "../lib/classes";
import { target } from "../lib/format";
import { Link } from "./link";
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
  className?: string;
  children: string;
}

/** The reason that an agent gave for a request. They write them in lower case; here each begins with a capital. */
export function Why({ as: Tag = "span", to, className, children }: WhyProps) {
  const name = classes("why", className);
  return to === undefined ? <Tag className={name}>{children}</Tag> : <Link to={to} className={name}>{children}</Link>;
}

/** What else is known of something, in a line below its name. */
export const Facts = ({ children }: { children: ReactNode }) => <p className="facts">{children}</p>;

/** What is said beside a button or at the foot of a page, and a note on it. A live one is read out when it changes. */
export const Caption = ({ title, note, live }: { title: ReactNode; note: ReactNode; live?: boolean }) => (
  <p className="caption" aria-live={live ? "polite" : undefined}>
    <strong>{title}</strong>
    <span>{note}</span>
  </p>
);
