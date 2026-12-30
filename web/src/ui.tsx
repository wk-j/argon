import { type AnchorHTMLAttributes, type ReactNode, useEffect, useRef, useState } from "react";
import { type Body, type Check, type Exchange, type Headers, type Outcome, request } from "./api";
import { bytes, result, type Tone, tones } from "./format";
import { navigate } from "./hooks";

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
  theme: "M8 2.5a5.5 5.5 0 1 0 .01 0M8 2.5v11M8.5 5.2h3.6M8.5 8h4.6M8.5 10.8h3.6",
};

export function Icon({ name, size = 14 }: { name: string; size?: number }) {
  return (
    <svg className={name === "running" ? "icon spin" : "icon"} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}

const outcomeNames: Record<Outcome, string> = {
  passed: "Passed",
  failed: "Failed",
  no_response: "No response",
  blocked: "Blocked",
  sending: "Sending",
};

export function Mark({ outcome }: { outcome: Outcome }) {
  const tone = tones[outcome];
  return (
    <span className={`mark ${tone}`} role="img" aria-label={outcomeNames[outcome]}>
      <Icon name={tone} />
    </span>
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

/** A link inside the app. Modified clicks keep their usual meaning. */
export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigate(to);
      }}
    />
  );
}

/** Copies text. A title is for a button that shows only an icon. */
export function CopyButton({ text, title, children }: { text: string; title?: string; children: ReactNode }) {
  const [state, setState] = useState<"" | "Copied" | "Could not copy">("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={title && "icon-button"}
      title={title}
      onClick={() =>
        navigator.clipboard.writeText(text).then(
          () => setState("Copied"),
          () => setState("Could not copy"),
        )
      }
    >
      <span aria-live="polite">{state || children}</span>
    </button>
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

/** A result is told only when the check does not already say it: "status == 200" needs no "expected 200, actual 200". */
export function Checks({ checks }: { checks: Check[] }) {
  return (
    <ul className="checks">
      {checks.map((c, i) => {
        const tone = c.passed ? "pass" : "fail";
        if (c.kind === "capture" && c.passed)
          return (
            <li key={i} className="check running">
              <code>{c.expression}</code>
              <span>
                captured from <code>{c.expected}</code>
              </span>
              <span className="actual">
                <Safe text={c.actual} />
              </span>
            </li>
          );
        return (
          <li key={i} className={`check ${tone}`}>
            <Icon name={tone} />
            <code>{c.kind === "capture" ? `capture ${c.expression}` : c.expression}</code>
            {!c.passed && !c.expression.includes(c.expected) && (
              <span>
                expected{" "}
                <code>
                  <Safe text={c.expected} />
                </code>
              </span>
            )}
            {!(c.passed && c.expression.includes(c.actual)) && (
              <span>
                got{" "}
                <code className="actual">
                  <Safe text={c.actual} />
                </code>
              </span>
            )}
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

export function BodyText({ body, empty }: { body: Body; empty?: string }) {
  const [full, setFull] = useState<{ hash: string; text: string }>();
  const [error, setError] = useState("");
  if (!body.hash) return empty && <p className="empty-body">{empty}</p>;
  const showFull = full?.hash === body.hash;
  return (
    <>
      <pre>
        <Safe text={showFull ? full.text : body.text} />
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
    const timer = setTimeout(() => onChange(text.trim()), 200);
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
    <label className="search">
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
