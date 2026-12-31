import { type AnchorHTMLAttributes, type ReactNode, startTransition, useEffect, useRef, useState } from "react";
import { type Body, type Check, type Exchange, type Headers, request } from "./api";
import { bytes, result, type Tone, tones } from "./format";

const icons: Record<string, string> = {
  pass: "M4 8.5l3 3 5.5-7",
  fail: "M4 4l8 8M12 4l-8 8",
  quiet: "M8 4v4.5l3 1.5",
  blocked: "M4 8h8",
  running: "M8 3a5 5 0 1 1-5 5",
  search: "M10.5 10.5L14 14M7 2.5a4.5 4.5 0 1 0 .01 0",
  pin: "M8 14v-4M4 10h8l-1.5-3V3h-5v4z",
  chevron: "M6 4l4 4-4 4",
  copy: "M6 6h7.5v7.5H6zM3 10V2.5h7.5",
  theme: "M8 2.5a5.5 5.5 0 1 0 .01 0",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  next: "M4 3l7 5-7 5zM13 3v10",
  previous: "M12 3L5 8l7 5zM3 3v10",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  resume: "M5 3l7.5 5L5 13z",
};

export function Icon({ name, size = 14 }: { name: string; size?: number }) {
  return (
    <svg className={name === "running" ? "icon spin" : "icon"} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={icons[name]} />
      {name === "theme" && <path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />}
    </svg>
  );
}

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`pill ${tone}`}>
      <Icon name={tone} size={12} />
      {children}
    </span>
  );
}

export const ResultPill = ({ exchange }: { exchange: Exchange }) => (
  <Pill tone={tones[exchange.outcome]}>{result(exchange, true)}</Pill>
);

/** A link inside the app. followLinks() acts on it. */
export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...rest} href={to} />;
}

export function useCopy(text: string) {
  const [state, setState] = useState<"" | "Copied" | "Could not copy">("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => setState("Copied"),
      () => setState("Could not copy"),
    );
  return [state, copy] as const;
}

/** Copies text. A title is for a button that shows only an icon. */
export function CopyButton({ text, title, children }: { text: string; title?: string; children: ReactNode }) {
  const [state, copy] = useCopy(text);
  return (
    <button type="button" className={title && "icon-button"} title={title} onClick={copy}>
      <span aria-live="polite">{state || children}</span>
    </button>
  );
}

/** The main thing to do on a page: copies what an agent needs to know. */
export function HandOver({ text, note }: { text: string; note: string }) {
  const [state, copy] = useCopy(text);
  return (
    <div className="hand-over">
      <button type="button" className="press" aria-label="Hand to the agent" title="Copies what the agent needs to know" onClick={copy}>
        <Icon name={state === "Copied" ? "pass" : "copy"} size={32} />
      </button>
      <p aria-live="polite">
        <strong>{state === "Copied" ? "Copied for the agent" : state || "Hand to the agent"}</strong>
        <span>{note}</span>
      </p>
    </div>
  );
}

/** Where the button for the agent would be, when there is nothing for it to do. */
export function AllWell({ note }: { note: string }) {
  return (
    <div className="hand-over">
      <span className="press calm">
        <Icon name="pass" size={36} />
      </span>
      <p>
        <strong>Nothing is open</strong>
        <span>{note}</span>
      </p>
    </div>
  );
}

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

/** Why there was no answer, in a few words. */
export function noAnswer(e: Exchange) {
  const error = e.error ?? "";
  const within = /within (\d+)\s?s/.exec(error);
  if (within) return `no answer in ${within[1]} s`;
  if (e.state === "interrupted") return "argon was stopped";
  if (error.includes("connection refused")) return "connection refused";
  if (error.includes("no such host")) return "host not found";
  return "no answer";
}

/** The first thing that was not as expected. The status needs no name. */
export function verdict(e: Exchange): { name?: string; expected?: string; got: string; more: number } {
  if (e.outcome === "blocked") return { got: "not sent", more: 0 };
  if (e.outcome === "no_response") return { got: noAnswer(e), more: 0 };
  const failed = e.checks.filter((c) => !c.passed);
  const c = failed[0];
  if (!c) return { got: result(e, true), more: 0 };
  const { predicate, query } = partsOf(c);
  const { name, filters } = c.kind === "capture" ? { name: c.expression, filters: "" } : nameOf(query);
  return {
    name: name === "status" ? undefined : `${name} ${filters}`.trim(),
    expected: inLine(predicate ?? c.expected, 60),
    got: inLine(c.actual, 60),
    more: failed.length - 1,
  };
}

export function verdictText(e: Exchange) {
  const { name, expected, got } = verdict(e);
  return [name, expected && `expected ${expected},`, e.outcome === "failed" ? `got ${got}` : got].filter(Boolean).join(" ");
}

/** expected 422  got 500 */
export function Verdict({ exchange: e }: { exchange: Exchange }) {
  const { name, expected, got, more } = verdict(e);
  return (
    <span className={`verdict ${tones[e.outcome]}`} title={e.error}>
      {name && <code>{name}</code>}
      {expected && (
        <span>
          expected <Safe text={expected} />
        </span>
      )}
      <b>
        {e.outcome === "failed" && "got "}
        <Safe text={got} />
      </b>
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
          {name !== "status" && <code>{name}</code>} <code className={tones[before.outcome]}>{from}</code> → <code className="pass">{to}</code>
        </span>
      ))}
    </span>
  );
}

/** What a query in Hurl looks at, without the syntax: jsonpath "$.items" count is items, then count. */
function nameOf(query: string): { name: string; filters: string } {
  const [, kind, quoted, rest] = /^(jsonpath|header|cookie|variable) "((?:\\.|[^"\\])*)"(.*)$/s.exec(query) ?? [];
  if (quoted !== undefined) return { name: kind === "jsonpath" ? quoted.replace(/^\$\.?(?=.)/, "") : quoted, filters: rest!.trim() };
  const [name, ...filters] = query.split(" ");
  return { name: name!, filters: filters.join(" ") };
}

/** An expression is a query and a predicate. For == only the value is kept as what was expected. */
function partsOf({ expression, expected }: Check): { query: string; predicate?: string } {
  const before = expression.slice(0, -expected.length - 1);
  if (expected && expression.endsWith(` ${expected}`) && !before.endsWith(" ==")) return { query: before, predicate: expected };
  return { query: /^((?:"(?:\\.|[^"\\])*"|[^"])*?)\s==\s/.exec(expression)?.[1] ?? expression };
}

/** A value in a list of checks. The whole of a long one is in the headers or the body. */
const inLine = (text: string, length: number) => {
  const line = text.trim().replace(/\s+/g, " ") || '""';
  return line.length > length ? `${line.slice(0, length)}…` : line;
};

function Value({ children }: { children: string }) {
  return (
    <b>
      <Safe text={children} />
    </b>
  );
}

/** A predicate as words and a value: contains json. */
function Predicate({ text }: { text: string }) {
  const [, words, value] = /^((?:not )?\S+)\s*(.*)$/s.exec(text) ?? [];
  return value ? (
    <>
      {words} <Value>{value.replace(/^"([^"\\]*)"$/, "$1")}</Value>
    </>
  ) : (
    <Value>{text}</Value>
  );
}

/** What came of a check, for the right column. */
function Found({ check: c }: { check: Check }) {
  if (c.kind === "capture") {
    const { name, filters } = nameOf(c.expected);
    return (
      <>
        from {name} {filters}{" "}
        <span className={c.passed ? undefined : "got"}>
          {!c.passed && "got "}
          <Value>{inLine(c.actual, 60)}</Value>
        </span>
      </>
    );
  }
  const { predicate } = partsOf(c);
  if (!c.passed)
    return (
      <>
        expected {predicate ? <Predicate text={predicate} /> : <Value>{inLine(c.expected, 120)}</Value>}{" "}
        <span className="got">
          got <Value>{inLine(c.actual, 120)}</Value>
        </span>
      </>
    );
  if (!predicate) return <Value>{inLine(c.expected, 120)}</Value>;
  // That a text contains another says enough, and so does that something is not there. Otherwise a short value is told: 125 > 100.
  const enough = /^(not )?(contains|includes|startsWith|endsWith|matches)\b|^not exists$/.test(predicate) || c.actual.includes("\n") || c.actual.length > 40;
  if (enough) return <Predicate text={predicate} />;
  return (
    <>
      <Value>{c.actual || '""'}</Value> {predicate}
    </>
  );
}

/** What was looked at on the left, its value on the right. The check as it was written is in the title. */
export function Checks({ checks, marked }: { checks: Check[]; marked?: boolean }) {
  return (
    <ul>
      {checks.map((c, i) => {
        const tone = c.passed ? "pass" : "fail";
        const long = c.expected.length + c.actual.length > 30; // too much to stand beside a name
        const { name, filters } = c.kind === "capture" ? { name: c.expression, filters: "" } : nameOf(partsOf(c).query);
        return (
          <li key={i} className={c.passed ? "check" : long ? "check fail long" : "check fail"} title={c.kind === "capture" ? `${c.expression}: ${c.expected}` : c.expression}>
            {marked && <Icon name={tone} />}
            <code>
              <Safe text={name} />
              {filters && (
                <span>
                  {" "}
                  <Safe text={filters} />
                </span>
              )}
            </code>
            <code className="found">
              <Found check={c} />
            </code>
          </li>
        );
      })}
    </ul>
  );
}

export function HeaderList({ headers }: { headers: Headers }) {
  return (
    <div className="headers">
      {headers.map(([name, value], i) => (
        <div key={i}>
          {name}: <Safe text={value} />
        </div>
      ))}
    </div>
  );
}

/** Puts short objects and arrays of indented JSON on one line. */
function compact(text: string) {
  if (!/^[[{]/.test(text)) return text;
  const lines: string[] = [];
  const indent = (line: string) => line.search(/\S/);
  for (const line of text.split("\n")) {
    lines.push(line);
    const end = /^\s*([\]}],?)$/.exec(line)?.[1];
    if (!end) continue;
    let at = lines.length - 2;
    while (at > 0 && indent(lines[at]!) > indent(line)) at--;
    const start = lines[at];
    if (start === undefined || !/[[{]$/.test(start)) continue;
    const gap = end[0] === "}" ? " " : "";
    const one = `${start}${gap}${lines
      .slice(at + 1, -1)
      .map((l) => l.trim())
      .join(" ")}${gap}${end}`;
    if (one.length - indent(one) <= 64) lines.splice(at, lines.length, one);
  }
  return lines.join("\n");
}

export function BodyText({ body, empty }: { body: Body; empty?: string }) {
  const [full, setFull] = useState<{ hash: string; text: string }>();
  const [error, setError] = useState("");
  if (!body.hash) return empty && <p className="empty-body">{empty}</p>;
  const showFull = full?.hash === body.hash;
  return (
    <>
      <pre>
        <Safe text={showFull ? full.text : compact(body.text)} />
      </pre>
      {body.cut && !showFull && (
        <div className="cut">
          The start of {bytes(body.size)}.
          <button
            type="button"
            onClick={() =>
              request(`/api/bodies/${body.hash}`)
                .then((r) => r.text())
                .then((text) => setFull({ hash: body.hash, text }), (e: Error) => setError(e.message))
            }
          >
            Show all of it
          </button>
          {error}
        </div>
      )}
    </>
  );
}

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="notice">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Appears only when loading takes long enough to notice. */
export function Loading() {
  return (
    <p className="loading" role="status">
      Loading…
    </p>
  );
}

export function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => startTransition(() => onChange(text.trim())), 200);
    return () => clearTimeout(timer);
  }, [text, onChange]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="search" title="Press / to search">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        placeholder="Search"
        aria-label="Search path, reason or body"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </label>
  );
}
