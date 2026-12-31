import { type CSSProperties, type ReactNode, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Proof } from "../components/body";
import { Coil } from "../components/coil";
import { ExchangeDetails } from "../components/exchange";
import { Face, Faces } from "../components/face";
import { ArrowLink, Link } from "../components/link";
import { Notice } from "../components/notice";
import { Pill } from "../components/pill";
import { Facts, RequestLine, Why } from "../components/text";
import { Thread, Threads } from "../components/threads";
import { Change, Verdict } from "../components/verdict";
import type { Broke, Exchange, Fixed, Item, Run, Session, StoryData, Used } from "../lib/api";
import { count, date, duration, minute, plural, sameDay, slow, span, tones } from "../lib/format";
import { scopeOf } from "../lib/history";
import { ask, useApi, useMeasure, useNow } from "../lib/hooks";
import { relaxed, verdict } from "../lib/verdict";
import { Dock } from "./story-dock";
import "./story.css";

/** Up to this many requests, each is shown. */
const few = 24;

/** Lanes beside the main line. When more lines are open at once, the last lane holds several. */
const maxLanes = 4;

/** How many requests of a run are shown when it is opened. */
const runPage = 100;

interface Props {
  project: string;
  /** Undefined for all sessions of the project. */
  session?: Session;
  /** What requests were sent to. */
  used: Used[];
}

/** A line that leaves the main one where something broke. */
export interface Branch {
  item: Broke;
  lane: number;
  from: number;
  /** The item that fixed it. */
  to?: number;
}

/** Gives each line the lane nearest to the main line that is free. */
function branchesOf(items: Item[]): Branch[] {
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
  const { data, error } = useApi<StoryData>(`/api/story?${new URLSearchParams(scopeOf(project, session))}`);
  const items = data?.items ?? none;
  const branches = useMemo(() => branchesOf(items), [items]);
  const total = items.reduce((sum, item) => sum + (item.kind === "run" ? item.count : 1), 0);
  const [allShown] = useState(total <= few); // decided once, so nothing folds under the reader
  const open = branches.filter((t) => t.item.open);

  const [box, place] = useMeasure(measure, { x: 0, width: 0, bottom: 0, first: 0, last: 0, at: {} as Record<number, number> }, [data]);
  useFollow(data);
  if (!data) return <Notice title={error.message} />;
  if (items.length === 0 && data.sending.length === 0) return <Notice title="No requests here" />;

  const gap = place.width < 640 ? 13 : 26;
  const laneX = (lane: number) => place.x + 36 + gap * lane; // the first is clear of the faces
  const lanes = Math.max(0, ...branches.map((t) => t.lane + 1));
  const proof = open.findLast((t) => t.item.exchange.outcome === "failed")?.item; // the newest, in full
  const first = items[0]?.at ?? data.sending[0]!.created_at;
  const last = data.sending[0]?.created_at ?? items.at(-1)!.at;

  return (
    <div className="story" ref={box} style={{ "--lanes": `${lanes && 20 + (lanes - 1) * gap}px` } as CSSProperties}>
      <Threads>
        {place.width > 0 && <Thread tone="running" d={`M${place.x} ${place.first}V${open.length ? place.last : place.bottom + 24}`} />}
        {branches.map((t) => {
          const from = place.at[t.from];
          const to = t.to === undefined ? undefined : place.at[t.to];
          if (from === undefined || (t.to !== undefined && to === undefined)) return null; // not measured yet
          const d = threadPath(place.x, laneX(t.lane), from, to, t.item.open ? place.bottom + 24 : undefined);
          return (
            <g key={t.item.line} className={tones[t.item.exchange.outcome]}>
              <Thread d={d} halo />
              {t.item.later && <circle className="pass" cx={laneX(t.lane)} cy={from + 52} r="5" />}
            </g>
          );
        })}
      </Threads>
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
          return <BrokeItem key={`broke ${item.exchange.id}`} item={item} {...about} fixed={branches.find((t) => t.item === item)?.to !== undefined} proof={item === proof} />;
        })}
        {data.sending.map((e) => (
          <Sending key={e.id} exchange={e} />
        ))}
        <li className={open.length ? "end" : "end passing"}>
          <Time at={last} before={items.at(-1)?.at} />
          <span className="node" />
        </li>
      </ol>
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

/** What was sent, and in which session. */
const Where = ({ exchange: e, named }: { exchange: Exchange; named: boolean }) => (
  <>
    <RequestLine of={e} />
    {named && <span>in {e.session}</span>}
  </>
);

interface MomentProps {
  at: number;
  before?: number;
  /** Among the items. A line leaves the main one here, or comes back to it. */
  index?: number;
  exchange: Exchange;
  /** The page about it. */
  to?: string;
  /** Beside its reason. */
  beside?: ReactNode;
  children: ReactNode;
}

/** Something that happened: when, to what, why it was asked, and what came of it. */
const Moment = ({ at, before, index, exchange: e, to, beside, children }: MomentProps) => (
  <li className="moment">
    <Time at={at} before={before} />
    <span className="node" data-item={index}>
      <Face project={e.project} resource={e.resource} outcome={e.outcome} size={44} ringed />
    </span>
    <div>
      <h3>
        <Why to={to}>{e.why}</Why>
        {beside}
      </h3>
      {children}
    </div>
  </li>
);

function BrokeItem({ item, index, before, named, fixed, proof }: About & { item: Broke; fixed: boolean; proof: boolean }) {
  const e = item.exchange;
  const tries = item.tries ?? 0;
  return (
    <Moment at={item.at} before={before} index={index} exchange={e} to={`/turn/${e.id}`}>
      <Facts>
        <Where exchange={e} named={named} />
        <Verdict exchange={e} />
      </Facts>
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
          <ArrowLink to={`/turn/${e.id}`}>Details</ArrowLink>
        </p>
      )}
      {fixed && item.times && <p className="after">Comes and goes: broke {item.times} times</p>}
    </Moment>
  );
}

const gotText = (e: Exchange) => <b className={tones[e.outcome]}>{e.outcome === "failed" ? `got ${verdict(e).got}` : verdict(e).got}</b>;

function FixedItem({ item, index, before, named }: About & { item: Fixed }) {
  const e = item.exchange;
  const tries = (item.tries ?? 0) + 1;
  const eased = relaxed(item.before, e);
  return (
    <Moment at={item.at} before={before} index={index} exchange={e} to={`/turn/${e.id}`} beside={<Pill tone={eased ? "blocked" : "pass"}>{eased ? "Check changed" : "Fixed"}</Pill>}>
      <Facts>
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
      </Facts>
    </Moment>
  );
}

function RunItem({ run, project, session, before, openAtFirst }: Omit<About, "index"> & { run: Run; session?: Session; openAtFirst: boolean }) {
  const [open, setOpen] = useState(openAtFirst);
  if (run.exchange) return <Passed exchange={run.exchange} before={before} />;
  const path = `/api/exchanges?${new URLSearchParams({ ...scopeOf(project, session), outcome: "passed", from: String(run.first), to: String(run.last), limit: String(runPage) })}`;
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
          <Why>{e.why}</Why>
          <RequestLine of={e} />
          {e.duration_ms >= slow && <small>{duration(e.duration_ms)}</small>}
          <b className="pass">{e.status}</b>
        </button>
        {open && <ExchangeDetails id={e.id} />}
      </div>
    </li>
  );
}

/** Quick ones are answered before there is anything to read, so they are left out. */
function Sending({ exchange: e }: { exchange: Exchange }) {
  const waited = useNow(200) - e.created_at;
  if (waited < slow) return null;
  return (
    <Moment at={e.created_at} exchange={e}>
      <Facts>
        <Where exchange={e} named={false} />
        <b className="running">waiting for {duration(waited)}</b>
      </Facts>
    </Moment>
  );
}
