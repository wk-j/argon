import { Said } from "@wk-j/helium";
import type { ReactNode } from "react";
import type { Exchange, LiveOpen } from "../lib/api";
import { count, span, tones } from "../lib/format";
import { inLine, nameOf, partsOf, verdict } from "../lib/verdict";
import { Safe, Why } from "./text";
import "./verdict.css";

/** expected 422  got 500 */
export function Verdict({ exchange: e }: { exchange: Exchange }) {
  const { name, expected, got, more } = verdict(e);
  return (
    <span className="verdict" title={e.error}>
      {name && <code>{name}</code>}
      {expected && (
        <span>
          expected <Safe text={expected} />
        </span>
      )}
      <Said tone={tones[e.outcome]}>
        {e.outcome === "failed" && "got "}
        <Safe text={got} />
      </Said>
      {e.outcome === "blocked" && <span>{e.error}</span>}
      {more > 0 && <span>and {more} more</span>}
    </span>
  );
}

/** What came of the checks that failed before: 201 → 409. */
export function Change({ before, after }: { before: Exchange; after: Exchange }) {
  const pairs = before.checks
    .filter((c) => !c.passed)
    .flatMap((c) => {
      const now = after.checks.find((d) => d.expression === c.expression);
      return now && now.actual !== c.actual ? [{ name: nameOf(partsOf(c).query).name, from: inLine(c.actual, 40), to: inLine(now.actual, 40) }] : [];
    });
  if (pairs.length === 0) pairs.push({ name: "status", from: before.status ? String(before.status) : verdict(before).got, to: String(after.status) });
  return (
    <span className="change">
      {pairs.slice(0, 2).map(({ name, from, to }) => (
        <span key={name}>
          {name !== "status" && <code>{name}</code>}{" "}
          <code className="toned" data-tone={tones[before.outcome]}>
            {from}
          </code>{" "}
          →{" "}
          <code className="toned" data-tone="pass">
            {to}
          </code>
        </span>
      ))}
    </span>
  );
}

/** How long a question has been open, and what came of the last try. */
export const HowOpen = ({ question: { since, tries, last }, now }: { question: LiveOpen; now: number }) => (
  <>
    <b className="toned">
      <Safe text={verdict(last).got} />
    </b>{" "}
    {tries > 1 ? `for ${span(now - since)}, tried ${count(tries)} times` : `${span(now - since)} ago, not tried again`}
  </>
);

/** A question that is open, as the end of a line that goes on at its right. It has the colour of what it is in. */
export const OpenLine = ({ to, title, about }: { to: string; title: string; about: ReactNode }) => (
  <div className="open-line">
    <p>
      <Why to={to}>{title}</Why>
      <i />
    </p>
    <p>{about}</p>
  </div>
);
