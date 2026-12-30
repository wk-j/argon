import { useState } from "react";
import type { Endpoint, Outcome } from "./api";
import { count, plural, resource, shortTime } from "./format";
import { Icon, Link, Safe } from "./ui";

export type Counts = Omit<Endpoint, "method" | "route">;

/** Names an endpoint in the page's URL and in the filter. */
export const nameOf = (e: Endpoint) => `${e.method} ${e.route}`;

/** What went wrong, worst first. */
export const problems = [
  ["failed", "Failed"],
  ["no_response", "No response"],
  ["blocked", "Blocked"],
] as const satisfies [Outcome, string][];

/** Several endpoints as one. passed_since is left out: it means nothing across endpoints. */
export function sum(list: Endpoint[]): Counts {
  const all: Counts = { total: 0, passed: 0, failed: 0, no_response: 0, blocked: 0, sending: 0, last_at: 0, passed_since: 0, trend: [] };
  for (const e of list) {
    for (const key of ["total", "passed", "failed", "no_response", "blocked", "sending"] as const) all[key] += e[key];
    all.last_at = Math.max(all.last_at, e.last_at);
    e.trend.forEach((level, i) => {
      all.trend[i] = Math.max(all.trend[i] ?? 0, level);
    });
  }
  return all;
}

const compare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Failures first; the rest by name, so rows do not move while requests arrive. */
function byResource(list: Endpoint[]) {
  const groups = new Map<string, Endpoint[]>();
  for (const e of list) {
    const name = resource(e.route);
    const group = groups.get(name);
    if (group) group.push(e);
    else groups.set(name, [e]);
  }
  return [...groups]
    .map(([name, endpoints]) => ({
      name,
      endpoints: endpoints.sort((a, b) => b.failed - a.failed || compare(a.route, b.route) || compare(a.method, b.method)),
      counts: sum(endpoints),
    }))
    .sort((a, b) => b.counts.failed - a.counts.failed || compare(a.name, b.name));
}

const levels = [
  { tone: "", height: 1 },
  { tone: "pass", height: 6 },
  { tone: "quiet", height: 10 },
  { tone: "fail", height: 14 },
];

/** Results over the session's time. Worse is taller, so colour is not the only sign. */
function Trend({ parts }: { parts: number[] }) {
  return (
    <svg className="trend" viewBox="0 0 72 14" width="72" height="14" aria-hidden="true">
      {parts.map((part, i) => {
        const { tone, height } = levels[part] ?? levels[0]!;
        return <rect key={i} className={tone} x={i * 3} y={14 - height} width="2" height={height} />;
      })}
    </svg>
  );
}

function Cells({ counts }: { counts: Counts }) {
  return (
    <>
      <span>{count(counts.total)}</span>
      {counts.failed ? <strong className="fail">{count(counts.failed)}</strong> : <span>–</span>}
      <Trend parts={counts.trend} />
      <time>{shortTime(counts.last_at)}</time>
    </>
  );
}

const spoken = (name: string, c: Counts) =>
  [name, plural(c.total, "request"), ...problems.filter(([key]) => c[key]).map(([key, label]) => `${c[key]} ${label.toLowerCase()}`)].join(", ");

/** With this many endpoints or fewer, all of them are in view from the start. */
const few = 20;

/** Everything a session sent requests to, a resource at a time. */
export function Endpoints({ list, picked, searching }: { list: Endpoint[]; picked?: Endpoint; searching: boolean }) {
  const [text, setText] = useState("");
  const [only, setOnly] = useState<(typeof problems)[number][0]>();
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const found = problems.filter(([key]) => list.some((e) => e[key]));
  const kind = found.some(([key]) => key === only) ? only : undefined; // its last request may be gone
  const wanted = text.trim().toLowerCase();
  const shown = list.filter((e) => (!kind || e[kind]) && nameOf(e).toLowerCase().includes(wanted));
  const openAtFirst = searching || !!kind || !!wanted || list.length <= few;

  const row = (e: Endpoint, inside: boolean) => (
    <li key={nameOf(e)}>
      <Link
        to={`?endpoint=${encodeURIComponent(nameOf(e))}`}
        className={inside ? "endpoint inside" : "endpoint"}
        aria-current={e === picked ? "true" : undefined}
        aria-label={spoken(nameOf(e), e)}
        title={nameOf(e)}
      >
        <code>
          <span>{e.method}</span>
          <span className="route">
            <bdi>
              <Safe text={e.route} />
            </bdi>
          </span>
        </code>
        <Cells counts={e} />
      </Link>
    </li>
  );
  return (
    <nav className="panel endpoints" aria-label="Endpoints">
      <header className="list-head">
        <h2>
          Endpoints <span>{count(list.length)}</span>
        </h2>
        <input
          type="search"
          className="field"
          placeholder="Filter endpoints"
          aria-label="Filter endpoints"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setChoices({}); // a match must not stay folded away
          }}
        />
        {found.length > 0 && (
          <div className="segments">
            {[[undefined, "All"] as const, ...found].map(([key, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={kind === key}
                onClick={() => {
                  setOnly(key);
                  setChoices({});
                }}
              >
                {label} {key && count(list.filter((e) => e[key]).length)}
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="endpoint titles" aria-hidden="true">
        <span>Path</span>
        <span>Requests</span>
        <span>Failed</span>
        <span className="trend">Over time</span>
        <time>Last</time>
      </div>
      <ul className="rows">
        <li>
          <Link to={location.pathname} className="endpoint" aria-current={picked ? undefined : "true"} aria-label={spoken("Every endpoint", sum(list))}>
            <strong>Every endpoint</strong>
            <Cells counts={sum(list)} />
          </Link>
        </li>
        {byResource(shown).map(({ name, endpoints, counts }) => {
          if (endpoints.length === 1) return row(endpoints[0]!, false);
          const open = choices[name] ?? (openAtFirst || (!!picked && endpoints.includes(picked)));
          return (
            <li key={name}>
              <button
                type="button"
                className="endpoint resource"
                aria-expanded={open}
                aria-label={spoken(`${name}, ${endpoints.length} endpoints`, counts)}
                onClick={() => setChoices({ ...choices, [name]: !open })}
              >
                <span className="resource-name">
                  <Icon name="chevron" />
                  <code>
                    <Safe text={name} />
                  </code>
                  <small>{plural(endpoints.length, "endpoint")}</small>
                </span>
                <Cells counts={counts} />
              </button>
              {open && <ul>{endpoints.map((e) => row(e, true))}</ul>}
            </li>
          );
        })}
        {shown.length === 0 && <li className="none">No endpoint matches</li>}
      </ul>
    </nav>
  );
}
