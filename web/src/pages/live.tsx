import { type CSSProperties, type KeyboardEvent, type PointerEvent, useEffect, useMemo, useState } from "react";
import { Face } from "../components/face";
import { RailFoot } from "../components/foot";
import { AllWell, HandOver } from "../components/hand-over";
import { Link } from "../components/link";
import { Notice } from "../components/notice";
import { RequestLine, Why } from "../components/text";
import { Thread, Threads } from "../components/threads";
import { Track } from "../components/track";
import { Change, HowOpen, OpenLine } from "../components/verdict";
import { openForAgent, whatToDo } from "../lib/agent";
import type { LiveFixed, LiveOpen, LiveProject, LiveWait, Mark, Session } from "../lib/api";
import { count, dateTime, duration, plural, projectPath, result, slow, span, tones } from "../lib/format";
import { atWork, atWorkFor } from "../lib/history";
import { type Connection, navigate, useApi, useMeasure } from "../lib/hooks";
import { calm, useClock, useRun, useSlide } from "../lib/motion";
import { laneOf, toRail } from "../lib/rails";
import { relaxed } from "../lib/verdict";
import "./live.css";

/** From this many milliseconds on, a request that waits has a place of its own, and its answer a hill on the line. */
const long = 2000;
/** How long the answer to one that waited stays there. */
const answered = 3000;
/** Above the line of a project: how many that wait have a place, and how high it is. */
const mostWaits = 3;
const waitHeight = 112;
/** Below the line: how many that are open or were fixed have a row. */
const mostOpen = 3;
const mostFixed = 2;
const openHeight = 68;
const fixedHeight = 114;
/** How high a request rises in a minute. */
const rise = 88;
const longest = 600_000;
/** The server gives no more marks than this. */
const mostMarks = 600;
/** Above the lines, for the hours. */
const head = 40;
/** The past is redrawn this often. Between that the browser only moves it. */
const chapter = 600_000;

/** Where things are across the page: the past, now, what is said about it, and the lines to the button. */
interface Field {
  now: number;
  /** Where the words begin, and how wide they are. */
  words: number;
  room: number;
  rail: number;
  seconds: number;
  /** Pixels in a second. */
  pace: number;
  /** The names of the projects are above their lines, and not beside them. */
  inside: boolean;
}

function fieldOf(width: number, inside: boolean): Field {
  const wide = width >= 900;
  const tight = width < 560;
  const rail = width - (wide ? 104 : tight ? 26 : 62);
  const gap = wide ? 46 : tight ? 34 : 42;
  const now = tight ? 66 : rail - (wide ? 62 : 34) - Math.min(440, Math.max(280, width * 0.293)) - gap;
  const seconds = now >= 400 ? 60 : now >= 180 ? 30 : 10;
  return { now, words: now + gap, room: rail - (wide ? 62 : 34) - now - gap, rail, seconds, pace: (now - 12) / seconds, inside };
}

/** How high a request is after it waited so long: first up to its place, and then slower and slower. */
function climb(ms: number, place = 0) {
  const part = Math.min(1, ms / 1600);
  return place * waitHeight * part * part * (3 - 2 * part) + (ms <= 500 ? 0 : (rise * Math.log(ms / 500)) / Math.log(120));
}

/** The way of a request from ms on until it waited to ms, and back to the line when it was answered. */
function hill(x: number, from: number, to: number, pace: number, place: number | undefined, back: boolean) {
  const points = Array.from({ length: 61 }, (_, i) => {
    const ms = from + (to - from) * (i / 60) ** 3;
    return `${(x + (ms / 1000) * pace).toFixed(1)} ${(-climb(ms, place)).toFixed(1)}`;
  });
  const end = x + (to / 1000) * pace;
  return `M${points.join("L")}${back ? `C${(end + 9).toFixed(1)} ${(-climb(to, place)).toFixed(1)} ${(end + 5).toFixed(1)} 0 ${(end + 15).toFixed(1)} 0` : ""}`;
}

/** A request that waits, or did until a moment ago, and its place above the line. */
interface Slot {
  project: string;
  wait: LiveWait;
  place: number;
  answer?: Mark;
}

/** Keeps each in the place it got, so that nothing moves when another one is answered. */
function useSlots(projects: LiveProject[], now: number) {
  const [slots, setSlots] = useState<Slot[]>([]);
  const next = projects.flatMap((p) => {
    const kept = slots.flatMap((s): Slot[] => {
      if (s.project !== p.name) return [];
      const wait = p.waiting.find((w) => w.exchange.id === s.wait.exchange.id);
      if (wait) return [{ ...s, wait }];
      const answer = p.marks.find((m) => m.id === s.wait.exchange.id);
      // One that went wrong has its row below the line.
      return answer?.outcome === "passed" && now - answer.at < answered ? [{ ...s, answer }] : [];
    });
    for (const wait of p.waiting) {
      if (now - wait.exchange.created_at < long || kept.some((s) => s.wait.exchange.id === wait.exchange.id)) continue;
      const place = Array.from({ length: mostWaits }, (_, i) => i).find((i) => !kept.some((s) => s.place === i));
      if (place !== undefined) kept.push({ project: p.name, wait, place });
    }
    return kept;
  });
  const saying = (list: Slot[]) => list.map((s) => `${s.wait.exchange.id} ${s.place} ${s.answer?.id}`).join();
  if (saying(next) !== saying(slots)) setSlots(next);
  return next;
}

interface Row {
  key: number;
  /** Below the line. */
  y: number;
  height: number;
  open?: LiveOpen;
  fixed?: LiveFixed;
  /** Those that have no row of their own. */
  rest?: LiveOpen[];
}

interface Band {
  project: LiveProject;
  slots: Slot[];
  rows: Row[];
  top: number;
  height: number;
  /** Where its line is, from its top. */
  line: number;
  quiet: boolean;
}

function bandsOf(projects: LiveProject[], slots: Slot[], now: number, inside: boolean): Band[] {
  let top = head;
  const bands = projects.map((project) => {
    const own = slots.filter((s) => s.project === project.name);
    const fixed = project.fixed.filter((f) => now - f.at < 60_000).slice(-mostFixed);
    const shown = project.opened > mostOpen ? project.open.slice(-(mostOpen - 1)) : project.open;
    const rest = project.open.slice(0, project.open.length - shown.length);
    const rows: Row[] = [
      ...shown.map((open) => ({ key: open.broke.id, y: 0, height: openHeight, open })),
      ...fixed.map((f) => ({ key: f.broke.id, y: 0, height: fixedHeight, fixed: f })),
    ].sort((a, b) => a.key - b.key);
    if (rest.length) rows.unshift({ key: 0, y: 0, height: openHeight, rest });
    let below = 32;
    for (const row of rows) {
      row.y = below + 38;
      below += row.height;
    }
    const quiet = now - project.last_at >= atWorkFor && project.waiting.length === 0 && rows.length === 0;
    const names = inside && !quiet ? 74 : 0;
    const line = quiet ? 26 : names + Math.max(inside ? 26 : 62, own.length && 26 + waitHeight * (1 + Math.max(...own.map((s) => s.place))));
    return { project, slots: own, rows, top: 0, line, height: quiet ? 52 : line + Math.max(inside ? 40 : 66, below + 6), quiet };
  });
  // Those at work first. Each stays in its place while it is.
  for (const band of [...bands.filter((b) => !b.quiet), ...bands.filter((b) => b.quiet)]) {
    band.top = top;
    top += band.height;
  }
  return bands;
}

interface Props {
  query: string;
  sessions: Session[];
  connection: Connection;
  pausedAt?: number;
  onPause: (at?: number) => void;
}

/**
 * Each project as a line that runs to now. A request that waits climbs away from it; what is not answered as expected
 * hangs below it until it is, and leads to the button that hands it to the agent.
 */
export function LivePage({ query, sessions, connection, pausedAt, onPause }: Props) {
  const { data, error } = useApi<LiveProject[]>(`/api/live?${new URLSearchParams({ q: query })}`);
  const [kept, setKept] = useState(data);
  if (!pausedAt && kept !== data) setKept(data);
  const running = !pausedAt && connection !== "offline";
  const now = useClock(running, pausedAt);
  useEffect(() => () => onPause(undefined), []);
  const projects = kept ?? none;
  const slots = useSlots(projects, now);
  const [box, place] = useMeasure((e: HTMLDivElement) => ({ width: e.clientWidth, height: e.clientHeight, inside: e.getBoundingClientRect().left < 200 }), { width: 0, height: 0, inside: false }, [projects.length > 0]);
  const field = useMemo(() => fieldOf(place.width, place.inside), [place.width, place.inside]);

  if (!kept) return <Notice title={error!.message} />;
  if (projects.length === 0)
    return (
      <Notice title={query ? `Nothing in the last hour matches “${query}”` : "Nothing was sent in the last hour"}>
        <p>{!query && sessions[0] && `The latest request was sent at ${dateTime(sessions[0].last_at)}. `}New ones appear here by themselves.</p>
      </Notice>
    );

  const bands = bandsOf(projects, slots, now, field.inside);
  const height = Math.max(...bands.map((b) => b.top + b.height));
  // Every line that is open has a way of its own down to the button. The first goes furthest right, so none cross.
  const open = [...bands].sort((a, b) => a.top - b.top).flatMap((b) => b.rows.filter((r) => !r.fixed).map((row) => ({ band: b.project.name, row })));
  const rails = new Map(open.map(({ band, row }, i) => [`${band} ${row.key}`, field.rail + laneOf(i, open.length, field.inside ? 24 : 40)]));
  const stood = running && !calm.matches ? undefined : now;
  const passed = projects.reduce((sum, p) => sum + p.marks.filter((m) => m.outcome === "passed" && now - m.at < 60_000).length, 0);

  return (
    <div className="watching">
      <div className="lines" ref={box} style={{ minHeight: height + 10 }}>
        {place.width > 0 && (
          <>
            <Hours field={field} height={height} />
            {bands.map((band) => (
              <Line
                key={band.project.name}
                band={band}
                sessions={sessions.filter((s) => s.project === band.project.name)}
                field={field}
                now={now}
                stood={stood}
                end={place.height}
                rail={(row) => rails.get(`${band.project.name} ${row.key}`)!}
              />
            ))}
          </>
        )}
      </div>
      <RailFoot fromEdge={place.width - field.rail}>
        {open.length > 0 ? <HandOver text={textOf(projects)} note={`${count(projects.reduce((sum, p) => sum + p.opened, 0))} still open, with proof`} /> : <AllWell note={passed ? `${count(passed)} answered as expected` : "Nothing went wrong in the last hour"} />}
      </RailFoot>
    </div>
  );
}

const none: LiveProject[] = [];
const toneOf = (row: Row) => tones[(row.open ?? row.rest!.at(-1)!).last.outcome];

const textOf = (projects: LiveProject[]) => `These requests are not answered as expected yet:
${projects
  .filter((p) => p.open.length > 0)
  .map((p) => `argon project "${p.name}":\n${p.open.map((o) => openForAgent(o.last)).join("\n")}${p.opened > p.open.length ? `\nand ${p.opened - p.open.length} more: argon list --failed` : ""}`)
  .join("\n")}
${whatToDo}`;

function Hours({ field, height }: { field: Field; height: number }) {
  const { now, seconds, pace } = field;
  const said = (s: number) => (s === 60 ? "1 min ago" : `${s} s${s === seconds ? " ago" : ""}`);
  return (
    <svg className="axis" aria-hidden="true">
      {now > 150 && (
        <>
          <text x="32" y="26">
            {said(seconds)}
          </text>
          <text x={now - (seconds / 2) * pace} y="26" textAnchor="middle">
            {said(seconds / 2)}
          </text>
        </>
      )}
      <text className="now" x={now} y="26" textAnchor="middle">
        now
      </text>
      <path d={`M${now} 42V${height}`} />
    </svg>
  );
}

interface LineProps {
  band: Band;
  sessions: Session[];
  field: Field;
  now: number;
  stood?: number;
  /** Where the lines leave for the button, from the top of the page. */
  end: number;
  rail: (row: Row) => number;
}

function Line({ band, sessions, field, now, stood, end, rail }: LineProps) {
  const { project, slots, rows, line, quiet } = band;
  const ref = useSlide<HTMLElement>(band.top);
  const working = sessions.filter((s) => atWork(s, now));
  const latest = [...(working.length ? working : sessions)].sort((a, b) => b.last_at - a.last_at)[0];
  const passed = project.marks.filter((m) => m.outcome === "passed" && now - m.at < 60_000).length;
  const without = project.waiting.filter((w) => now - w.exchange.created_at >= long).length - slots.filter((s) => !s.answer).length;
  const silence = now - project.last_at;
  const said =
    passed > 0
      ? `${project.marks.length === mostMarks ? "more than " : ""}${count(passed)} answered as expected`
      : project.waiting.length > 0
        ? "nothing else was answered in the last minute"
        : `nothing sent for ${span(silence)}`;
  return (
    <section ref={ref} className={quiet ? "line silent quieter" : silence >= atWorkFor && project.waiting.length === 0 ? "line silent" : "line"} style={{ top: band.top, height: band.height, "--now": `${field.now}px`, "--words": `${field.words}px`, "--room": `${field.room}px`, "--line-at": `${line}px` } as CSSProperties} aria-label={project.name}>
      <header>
        <h2>
          <Link to={projectPath(project.name)}>{project.name}</Link>
        </h2>
        {quiet ? (
          <span>quiet for {span(silence)}</span>
        ) : (
          latest && (
            <>
              <Link to={`/session/${latest.id}`}>{latest.title}</Link>
              <span>{[latest.agent, working.length > 1 && `and ${plural(working.length - 1, "more session")}`].filter(Boolean).join(" ")}</span>
            </>
          )
        )}
      </header>
      <i className="trunk-line" />
      {!quiet && (
        <>
          <Past band={band} field={field} now={now} stood={stood} />
          <i className="at-now" />
          <p className="count">
            {said}
            {without > 0 && `, ${count(without)} more waiting`}
          </p>
          {slots.map((slot) => (
            <Waiting key={slot.wait.exchange.id} slot={slot} field={field} stood={stood} />
          ))}
          {rows.map((row) => !row.fixed && <Hanging key={row.key} project={project} row={row} now={now} rail={rail(row)} field={field} depth={end + 50 - band.top - line - row.y} />)}
        </>
      )}
    </section>
  );
}

/** What was sent up to now. It is drawn where it was in time, and the whole of it moves. */
function Past({ band, field, now, stood }: { band: Band; field: Field; now: number; stood?: number }) {
  const { project, slots, rows } = band;
  const { pace } = field;
  const base = Math.floor(now / chapter) * chapter;
  const x = (at: number) => ((at - base) / 1000) * pace;
  const drift = () => [{ transform: `translateX(${field.now}px)` }, { transform: `translateX(${field.now - 2 * (chapter / 1000) * pace}px)` }];
  const ref = useRun<HTMLDivElement>(drift, 2 * chapter, base, stood, [field.now, pace]);
  const over = useRun<HTMLDivElement>(drift, 2 * chapter, base, stood, [field.now, pace]);
  const [near, setNear] = useState<Mark>();

  // Those that have a face or a bead below are not on the line as well.
  const elsewhere = useMemo(() => new Set(rows.flatMap((r) => [...[r.open ?? r.fixed].flatMap((q) => (q ? [q.broke.id, ...q.again.map((m) => m.id)] : [])), ...(r.fixed ? [r.fixed.exchange.id] : [])])), [rows]);
  const marks = useMemo(() => {
    // All in one, so that where they are many the line gets thicker and has no gaps.
    const passed = project.marks.map((m) => (m.outcome === "passed" && !elsewhere.has(m.id) ? `M${x(m.at).toFixed(1)} 0h0` : "")).join("");
    return (
      <>
        {project.marks.map((m) => m.took_ms >= slow && m.outcome !== "blocked" && !rows.some((r) => (r.open ?? r.fixed)?.again.some((a) => a.id === m.id)) && <Thread key={m.id} tone={m.outcome === "passed" ? "running" : tones[m.outcome]} d={hill(x(m.at - m.took_ms), 0, m.took_ms, pace, slots.find((s) => s.answer?.id === m.id)?.place, true)} />)}
        <path className="dots" d={passed} />
        <path className="dots running" d={passed} />
        {project.marks.map((m) => m.outcome !== "passed" && !elsewhere.has(m.id) && <circle key={m.id} className={`dot ${tones[m.outcome]}`} cx={x(m.at)} r="6.5" />)}
      </>
    );
  }, [project, slots, elsewhere, pace, base]);
  const far = x(base + 2 * chapter);

  const nearest = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = ((event.clientX - box.left - field.now) / pace) * 1000 + (stood ?? Date.now());
    const y = event.clientY - box.top - above - band.line;
    let found: Mark | undefined;
    for (const m of project.marks) if (y > -climb(m.took_ms) - 16 && y < 16 && Math.abs(m.at - at) * pace < 13_000 && (!found || Math.abs(m.at - at) < Math.abs(found.at - at))) found = m;
    setNear(found);
  };
  const step = (event: KeyboardEvent) => {
    if (event.key === "Enter" && near) return navigate(pageOf(near));
    const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    const order = project.marks.filter((m) => now - m.at < field.seconds * 1000).sort((a, b) => a.at - b.at);
    const at = order.findIndex((m) => m.id === near?.id);
    setNear(order[at < 0 ? order.length - 1 : Math.min(order.length - 1, Math.max(0, at + by))]);
  };

  return (
    <>
      {/* biome-ignore lint: it is a list to step through */}
      <div className="past" tabIndex={0} role="group" aria-label={`What was sent to ${project.name}. The arrow keys choose a request, Enter opens it.`} data-near={near && ""} onPointerMove={nearest} onPointerLeave={() => setNear(undefined)} onBlur={() => setNear(undefined)} onKeyDown={step} onClick={() => near && navigate(pageOf(near))}>
        <div ref={ref}>
          <svg aria-hidden="true">
            {project.waiting.map(({ exchange: e, usual_ms: usual }) => {
              const slot = slots.find((s) => s.wait.exchange.id === e.id);
              const late = usual ? Math.max(usual, slow) : longest;
              return (
                <g key={e.id}>
                  <Thread tone="running" d={hill(x(e.created_at), 0, late, pace, slot?.place, false)} />
                  {late < longest && <Thread tone="quiet" d={hill(x(e.created_at), late, longest, pace, slot?.place, false)} />}
                </g>
              );
            })}
            {marks}
            {rows.map((r) => {
              const q = r.open ?? r.fixed ?? r.rest![0]!;
              const tone = r.open || r.fixed ? tones[q.broke.outcome] : toneOf(r);
              return (
                <g key={r.key} className={tone}>
                  <Dip from={x(q.broke.at)} y={r.y} to={r.fixed && x(r.fixed.at)} far={far} />
                  {(r.rest ? [] : q.again).map((m) => (
                    <circle key={m.id} className="dot" cx={x(m.at)} cy={r.y} r="6.5" />
                  ))}
                </g>
              );
            })}
          </svg>
          {rows.map((r) => !r.rest && <Turn key={r.key} project={project.name} row={r} x={x} />)}
        </div>
      </div>
      <div className="over" aria-hidden="true">
        <div ref={over}>
          {near && (
            <p className={tones[near.outcome]} style={{ left: x(near.at), top: `calc(var(--line-at) - ${Math.round(near.took_ms >= slow ? climb(near.took_ms) : 0) + 14}px)` }}>
              <Why as="strong">{near.why}</Why>
              <span>
                <code>{near.request}</code> <b>{result(near)}</b> {near.outcome !== "blocked" && duration(near.took_ms)}
              </span>
            </p>
          )}
        </div>
      </div>
    </>
  );
}

/** The past begins this far above its band, so that what climbs high is not cut. */
const above = 60;

const pageOf = (m: Mark) => (m.outcome === "passed" ? `/request/${m.id}` : `/turn/${m.id}`);

/** From the line down to y and on to now, or back up where it was fixed. */
function Dip({ from, y, to, far }: { from: number; y: number; to?: number; far: number }) {
  const r = Math.min(24, to === undefined ? 24 : Math.max(2, (to - from) / 2));
  const d = `M${from} 0V${y - r}Q${from} ${y} ${from + r} ${y}${to === undefined ? `H${far}` : `H${to - r}Q${to} ${y} ${to} ${y - r}V0`}`;
  return <Thread d={d} halo />;
}

/** The faces where a question broke and where it was fixed. */
function Turn({ project, row: { y, open, fixed }, x }: { project: string; row: Row; x: (at: number) => number }) {
  const { broke } = (open ?? fixed)!;
  const { resource } = open?.last ?? fixed!.exchange;
  const eased = fixed && relaxed(fixed.before, fixed.exchange);
  return (
    <>
      <span className="on-line" style={{ left: x(broke.at) }}>
        <Face project={project} resource={resource} outcome={broke.outcome} size={42} ringed />
      </span>
      {fixed && (
        <>
          <span className="on-line" style={{ left: x(fixed.at) }}>
            <Face project={project} resource={resource} size={42} ringed />
          </span>
          <p className="mended" style={{ left: x(fixed.at) + 24, top: `calc(var(--line-at) + ${y + 12}px)` }}>
            <Why to={`/turn/${fixed.exchange.id}`}>{fixed.exchange.why}</Why>
            <span>
              <b className={eased ? "blocked" : "pass"}>
                {eased ? "check changed" : "fixed"} after {span(fixed.exchange.created_at - fixed.since)}
              </b>
              {!eased && <Change before={fixed.before} after={fixed.exchange} />}
            </span>
          </p>
        </>
      )}
    </>
  );
}

/** A request that waits: how long it has, when it usually is answered, and when argon gives up. */
function Waiting({ slot: { wait, place, answer }, field, stood }: { slot: Slot; field: Field; stood?: number }) {
  const { exchange: e, usual_ms: usual, limit_ms: limit } = wait;
  const until = answer ? e.created_at + answer.took_ms : stood;
  const [, tick] = useState(0);
  useEffect(() => {
    if (until !== undefined) return;
    const timer = setInterval(() => tick((n) => n + 1), 100);
    return () => clearInterval(timer);
  }, [until]);
  const waited = Math.max(0, (until ?? Date.now()) - e.created_at);
  const late = !answer && !!usual && waited > Math.max(usual, slow);
  const face = useRun<HTMLSpanElement>(
    () => Array.from({ length: 61 }, (_, i) => ({ offset: (i / 60) ** 3, transform: `translateY(${-climb(longest * (i / 60) ** 3, place)}px)` })),
    longest,
    e.created_at,
    until,
    [place],
  );
  return (
    <div className={`waiting ${answer ? "pass" : late ? "quiet" : "running"}`}>
      <span className="at-now-face" ref={face}>
        <Face project={e.project} resource={e.resource} outcome={answer ? "passed" : "sending"} size={56} ringed />
      </span>
      <div className="words" style={{ top: `calc(var(--line-at) - ${waitHeight * (place + 1) + 6}px)` }}>
        <p>
          <strong className="timer">{duration(waited)}</strong>
          {answer ? <b>{answer.status} as expected</b> : <RequestLine of={e} />}
        </p>
        <Why to={`/request/${e.id}`}>{e.why}</Why>
        {!!limit && <Track since={e.created_at} usual={usual} limit={limit} until={until} width={field.room} />}
      </div>
    </div>
  );
}

/** A question that is open, in words, and its line on to the button. */
function Hanging({ project, row, now, rail, field, depth }: { project: LiveProject; row: Row; now: number; rail: number; field: Field; depth: number }) {
  const { open, rest } = row;
  const ref = useSlide<HTMLDivElement>(row.y);
  const e = (open ?? rest!.at(-1)!).last;
  const turn = Math.min(26, rail - field.words);
  return (
    <div className={`hanging ${toneOf(row)}`} ref={ref} style={{ top: `calc(var(--line-at) + ${row.y}px)` }}>
      <span className="at-now-face">
        <Face project={project.name} resource={e.resource} outcome={e.outcome} size={42} ringed />
      </span>
      <div className="words" style={{ width: rail - turn - field.words }}>
        {open ? (
          <OpenLine to={`/turn/${open.broke.id}`} title={e.why} about={<HowOpen question={open} now={now} />} />
        ) : (
          <OpenLine to={projectPath(project.name)} title={`${count(project.opened - (mostOpen - 1))} more still open`} about={`the first broke ${span(now - rest![0]!.since)} ago`} />
        )}
      </div>
      <Threads>
        <Thread d={toRail(rail - turn - 1, 0, rail, depth, turn)} />
      </Threads>
    </div>
  );
}
