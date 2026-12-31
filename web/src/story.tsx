import { type CSSProperties, type ReactNode, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Broke, Detail, Exchange, Fixed, Item, Run, Session, StoryData, Used } from "./api";
import { Face, Faces } from "./creatures";
import { count, date, duration, minute, plural, resourceName, sameDay, span, target, tones } from "./format";
import { ask, useApi, useMeasure, useNow } from "./hooks";
import { StepBody } from "./pages";
import { BodyText, Change, HandOver, Icon, Link, Notice, Pill, Safe, Verdict, verdict, verdictText } from "./ui";

/** Up to this many requests, each is shown. */
const few = 24;
/** Lanes beside the main line. When more lines are open at once, the last lane holds several. */
const maxLanes = 4;
/** How many requests of a run are shown when it is opened. */
const runPage = 100;
/** From this many milliseconds on, a request that is being sent is shown, and how long one took is worth a word. */
const slow = 1000;

interface Props {
  project: string;
  /** Undefined for all sessions of the project. */
  session?: Session;
  /** What requests were sent to. */
  used: Used[];
}

/** A line that leaves the main one where something broke. */
interface Thread {
  item: Broke;
  lane: number;
  from: number;
  /** The item that fixed it. */
  to?: number;
}

/** Gives each line the lane nearest to the main line that is free. */
function threadsOf(items: Item[]): Thread[] {
  const fixedAt = new Map(items.flatMap((item, i) => (item.kind === "fixed" && item.line ? [[item.line, i] as const] : [])));
  const until: number[] = [];
  return items.flatMap((item, from) => {
    if (item.kind !== "broke") return [];
    const to = fixedAt.get(item.line);
    let lane = until.findIndex((end) => end < from);
    if (lane < 0) lane = Math.min(until.length, maxLanes - 1);
    until[lane] = to ?? (item.open ? Number.POSITIVE_INFINITY : from);
    return [{ item, lane, from, to }];
  });
}

/**
 * A session or project as one line, from the first request to the last. What is not answered as expected leaves the
 * line, and comes back when it is. What never came back runs down to the button that hands it to the agent.
 */
export function StoryPage({ project, session, used }: Props) {
  const { data, error } = useApi<StoryData>(`/api/story?${new URLSearchParams({ project, ...(session && { session: String(session.id) }) })}`);
  const items = data?.items ?? none;
  const threads = useMemo(() => threadsOf(items), [items]);
  const total = items.reduce((sum, item) => sum + (item.kind === "run" ? item.count : 1), 0);
  const [allShown] = useState(total <= few); // decided once, so nothing folds under the reader
  const open = threads.filter((t) => t.item.open);

  const [box, place] = useMeasure(measure, { x: 0, width: 0, bottom: 0, first: 0, last: 0, at: {} as Record<number, number> }, [data]);
  useFollow(data);
  if (!data) return <Notice title={error.message} />;
  if (items.length === 0 && data.sending.length === 0) return <Notice title="No requests here" />;

  const gap = place.width < 640 ? 13 : 26;
  const laneX = (lane: number) => place.x + 36 + gap * lane; // the first is clear of the faces
  const lanes = Math.max(0, ...threads.map((t) => t.lane + 1));
  const proof = open.findLast((t) => t.item.exchange.outcome === "failed")?.item; // the newest, in full
  const first = items[0]?.at ?? data.sending[0]!.created_at;
  const last = data.sending[0]?.created_at ?? items.at(-1)!.at;

  return (
    <div className="story" ref={box} style={{ "--lanes": `${lanes && 20 + (lanes - 1) * gap}px` } as CSSProperties}>
      <svg className="threads" aria-hidden="true">
        {place.width > 0 && <path className="trunk" d={`M${place.x} ${place.first}V${open.length ? place.last : place.bottom + 24}`} />}
        {threads.map((t) => {
          const from = place.at[t.from];
          const to = t.to === undefined ? undefined : place.at[t.to];
          if (from === undefined || (t.to !== undefined && to === undefined)) return null; // not measured yet
          const d = threadPath(place.x, laneX(t.lane), from, to, t.item.open ? place.bottom + 24 : undefined);
          return (
            <g key={t.item.line} className={tones[t.item.exchange.outcome]}>
              <path className="halo" d={d} />
              <path className="thread" d={d} />
              {t.item.later && <circle className="pass" cx={laneX(t.lane)} cy={from + 52} r="5" />}
            </g>
          );
        })}
      </svg>
      <ol>
        <li className="end">
          <Time at={first} />
          <span className="node" />
          <span>{data.skipped > 0 && `${count(data.skipped)} earlier events are not shown`}</span>
        </li>
        {items.map((item, i) => {
          const about = { project, index: i, before: i ? items[i - 1]!.at : first, named: !session };
          if (item.kind === "run") return <RunItem key={`run ${item.first}`} run={item} {...about} session={session} openAtFirst={allShown} />;
          if (item.kind === "fixed") return <FixedItem key={`fixed ${item.exchange.id}`} item={item} {...about} />;
          return <BrokeItem key={`broke ${item.exchange.id}`} item={item} {...about} fixed={threads.find((t) => t.item === item)?.to !== undefined} proof={item === proof} />;
        })}
        {data.sending.map((e) => (
          <Sending key={e.id} exchange={e} />
        ))}
        <li className={open.length ? "end" : "end passing"}>
          <Time at={last} before={items.at(-1)?.at} />
          <span className="node" />
        </li>
      </ol>
      <div className="room" />
      <Dock project={project} session={session} used={used} total={total} open={open} fixed={items.filter((i) => i.kind === "fixed").length} x={place.x} laneX={laneX} />
    </div>
  );
}

const none: Item[] = [];

/** Where the main line is, how high what broke and what was fixed is on it, and where the dock begins. */
function measure(box: HTMLDivElement) {
  const nodes = [...box.querySelectorAll<HTMLElement>(":scope > ol > li > .node")];
  const room = box.querySelector<HTMLElement>(".room")!;
  const middle = (n: HTMLElement) => n.offsetTop + n.offsetHeight / 2;
  return {
    x: nodes[0]!.offsetLeft + nodes[0]!.offsetWidth / 2,
    width: box.clientWidth,
    bottom: room.offsetTop + room.offsetHeight,
    first: middle(nodes[0]!),
    last: middle(nodes.at(-1)!),
    at: Object.fromEntries(nodes.filter((n) => n.dataset.item).map((n) => [Number(n.dataset.item), middle(n)])),
  };
}

/** From the main line at height from, out to x = to, and down: back to the line at height back, or on to the end. */
function threadPath(x: number, to: number, from: number, back?: number, end?: number) {
  const out = `M${x} ${from + 8}Q${to} ${from + 14} ${to} ${from + 42}`;
  if (back !== undefined) return `${out}V${Math.max(from + 42, back - 42)}Q${to} ${back - 14} ${x} ${back - 8}`;
  return `${out}V${end ?? from + 46}`;
}

/** Stays at the end while new requests come in, if the reader is there. */
function useFollow(news: unknown) {
  const following = useRef(false);
  useEffect(() => {
    const onScroll = () => {
      following.current = window.scrollY > 0 && window.innerHeight + window.scrollY > document.documentElement.scrollHeight - 60;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    if (following.current) window.scrollTo(0, document.documentElement.scrollHeight);
  }, [news]);
}

/** When something was, as far as it was not at the time before it. */
function Time({ at, before }: { at: number; before?: number }) {
  return (
    <time title={new Date(at).toLocaleString("en-GB")}>
      {!sameDay(at, before ?? Date.now()) && <strong>{date(at)}</strong>}
      {(before === undefined || minute(at) !== minute(before) || !sameDay(at, before)) && minute(at)}
    </time>
  );
}

interface About {
  project: string;
  /** Among the items. */
  index: number;
  /** When the item above it was. */
  before: number;
  /** Whether to say in which session it was. */
  named: boolean;
}

const Where = ({ exchange: e, named }: { exchange: Exchange; named: boolean }) => (
  <>
    <code>
      {e.method} <Safe text={target(e.url)} />
    </code>
    {named && <span>in {e.session}</span>}
  </>
);

function BrokeItem({ item, index, before, named, fixed, proof }: About & { item: Broke; fixed: boolean; proof: boolean }) {
  const e = item.exchange;
  const tries = item.tries ?? 0;
  return (
    <li className="moment">
      <Time at={item.at} before={before} />
      <span className="node" data-item={index}>
        <Face project={e.project} resource={e.resource} outcome={e.outcome} size={44} ringed />
      </span>
      <div>
        <h3>
          <Link to={`/turn/${e.id}`}>{e.why}</Link>
        </h3>
        <p className="about">
          <Where exchange={e} named={named} />
          <Verdict exchange={e} />
        </p>
        {proof && <Proof id={(item.latest ?? e).id} />}
        {!fixed && (
          <p className="after">
            <span>
              {item.times && `Comes and goes: broke ${item.times} times. `}
              {item.later ? (
                <>
                  Fixed later, in <Link to={`/turn/${item.later.id}`}>{item.later.session}</Link>
                </>
              ) : tries === 0 ? (
                "Not tried again"
              ) : (
                <>
                  Tried {tries === 1 ? "once more" : `${count(tries)} times since`}, {item.varied && item.latest ? <>the last time {gotText(item.latest)}</> : tries === 1 ? "same answer" : "always the same answer"}
                </>
              )}
            </span>
            <Link to={`/turn/${e.id}`} className="go">
              Details
              <Icon name="chevron" />
            </Link>
          </p>
        )}
        {fixed && item.times && <p className="after">Comes and goes: broke {item.times} times</p>}
      </div>
    </li>
  );
}

const gotText = (e: Exchange) => <b className={tones[e.outcome]}>{e.outcome === "failed" ? `got ${verdict(e).got}` : verdict(e).got}</b>;

/** What was sent and what came back, side by side. */
export function Proof({ id }: { id: number }) {
  const { data: e } = useApi<Detail>(`/api/exchanges/${id}`);
  if (!e || (!e.request_body.hash && !e.response_body.hash)) return null;
  return (
    <div className="proof">
      {e.request_body.hash && (
        <section>
          <h4>Sent</h4>
          <BodyText body={e.request_body} />
        </section>
      )}
      {e.response_body.hash && (
        <section className={tones[e.outcome]}>
          <h4>Answered</h4>
          <BodyText body={e.response_body} />
        </section>
      )}
    </div>
  );
}

/** Whether what was asked for changed, and not what came back. */
export function relaxed(before: Exchange, after: Exchange) {
  const failed = before.checks.filter((c) => !c.passed);
  return before.outcome === "failed" && before.status === after.status && failed.length > 0 && failed.every((c) => !after.checks.some((d) => d.expression === c.expression));
}

function FixedItem({ item, index, before, named }: About & { item: Fixed }) {
  const e = item.exchange;
  const tries = (item.tries ?? 0) + 1;
  const eased = relaxed(item.before, e);
  return (
    <li className="moment">
      <Time at={item.at} before={before} />
      <span className="node" data-item={index}>
        <Face project={e.project} resource={e.resource} size={44} ringed />
      </span>
      <div>
        <h3>
          <Link to={`/turn/${e.id}`}>{e.why}</Link>
          <Pill tone={eased ? "blocked" : "pass"}>{eased ? "Check changed" : "Fixed"}</Pill>
        </h3>
        <p className="about">
          {named && <Where exchange={e} named />}
          <span>
            after {span(e.created_at - item.since)}
            {tries > 1 && ` and ${plural(tries, "tr").replace(/trs$/, "tries")}`}
            {!item.line && !named && (
              <>
                , broke in <Link to={`/turn/${item.before.id}`}>{item.before.session}</Link>
              </>
            )}
          </span>
          {eased ? <span>the answer is still {item.before.status}</span> : <Change before={item.before} after={e} />}
        </p>
      </div>
    </li>
  );
}

/** A line wound up: the more requests it stands for, the longer it is. */
function Coil({ of }: { of: number }) {
  const turns = 2 + Math.round(Math.log10(of) * 1.7);
  const height = turns * 5.5 + 13;
  return (
    <svg className="coil" width="22" height={height} aria-hidden="true">
      <rect width="22" height={height} rx="11" />
      {Array.from({ length: turns }, (_, i) => (
        <path key={i} d={`M4 ${i * 5.5 + 10.5}q7-3 14 0`} />
      ))}
    </svg>
  );
}

function RunItem({ run, project, session, before, openAtFirst }: Omit<About, "index"> & { run: Run; session?: Session; openAtFirst: boolean }) {
  const [open, setOpen] = useState(openAtFirst);
  if (run.exchange) return <Passed exchange={run.exchange} before={before} />;
  const path = `/api/exchanges?${new URLSearchParams({ project, ...(session && { session: String(session.id) }), outcome: "passed", from: String(run.first), to: String(run.last), limit: String(runPage) })}`;
  if (open) return <Unwound path={path} run={run} before={before} />;
  return (
    <li className="run">
      <Time at={run.at} before={before} />
      <span className="node">
        <Coil of={run.count} />
      </span>
      <button type="button" aria-expanded="false" title="Show them" onPointerEnter={() => ask(path)} onClick={() => startTransition(() => setOpen(true))}>
        {count(run.count)} answered as expected
        <Faces project={project} of={run.resources.map((name) => ({ name }))} most={6} />
      </button>
    </li>
  );
}

function Unwound({ path, run, before }: { path: string; run: Run; before: number }) {
  const { data } = useApi<{ exchanges: Exchange[]; more: boolean }>(path);
  const list = [...(data?.exchanges ?? [])].reverse();
  return (
    <>
      {data?.more && (
        <li className="run">
          <span />
          <span className="node">
            <Coil of={run.count - list.length} />
          </span>
          <span>{count(run.count - list.length)} more before these</span>
        </li>
      )}
      {list.map((e, i) => (
        <Passed key={e.id} exchange={e} before={i ? list[i - 1]!.created_at : before} />
      ))}
    </>
  );
}

function Passed({ exchange: e, before }: { exchange: Exchange; before: number }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="passed">
      <Time at={e.created_at} before={before} />
      <span className="node">
        <Face project={e.project} resource={e.resource} outcome={e.outcome} size={28} />
      </span>
      <div>
        <button type="button" aria-expanded={open} onClick={() => startTransition(() => setOpen(!open))}>
          <span>{e.why}</span>
          <code>
            {e.method} <Safe text={target(e.url)} />
          </code>
          {e.duration_ms >= slow && <small>{duration(e.duration_ms)}</small>}
          <b className="pass">{e.status}</b>
        </button>
        {open && <StepBody id={e.id} />}
      </div>
    </li>
  );
}

/** Quick ones are answered before there is anything to read, so they are left out. */
function Sending({ exchange: e }: { exchange: Exchange }) {
  const waited = useNow(200) - e.created_at;
  if (waited < slow) return null;
  return (
    <li className="moment">
      <Time at={e.created_at} />
      <span className="node">
        <Face project={e.project} resource={e.resource} outcome="sending" size={44} ringed />
      </span>
      <div>
        <h3>
          <span>{e.why}</span>
        </h3>
        <p className="about">
          <Where exchange={e} named={false} />
          <b className="running">waiting for {duration(waited)}</b>
        </p>
      </div>
    </li>
  );
}

interface DockProps {
  project: string;
  session?: Session;
  used: Used[];
  total: number;
  open: Thread[];
  fixed: number;
  x: number;
  laneX: (lane: number) => number;
}

/** How many open lines have a row of their own. */
const dockRows = 3;

/** Where the lines end: those still open at the button for the agent, and otherwise all is well. */
function Dock({ project, session, used, total, open, fixed, x, laneX }: DockProps) {
  // The outermost line comes first, so that they do not cross on their way to the right.
  const own = open.length > dockRows ? open.slice(-(dockRows - 1)) : open;
  const rest = open.slice(0, open.length - own.length);
  const rows = [...own].sort((a, b) => b.lane - a.lane || b.from - a.from);
  const [box, place] = useMeasure(
    (dock: HTMLElement) => {
      const { left, top } = dock.getBoundingClientRect();
      const at = (e: Element) => {
        const r = e.getBoundingClientRect();
        return { from: r.left - left, to: r.right - left, y: r.top - top + r.height / 2 };
      };
      return { rows: [...dock.querySelectorAll("li")].map(at), end: at(dock.querySelector(".press")!) };
    },
    { rows: [] as { from: number; to: number; y: number }[], end: { from: 0, to: 0, y: 0 } },
    [open, x],
  );
  const { end } = place;
  const riders = used.slice(0, 10);
  /** Down a lane, from where the story fades above the dock, and to the right. */
  const turn = (from: number, to: number, y: number) => {
    const curve = Math.min(26, to - from, y);
    return `M${from} -26V${y - curve}Q${from} ${y} ${from + curve} ${y}H${to}`;
  };

  const text = `These requests of argon project "${project}"${session ? `, session "${session.title}",` : ""} are not answered as expected yet:
${open.map(({ item: { latest, exchange } }) => latest ?? exchange).map((e) => `- #${e.id} ${e.method} ${target(e.url)}: "${e.why}", ${verdictText(e)}`).join("\n")}
"argon show ID" prints what was sent and what came back. Find the cause, fix it, and send each again with "argon replay ID".`;

  return (
    <footer className="dock" ref={box}>
      <svg className="threads" aria-hidden="true">
        {/* On a phone the end is right below the line. */}
        {open.length === 0 && place.rows[0] && <path className="trunk" d={end.from < x ? `M${x} -26V${end.y}` : turn(x, end.from, place.rows[0].y)} />}
        {[...rows, ...(rest.length ? [undefined] : [])].map((t, i, all) => {
          const row = place.rows[i];
          if (!row) return null;
          const { from, to, y } = row;
          const start = to + 14;
          const into = end.y + (i - (all.length - 1) / 2) * 16;
          const room = end.from - 56 - start;
          const beads = Math.min((t?.item.tries ?? 0) + 1, Math.floor(room / 13));
          const lanes = t ? [t.lane] : [...new Set(rest.map((r) => r.lane))];
          return (
            <g key={t?.item.line ?? "rest"} className={tones[(t ?? rest.at(-1)!).item.exchange.outcome]}>
              {lanes.map((lane) => (
                <path key={lane} className="thread" d={turn(laneX(lane), from - 6, y)} />
              ))}
              {room > 20 && (
                <>
                  <path className="thread" d={`M${start} ${y}H${end.from - 56}C${end.from - 24} ${y} ${end.from - 26} ${into} ${end.from + 6} ${into}`} />
                  {t && Array.from({ length: beads }, (_, k) => <circle key={k} className="bead" cx={start + 10 + k * 13} cy={y} r="4.5" />)}
                </>
              )}
            </g>
          );
        })}
      </svg>
      {open.length > 0 ? (
        <>
          <ul>
            {rows.map(({ item: { exchange: e, tries = 0 } }) => (
              <li key={e.id} title={tries ? `Tried ${count(tries + 1)} times` : undefined}>
                <Face project={project} resource={e.resource} outcome={e.outcome} size={34} />
                <Link to={`/turn/${e.id}`}>{e.why}</Link>
              </li>
            ))}
            {rest.length > 0 && (
              <li>
                <Faces project={project} of={[...new Set(rest.map((t) => t.item.exchange.resource))].map((name) => ({ name, open: rest.find((t) => t.item.exchange.resource === name)!.item.exchange.outcome }))} most={4} size={28} />
                <span>and {rest.length} more above</span>
              </li>
            )}
          </ul>
          <HandOver text={text} note={`${count(open.length)} still open, with proof`} />
        </>
      ) : (
        <>
          <ul>
            <li className={place.rows[0] && place.rows[0].to - place.rows[0].from < riders.length * 78 ? "riders crowded" : "riders"}>
              {riders.map((r) => (
                <span key={r.name}>
                  <Face project={project} resource={r.name} size={36} />
                  <small>{resourceName(r.name)}</small>
                </span>
              ))}
            </li>
          </ul>
          <div className="hand-over">
            <span className="press calm">
              <Icon name="pass" size={36} />
            </span>
            <p>
              <strong>Nothing is open</strong>
              <span>{[plural(total, "request"), fixed > 0 && `${count(fixed)} fixed on the way`].filter(Boolean).join(", ") as ReactNode}</span>
            </p>
          </div>
        </>
      )}
    </footer>
  );
}
