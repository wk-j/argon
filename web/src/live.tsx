import { type KeyboardEvent, type MouseEvent, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Detail, Exchange } from "./api";
import { Face } from "./creatures";
import { ago, dateTime, duration, forAgent, plural, result, target, time, tones } from "./format";
import { type Connection, useApi } from "./hooks";
import { StepBody } from "./pages";
import { CopyButton, Icon, Notice, ResultPill, Safe } from "./ui";

/** How much time the field shows. */
const span = 60_000;
/** From this many milliseconds on, a request is drawn as a climb and is worth a look. */
const slow = 1000;
/** The field starts here; what is quicker lies on the line. */
const floor = 10;
const atMost = 500;
/** Up to this width the field has no room for names beside its marks. */
const narrow = 460;

const steps = [
  [10, "10 ms"],
  [100, "100 ms"],
  [1000, "1 s"],
  [10_000, "10 s"],
  [60_000, "1 min"],
  [600_000, "10 min"],
] as const;

const calm = matchMedia("(prefers-reduced-motion: reduce)");

const isSending = (e: Exchange) => e.outcome === "sending";
const endOf = (e: Exchange) => e.created_at + e.duration_ms;
const short = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);
const hostOf = (url: string) => /^https?:\/\/([^/?#]*)/.exec(url)?.[1] ?? url;
const nameOf = (e: Exchange) => short(`${e.method} ${target(e.url).split("?")[0]}`, 36);

/** The time, every so many milliseconds, or in each frame for 0. It stands still when not running, and after until. */
function useClock(every: number, running: boolean, until = Number.POSITIVE_INFINITY) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    let timer = 0;
    let frame = 0;
    const tick = () => {
      const at = Date.now();
      setNow(at);
      if (at > until) return;
      if (every) timer = window.setTimeout(tick, every);
      else frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [every, running, until]);
  return now;
}

interface List {
  exchanges: Exchange[];
  more: boolean;
}

/** Requests that went wrong in the same way, as their latest. */
interface Look {
  key: string;
  latest: Exchange;
  ids: number[];
}

/** What went wrong, was slow, or is being sent, latest first: a row stays where it is when its request is answered. */
function worthALook(recent: Exchange[], troubles: Exchange[]): Look[] {
  const one = (e: Exchange): Look => ({ key: String(e.id), latest: e, ids: [e.id] });
  const groups = new Map<string, Look>();
  for (const e of troubles) {
    const key = JSON.stringify([e.project, e.method, e.url, e.why, result(e)]);
    const group = groups.get(key);
    if (group) group.ids.push(e.id);
    else groups.set(key, { key, latest: e, ids: [e.id] });
  }
  const others = recent.filter((e) => isSending(e) || (e.outcome === "passed" && e.duration_ms >= slow)).map(one);
  return [...groups.values(), ...others].sort((a, b) => b.latest.created_at - a.latest.created_at);
}

/** Every request as it happens, of all projects. */
export function LivePage({ query, connection, lastAt }: { query: string; connection: Connection; lastAt: number }) {
  const path = (about: Record<string, string>) => `/api/exchanges?${new URLSearchParams({ ...about, q: query })}`;
  const recent = useApi<List>(path({ within: "1m", limit: String(atMost) }));
  const troubles = useApi<List>(path({ within: "1h", outcome: "failed,no_response,blocked", limit: "50" }));
  const [paused, setPaused] = useState<{ recent: List; troubles: List }>();
  const missed = useMissed(paused?.recent, recent.data);
  const shown = paused ?? { recent: recent.data, troubles: troubles.data };
  const items = shown.recent?.exchanges ?? none;
  const looks = useMemo(() => worthALook(items, shown.troubles?.exchanges ?? none), [items, shown.troubles]);

  // The first thing that went wrong opens by itself. After that only the reader chooses, so nothing changes under them.
  const first = looks.find((l) => l.latest.outcome !== "passed" && !isSending(l.latest))?.latest.id;
  const [opened, setOpened] = useState(first);
  const open = (id: number) => startTransition(() => setOpened(id));
  useEffect(() => {
    if (opened === undefined && first !== undefined) open(first);
  }, [opened, first]);

  if (!recent.data || !troubles.data) return <Notice title={(recent.error ?? troubles.error)!.message} />;
  const offline = connection === "offline";
  const running = !paused && !offline;
  return (
    <div className="watch">
      <div className="watch-main">
        <header className="watch-head">
          <h1>Live</h1>
          <Facts items={items} running={running} offline={offline} cut={!!shown.recent?.more} />
          <button
            type="button"
            aria-pressed={!!paused}
            disabled={offline && !paused}
            title={paused ? undefined : "Stops this page. Requests are still sent and recorded."}
            onClick={() => setPaused(paused ? undefined : { recent: recent.data!, troubles: troubles.data! })}
          >
            {paused ? `Resume${missed ? `, ${missed} new` : ""}` : "Pause"}
          </button>
        </header>
        <Field items={items} opened={opened} onOpen={open} running={running} offline={offline} lastAt={lastAt} />
        <Looks looks={looks} opened={opened} onOpen={open} running={running} />
      </div>
      <section className="opened" aria-label="Opened request" key={opened}>
        {opened === undefined ? (
          <Notice title="Nothing went wrong in the last hour">
            <p>Choose a request to see what was sent and what came back.</p>
          </Notice>
        ) : (
          <Opened id={opened} running={running} />
        )}
      </section>
    </div>
  );
}

const none: Exchange[] = [];

/** How many requests came since the page was paused. */
function useMissed(paused: List | undefined, current: List | undefined) {
  const [ids, setIds] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    if (!paused) return setIds(new Set());
    const last = paused.exchanges[0]?.id ?? 0;
    // Added up, because those older than a minute leave the list.
    setIds((before) => new Set([...before, ...(current?.exchanges ?? []).map((e) => e.id).filter((id) => id > last)]));
  }, [paused, current]);
  return ids.size;
}

function Facts({ items, running, offline, cut }: { items: Exchange[]; running: boolean; offline: boolean; cut: boolean }) {
  const now = useClock(1000, running);
  if (offline) return <p className="facts">Not connected. This is how it was at {time(now)}.</p>;
  const current = items.filter((e) => isSending(e) || endOf(e) > now - span);
  // Quick ones would come and go in here. Last, so that nothing moves when it changes.
  const sending = current.filter((e) => isSending(e) && now - e.created_at >= slow).length;
  return (
    <p className="facts">
      {[
        current.length > 0 && plural(new Set(current.map((e) => hostOf(e.url))).size, "API"),
        current.length > 0 && plural(new Set(current.map((e) => e.project)).size, "project"),
        cut && `only the newest ${atMost} are shown`,
        sending > 0 && `${sending} being sent`,
      ]
        .filter(Boolean)
        .join("  ·  ")}
    </p>
  );
}

interface FieldProps {
  items: Exchange[];
  opened?: number;
  onOpen: (id: number) => void;
  running: boolean;
  offline: boolean;
  /** When the latest request of all was sent. */
  lastAt: number;
}

/**
 * The last minute, with now at the right. A request rises while it waits, on a scale of 10 ms to 1 minute, and drifts
 * left once it was answered.
 */
function Field({ items, opened, onOpen, running, offline, lastAt }: FieldProps) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const measure = () => setSize({ width: box.current!.clientWidth, height: box.current!.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  const sending = useMemo(() => items.filter(isSending).reverse(), [items]); // longest first
  const finished = useMemo(() => items.filter((e) => !isSending(e)), [items]);
  const latest = useMemo(() => finished.reduce((last, e) => Math.max(last, endOf(e)), 0), [finished]);
  const chosen = items.find((e) => e.id === opened);
  // Each frame is drawn only while a slow request rises. What was answered is moved by the browser itself.
  const rising = sending.some((e) => Date.now() - e.created_at >= slow);
  const now = useClock(calm.matches ? 1000 : rising ? 0 : sending.length ? 100 : 500, running, sending.length ? undefined : latest + span);
  const waited = (e: Exchange) => Math.max(0, now - e.created_at);

  const left = 60;
  const right = size.width - 18;
  const top = 54; // a name fits between the title and a mark at the top
  const bottom = size.height - 34;
  const width = right - left;
  const ceiling = sending.some((e) => waited(e) > span) || finished.some((e) => e.duration_ms > span) ? 600_000 : span;
  const x = (at: number) => right - ((now - at) / span) * width;
  const y = (ms: number) => heightOf(ms, ceiling, top, bottom);

  const scale = useMemo(
    () => (
      <svg width={size.width} height={size.height} aria-hidden="true">
        <text className="tick" x="10" y="14">
          Time to answer
        </text>
        {steps.map(([ms, label]) => {
          if (ms > ceiling) return null;
          const at = heightOf(ms, ceiling, top, bottom);
          return (
            <g key={ms}>
              <path className="grid" d={`M${left} ${at}H${right}`} />
              <text className="tick" x="10" y={at + 4}>
                {label}
              </text>
            </g>
          );
        })}
        {[60, 45, 30, 15, 0].map(
          (s) =>
            (width > narrow || s % 30 === 0) && (
              <text key={s} className="tick" x={right - (s / 60) * width} y={bottom + 28} textAnchor={s === 60 ? "start" : s ? "middle" : "end"}>
                {s ? `${s} s ago` : "now"}
              </text>
            ),
        )}
      </svg>
    ),
    [size, width, right, bottom, ceiling],
  );
  // Drawn once for each list and then only moved: x is counted from the latest end.
  const marks = useMemo(
    () => width > 0 && <Marks finished={finished} from={latest} width={width} ceiling={ceiling} top={top} bottom={bottom} opened={opened} />,
    [finished, latest, width, ceiling, bottom, opened],
  );
  const past = useRef<HTMLDivElement>(null);
  const stood = running && !calm.matches ? undefined : now;
  useLayoutEffect(() => {
    if (!past.current || !latest) return;
    // From the time of this frame, so that a new list goes on exactly where the one before it was.
    const frame = Number(document.timeline.currentTime);
    const from = right - (((stood ?? Date.now() - performance.now() + frame) - latest) / span) * width;
    const to = stood === undefined ? from - 1.1 * width : from;
    const drift = past.current.animate({ transform: [`translateX(${from}px)`, `translateX(${to}px)`] }, { duration: 1.1 * span, fill: "forwards" });
    drift.startTime = frame;
    return () => drift.cancel();
  }, [latest, right, width, stood]);
  const visible = sending.length > 0 || latest > now - span;

  const choose = (event: MouseEvent) => {
    const { left: boxLeft, top: boxTop } = box.current!.getBoundingClientRect();
    let nearest: number | undefined;
    let distance = 28;
    for (const e of items) {
      const [ex, ey] = isSending(e) ? [right, y(waited(e))] : [x(endOf(e)), y(e.duration_ms)];
      const d = Math.hypot(event.clientX - boxLeft - ex, event.clientY - boxTop - ey);
      if (ex >= left - 5 && d < distance) [nearest, distance] = [e.id, d];
    }
    if (nearest !== undefined) onOpen(nearest);
  };
  const step = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const order = [...finished.filter((e) => endOf(e) > now - span).sort((a, b) => endOf(a) - endOf(b)), ...sending];
    const at = order.findIndex((e) => e.id === opened);
    const next = order[at < 0 ? order.length - 1 : at + by];
    if (next) onOpen(next.id);
  };

  // Quick ones are answered before there is anything to read. They appear with their answer.
  const climbing = sending.filter((e) => waited(e) >= slow);
  let labelled = Number.NEGATIVE_INFINITY; // climbing is sorted from the top down
  return (
    // biome-ignore lint: the arrow keys do what a click does
    <div ref={box} className="field-box" tabIndex={0} role="group" aria-label="Requests of the last minute. The left and right arrow keys choose one." onClick={choose} onKeyDown={step}>
      {width > 0 && scale}
      <div className="field-past">
        <div ref={past}>
          <svg aria-hidden="true">
            {marks}
            {width > 0 && chosen && !isSending(chosen) && (
              <Callout exchange={chosen} x={((endOf(chosen) - latest) / span) * width} y={y(chosen.duration_ms)} at={x(endOf(chosen))} left={left} right={right} bottom={bottom} />
            )}
          </svg>
        </div>
      </div>
      {width > 0 && (
        <svg width={size.width} height={size.height} aria-hidden="true" className={offline ? "unsure" : undefined}>
          <defs>
            <linearGradient id="climb" x1="0" y1="0" x2="0" y2="1">
              <stop className="climb" offset="0" stopOpacity="0.22" />
              <stop className="climb" offset="1" stopOpacity="0" />
            </linearGradient>
            {/* What gets older than the field fades out, as the lists do at their ends. */}
            <linearGradient id="leaving" gradientUnits="userSpaceOnUse" x1={left} x2={left + 48} y1="0" y2="0">
              <stop offset="0" stopColor="#000" />
              <stop offset="1" stopColor="#fff" />
            </linearGradient>
            <mask id="minute" maskUnits="userSpaceOnUse" x={left} y="0" width={width + 24} height={size.height}>
              <rect x={left} y="0" width={width + 24} height={size.height} fill="url(#leaving)" />
            </mask>
          </defs>
          <g mask="url(#minute)">
            {climbing.map((e, i) => {
              const line = climb(waited(e), right, width, y);
              return (
                <g key={e.id} className="climbing">
                  {i === 0 && <path d={`${line}V${bottom}H${right - (Math.min(waited(e), span) / span) * width}Z`} fill="url(#climb)" stroke="none" />}
                  <path className="line" d={line} />
                </g>
              );
            })}
          </g>
          {climbing.map((e) => {
            const ms = waited(e);
            const at = y(ms);
            const main = labelled === Number.NEGATIVE_INFINITY;
            const label = main || at - labelled > 38;
            if (label) labelled = at;
            return (
              <g key={e.id} className={e.id === opened ? "climbing chosen" : "climbing"}>
                <circle className="glow" cx={right} cy={at} r="14" />
                <circle className="head" cx={right} cy={at} r="6" />
                {label && (
                  <g textAnchor="end">
                    <text className={main ? "timer main" : "timer"} x={right - 18} y={at - 25}>
                      {duration(ms)}
                    </text>
                    <text className="route-name" x={right - 18} y={at - 9}>
                      {nameOf(e)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      )}
      {!visible && (
        <div className="field-empty">
          <strong>Nothing sent in the last minute</strong>
          <span>The latest request was {ago(lastAt, Date.now()) === "now" ? "just now" : `at ${dateTime(lastAt)}`}. New ones appear here by themselves.</span>
        </div>
      )}
    </div>
  );
}

/** Where a duration lies between bottom and top, on a logarithmic scale. */
const heightOf = (ms: number, ceiling: number, top: number, bottom: number) =>
  bottom - (Math.log(Math.min(Math.max(ms, floor), ceiling) / floor) / Math.log(ceiling / floor)) * (bottom - top);

/** The way of a request that waited ms, ending at x = end. What is older than the field is left out. */
function climb(ms: number, end: number, width: number, y: (ms: number) => number) {
  const from = Math.max(0, ms - span);
  const points = Array.from({ length: 49 }, (_, i) => {
    const at = from + (ms - from) * (i / 48) ** 2; // it rises fastest at first
    return `${(end - ((ms - at) / span) * width).toFixed(1)} ${y(at).toFixed(1)}`;
  });
  return `M${points.join("L")}`;
}

interface MarksProps {
  finished: Exchange[];
  /** The time at x = 0. */
  from: number;
  width: number;
  ceiling: number;
  top: number;
  bottom: number;
  opened?: number;
}

function Marks({ finished, from, width, ceiling, top, bottom, opened }: MarksProps) {
  const y = (ms: number) => heightOf(ms, ceiling, top, bottom);
  const taken: [number, number][] = [];
  // Ordinary ones first, so that they never cover the others.
  const order = [...finished].sort((a, b) => Number(a.outcome !== "passed") - Number(b.outcome !== "passed"));
  return order.map((e) => {
    const x = ((endOf(e) - from) / span) * width;
    const at = y(e.duration_ms);
    const long = e.duration_ms >= slow;
    // A name is left out where another one is, and for the chosen one, which has its own. The list has them all.
    const named = long && width > narrow && e.id !== opened && !taken.some(([tx, ty]) => Math.abs(tx - x) < 260 && Math.abs(ty - at) < 40);
    if (named) taken.push([x, at]);
    return (
      <g key={e.id} className={`mark-${e.outcome}`}>
        {long && <path className="line" d={climb(e.duration_ms, x, width, y)} />}
        <Shape outcome={e.outcome} x={x} y={at} big={long} />
        {named && (
          <g textAnchor="end">
            <text className="why" x={x - 13} y={at - 27}>
              {short(e.why, 38)}
            </text>
            <text className="route-name" x={x - 13} y={at - 11}>
              {e.outcome === "passed" ? duration(e.duration_ms) : `${result(e)} after ${duration(e.duration_ms)}`}
            </text>
          </g>
        )}
      </g>
    );
  });
}

/** Each outcome has its own shape, so colour is not the only sign. */
function Shape({ outcome, x, y, big }: { outcome: Exchange["outcome"]; x: number; y: number; big: boolean }) {
  if (outcome === "failed") return <path className="cross" d={`M${x - 6} ${y - 6}l12 12m0 -12l-12 12`} />;
  if (outcome === "no_response") return <rect className="solid" x={x - 7} y={y - 7} width="14" height="14" rx="3" />;
  if (outcome === "blocked") return <rect className="solid" x={x - 9} y={y - 3} width="18" height="6" rx="3" />;
  return <circle className="solid" cx={x} cy={y} r={big ? 7 : 4.5} />;
}

interface CalloutProps {
  exchange: Exchange;
  /** Where its mark is among the others, which are moved together. */
  x: number;
  y: number;
  /** Where the mark is in the field. */
  at: number;
  left: number;
  right: number;
  bottom: number;
}

/** Names the chosen request, beside its mark. */
function Callout({ exchange: e, x, y, at, left, right, bottom }: CalloutProps) {
  const words = useRef<SVGGElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => setWidth(words.current!.getBBox().width + 28), [e]);
  // On the side where time has passed, so that it does not cover what is being sent; or on the other; or above or below.
  const before = at - width - 22 >= left + 48; // clear of where the field fades
  const beside = before || at + 22 + width <= right;
  // Above or below, it goes from one end of the field to the other as its mark does.
  const boxX = before ? x - width - 22 : beside ? x + 22 : Math.round(x - ((at - left) / (right - left)) * width);
  const boxY = beside ? Math.min(y - 23, bottom - 36) : y > 70 ? y - 66 : y + 20;
  return (
    <g className={`callout ${tones[e.outcome]}`}>
      <circle className="ring" cx={x} cy={y} r="14" />
      <rect x={boxX} y={boxY} width={width} height="46" rx="14" />
      <g ref={words}>
        <text className="why" x={boxX + 14} y={boxY + 19}>
          {short(e.why, 40)}
        </text>
        <text className="route-name" x={boxX + 14} y={boxY + 37}>
          {nameOf(e)}
          <tspan dx="8">{result(e)}</tspan>
        </text>
      </g>
    </g>
  );
}

function Looks({ looks: all, opened, onOpen, running }: { looks: Look[]; opened?: number; onOpen: (id: number) => void; running: boolean }) {
  const now = useClock(100, running && all.some((l) => isSending(l.latest))); // a request is listed once it is slow
  const looks = all.filter(({ latest: e }) => !isSending(e) || now - e.created_at >= slow);
  // Rows slide to their new place.
  const list = useRef<HTMLUListElement>(null);
  const before = useRef(new Map<string, number>());
  const order = looks.map((l) => l.key).join("\n");
  useLayoutEffect(() => {
    const places = new Map<string, number>();
    for (const [i, row] of [...(list.current?.children ?? [])].entries()) {
      const { key } = looks[i]!;
      const top = (row as HTMLElement).offsetTop;
      places.set(key, top);
      if (calm.matches || before.current.size === 0) continue;
      const was = before.current.get(key);
      if (was === undefined) row.animate({ opacity: [0, 1] }, 200);
      else if (was !== top) row.animate({ transform: [`translateY(${was - top}px)`, "none"] }, { duration: 200, easing: "ease-out" });
    }
    before.current = places;
  }, [order]);
  const step = (event: KeyboardEvent) => {
    const by = { ArrowUp: "previousElementSibling", ArrowDown: "nextElementSibling" }[event.key] as "previousElementSibling" | "nextElementSibling" | undefined;
    if (!by) return;
    event.preventDefault();
    const button = (event.target as Element).closest("li")?.[by]?.querySelector("button");
    button?.focus();
    button?.click();
  };
  if (looks.length === 0) return null;
  return (
    <section className="looks">
      <h2 title="Slow in the last minute, or went wrong in the last hour">Worth a look</h2>
      <ul onKeyDown={step} ref={list}>
        {looks.map(({ key, latest: e, ids }) => (
          <li key={key}>
            <button type="button" className="row with-mark" aria-current={ids.some((id) => id === opened) ? "true" : undefined} onClick={() => onOpen(e.id)} title={`${e.why}, ${e.project}, ${dateTime(e.created_at)}`}>
              <Face project={e.project} resource={e.resource} outcome={e.outcome} size={28} />
              <span className="row-title">{e.why}</span>
              <strong className={`row-side ${tones[e.outcome]}`}>
                {isSending(e) ? duration(Math.max(0, now - e.created_at)) : e.outcome === "passed" ? duration(e.duration_ms) : `${result(e)}${ids.length > 1 ? ` ×${ids.length}` : ""}`}
              </strong>
              <code className="row-sub">
                {e.method} <Safe text={target(e.url)} />
              </code>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Opened({ id, running }: { id: number; running: boolean }) {
  const { data: e } = useApi<Detail>(`/api/exchanges/${id}`);
  const now = useClock(100, running && !!e && isSending(e));
  if (!e) return <StepBody id={id} />; // it says why
  return (
    <>
      <header className="page-head">
        <div>
          <h2>{e.why}</h2>
          <p className="target">
            <ResultPill exchange={e} />
            <code>
              {e.method} <Safe text={e.url} />
            </code>
          </p>
          <p>
            {[e.project, dateTime(e.created_at), isSending(e) && `for ${duration(Math.max(0, now - e.created_at))}`, e.env, e.agent, e.machine].filter(Boolean).join("  ·  ")}
          </p>
        </div>
        <div className="actions">
          <CopyButton text={forAgent(e)} title="Copy for agent">
            <Icon name="copy" />
          </CopyButton>
        </div>
      </header>
      <StepBody id={id} />
    </>
  );
}
