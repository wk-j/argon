import { useContext, useState } from "react";
import type { Endpoint, Outcome, Tally } from "./api";
import { Face } from "./creatures";
import { count, dateTime, plural, tally } from "./format";
import { Shown } from "./hooks";
import { Icon, Link, Safe } from "./ui";

export interface Counts extends Tally {
  last_at: number;
  trend: number[];
}

/** Names an endpoint in the page's URL and in the filter. */
export const nameOf = (e: Endpoint) => `${e.method} ${e.route}`;

/** What went wrong, worst first. */
export const problems = [
  ["failed", "Failed"],
  ["no_response", "No response"],
  ["blocked", "Blocked"],
] as const satisfies [Outcome, string][];

/** Several endpoints as one. */
export function sum(list: Endpoint[]): Counts {
  const all: Counts = { ...tally(list), last_at: 0, trend: [] };
  for (const e of list) {
    all.last_at = Math.max(all.last_at, e.last_at);
    e.trend.forEach((level, i) => {
      all.trend[i] = Math.max(all.trend[i] ?? 0, level);
    });
  }
  return all;
}

/** Trouble first; the rest by name, so rows do not move while requests arrive. */
const compare = (a: Tally, b: Tally, nameA: string, nameB: string) =>
  b.failed - a.failed || b.no_response - a.no_response || b.blocked - a.blocked || nameA.localeCompare(nameB, undefined, { numeric: true });

function byResource(list: Endpoint[]) {
  const groups = new Map<string, Endpoint[]>();
  for (const e of list) {
    const group = groups.get(e.resource);
    if (group) group.push(e);
    else groups.set(e.resource, [e]);
  }
  return [...groups]
    .map(([name, endpoints]) => ({
      name,
      endpoints: endpoints.sort((a, b) => compare(a, b, `${a.route} ${a.method}`, `${b.route} ${b.method}`)),
      counts: sum(endpoints),
    }))
    .sort((a, b) => compare(a.counts, b.counts, a.name, b.name));
}

const levels = [
  { tone: "", height: 1 },
  { tone: "pass", height: 6 },
  { tone: "quiet", height: 10 },
  { tone: "fail", height: 14 },
];

/** Results over time. Worse is taller, so colour is not the only sign. */
function Trend({ parts }: { parts: number[] }) {
  return (
    <svg className="trend" viewBox="0 0 96 14" width="96" height="14" aria-hidden="true">
      {parts.map((part, i) => {
        const { tone, height } = levels[part] ?? levels[0]!;
        return <rect key={i} className={tone} x={i * 4} y={14 - height} width="2.6" height={height} rx={Math.min(1.3, height / 2)} />;
      })}
    </svg>
  );
}

function Cells({ counts }: { counts: Counts }) {
  return (
    <>
      <Trend parts={counts.trend} />
      <span>{count(counts.total)}</span>
      <strong className="fail">{counts.failed > 0 && count(counts.failed)}</strong>
    </>
  );
}

/** All that is known of a row, for a pointer resting on it and for screen readers. */
export const inWords = (name: string, c: Tally & { last_at: number }) =>
  [
    name,
    plural(c.total, "request"),
    ...problems.filter(([key]) => c[key]).map(([key, label]) => `${count(c[key])} ${label.toLowerCase()}`),
    `last at ${dateTime(c.last_at)}`,
  ].join(", ");

/** With this many endpoints or fewer, all of them are in view and there is nothing to filter. */
const few = 20;

/** How the requests to a resource went, as its creature shows it. */
const worst = (c: Tally): Outcome => problems.find(([key]) => c[key])?.[0] ?? "passed";

/** Everything a session or project sent requests to, a resource at a time. */
export function Endpoints({ project, list, picked, searching }: { project: string; list: Endpoint[]; picked?: Endpoint; searching: boolean }) {
  const { path } = useContext(Shown);
  const [text, setText] = useState("");
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const wanted = text.trim().toLowerCase();
  const shown = list.filter((e) => nameOf(e).toLowerCase().includes(wanted));
  const openAtFirst = searching || !!wanted || list.length <= few;
  const all = sum(list);
  const about = (words: string) => ({ "aria-label": words, title: words });

  const row = (e: Endpoint, inside: boolean) => (
    <li key={nameOf(e)}>
      <Link
        to={`?endpoint=${encodeURIComponent(nameOf(e))}`}
        className={inside ? "endpoint inside" : "endpoint"}
        aria-current={e === picked ? "true" : undefined}
        {...about(inWords(nameOf(e), e))}
      >
        <code>
          {!inside && <Face project={project} resource={e.resource} outcome={worst(e)} size={22} />}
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
    <nav className="endpoints" aria-label="Endpoints">
      <div className="endpoint titles">
        {list.length > few ? (
          <input
            type="search"
            className="field"
            placeholder={`Filter ${count(list.length)} endpoints`}
            aria-label="Filter endpoints"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setChoices({}); // a match must not stay folded away
            }}
          />
        ) : (
          <span />
        )}
        <span className="trend" />
        <span aria-hidden="true">Requests</span>
        <span aria-hidden="true">{all.failed > 0 && "Failed"}</span>
      </div>
      <ul className="rows">
        {list.length > 1 && (
          <li>
            <Link to={`${path}?view=endpoints`} className="endpoint" aria-current={picked ? undefined : "true"} {...about(inWords("All endpoints", all))}>
              <span className="all">All endpoints</span>
              <Cells counts={all} />
            </Link>
          </li>
        )}
        {byResource(shown).map(({ name, endpoints, counts }) => {
          if (endpoints.length === 1) return row(endpoints[0]!, false);
          const open = choices[name] ?? (openAtFirst || (!!picked && endpoints.includes(picked)));
          return (
            <li key={name}>
              <button
                type="button"
                className="endpoint resource"
                aria-expanded={open}
                {...about(inWords(`${name}, ${endpoints.length} endpoints`, counts))}
                onClick={() => setChoices({ ...choices, [name]: !open })}
              >
                <span className="resource-name">
                  <Face project={project} resource={name} outcome={worst(counts)} size={22} />
                  <Icon name="chevron" />
                  <code>
                    <Safe text={name} />
                  </code>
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
