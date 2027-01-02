import { ArrowLink, Button, Caption, Face, Foot, IconButton, Notice, Press, Said } from "@wk-j/helium";
import { startTransition, useEffect, useMemo, useRef, useState } from "react";
import { Proof } from "../components/body";
import { QuestionHead } from "../components/question-head";
import { RequestLine, Safe, Why } from "../components/text";
import { Verdict } from "../components/verdict";
import type { Cell, Outcome, Session, Stretch, TimelineData, Trouble } from "../lib/api";
import { endpointOf } from "../lib/endpoints";
import { count, date, duration, minute, plural, resourceName, sameDay, span, time, tones } from "../lib/format";
import { scopeOf } from "../lib/history";
import { ask, useApi, useExchange, useMeasure, useSearch } from "../lib/hooks";
import { calm } from "../lib/motion";
import { verdict } from "../lib/verdict";
import "./timeline.css";

/** Up to this many resources have a row at first. */
const mostRows = 8;

const rowHeight = 40;

/** Above the rows: what broke together, the hours, and the hand of the clock. */
const head = 62;

/** Between the rows and the request that the hand points at. */
const foot = 56;

/** While the hand is dragged, the request below it changes at most this often, so that each has time to load. */
const pause = 80;

/** How long the hand takes to its request when it is let go. */
const settle = 160;

/** What is told of requests at the same time: the worst. */
const weight: Record<Outcome, number> = { failed: 3, no_response: 2, blocked: 1, sending: 0, passed: 0 };

const steps = [1, 5, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400].map((s) => s * 1000);

/** The marks of a stretch that is width pixels long, at round times. */
function hours({ from, to }: Stretch, width: number) {
  const step = steps.find((s) => ((to - from) / s) * 84 <= width) ?? steps.at(-1)!;
  const zone = new Date(from).getTimezoneOffset() * 60_000;
  const marks: { at: number; label: string }[] = [];
  for (let at = Math.ceil((from - zone) / step) * step + zone; at <= to; at += step) marks.push({ at, label: step < 60_000 ? time(at) : minute(at) });
  return marks.length > 0 ? marks : [{ at: from, label: minute(from) }];
}

/** Which request the hand points at. */
interface Point {
  id: number;
  column: number;
  row: number;
}

/** The time at a place among the columns. Time that was left out counts as the end of what is before it. */
function timeAt({ stretches }: TimelineData, column: number) {
  const s = stretches.findLast((one) => one.column <= column) ?? stretches[0]!;
  return s.from + Math.min(1, Math.max(0, (column - s.column) / s.columns)) * (s.to - s.from);
}

/** Every resource on one clock, or only one endpoint. What broke together stands in one column. */
export function TimelinePage({ project, session }: { project: string; session?: Session }) {
  const search = useSearch();
  const endpoint = search.get("endpoint");
  const { data, error } = useApi<TimelineData>(`/api/timeline?${new URLSearchParams({ ...scopeOf(project, session), ...(endpoint && endpointOf(endpoint)) })}`);
  const at = Number(search.get("at")); // a request that went wrong, when a link leads to it
  const [point, setPoint] = useState<Point | undefined>(() => startOf(data, at));
  const [unfolded, setUnfolded] = useState(false);
  const [box, width] = useMeasure((e: HTMLDivElement) => e.clientWidth, 0, [!data]);
  const move = (to: Point) => startTransition(() => setPoint({ id: to.id, column: to.column, row: to.row }));
  // Where the hand is while it is dragged. After that it waits there until its request has loaded.
  const [held, setHeld] = useState<{ x: number; until?: number }>();
  if (held?.until !== undefined && held.until === point?.id) setHeld(undefined);
  const drag = useRef<{ from?: number; offset: number; moved: boolean; x: number; to?: Point; timer: number; frame: number }>({ offset: 0, moved: false, x: 0, timer: 0, frame: 0 });
  /** Goes to a request that was chosen without dragging, also when the hand is still on its way to another. */
  const go = (to: Point) => {
    clearTimeout(drag.current.timer);
    cancelAnimationFrame(drag.current.frame);
    startTransition(() => setHeld(undefined));
    move(to);
  };

  const troubles = data?.troubles ?? none;
  // The first one is after a request that passed; the one in hand may have become older.
  const place = troubles.findIndex((t) => t.id === point?.id);
  const next = place < 0 ? troubles.find((t) => point && (t.column > point.column || (t.column === point.column && t.id > point.id))) : troubles[place + 1];
  const previous = place < 0 ? troubles.findLast((t) => point && (t.column < point.column || (t.column === point.column && t.id < point.id))) : troubles[place - 1];
  useEffect(() => {
    for (const t of [next, previous]) if (t) ask(`/api/exchanges/${t.id}`);
    const onKey = (event: KeyboardEvent) => {
      const to = { ArrowRight: next, ArrowLeft: previous }[event.key];
      if (!to || event.metaKey || event.ctrlKey || event.altKey || event.target instanceof HTMLInputElement || (event.target as Element).closest?.("[popover], dialog")) return;
      event.preventDefault();
      go(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, previous]);

  if (!data) return <Notice title={error.message} />;
  const everything = endpoint && <ArrowLink to="?view=timeline" back>All resources</ArrowLink>;
  if (data.rows.length === 0 || !point) return <Notice title={endpoint ? "No requests to this endpoint here" : "No requests here"}>{everything}</Notice>;
  const rows = data.rows.length > mostRows + 1 && !unfolded ? data.rows.slice(0, Math.max(mostRows, point.row + 1)) : data.rows;
  const left = width < 640 ? 118 : 232;
  const pitch = (width - left) / data.columns;
  const x = (column: number) => left + (column + 0.5) * pitch;
  const bottom = head + rows.length * rowHeight;
  const hand = held?.x ?? x(point.column);

  const grab = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const r = event.currentTarget.getBoundingClientRect();
    const off = hand - (event.clientX - r.left);
    cancelAnimationFrame(drag.current.frame);
    // Taken by its time, the hand stays where it is under the mouse.
    drag.current = { from: event.clientX, offset: Math.abs(off) < 40 && event.clientY - r.top < head ? off : 0, moved: false, x: hand, to: held && drag.current.to, timer: 0, frame: 0 };
  };
  const pull = (event: React.PointerEvent) => {
    const d = drag.current;
    if (d.from === undefined) return;
    if (!(event.buttons & 1)) return letGo(); // it was released elsewhere
    if (!d.moved) {
      if (Math.abs(event.clientX - d.from) < 4) return; // still a click
      d.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    const r = event.currentTarget.getBoundingClientRect();
    d.x = Math.min(width, Math.max(left, event.clientX - r.left + d.offset));
    setHeld({ x: d.x });
    const column = (d.x - left) / pitch - 0.5;
    const over = (event.clientY - r.top - head) / rowHeight - 0.5;
    let nearest: { cell: Cell; row: number } | undefined;
    for (const [row, { cells }] of rows.entries())
      for (const cell of cells) {
        const closer = nearest && (Math.abs(nearest.cell.column - column) - Math.abs(cell.column - column) || weight[cell.outcome] - weight[nearest.cell.outcome] || Math.abs(nearest.row - over) - Math.abs(row - over));
        if (closer === undefined || closer > 0) nearest = { cell, row };
      }
    if (!nearest) return;
    d.to = { id: nearest.cell.id, column: nearest.cell.column, row: nearest.row };
    d.timer ||= window.setTimeout(() => {
      d.timer = 0;
      move(d.to!);
    }, pause);
  };
  const letGo = () => {
    const d = drag.current;
    if (d.from === undefined) return;
    d.from = undefined;
    if (!d.moved && !held) return;
    clearTimeout(d.timer);
    const to = d.to ?? point;
    move(to);
    const began = performance.now();
    const glide = () => {
      const part = calm.matches ? 1 : Math.min(1, (performance.now() - began) / settle);
      setHeld({ x: d.x + (x(to.column) - d.x) * (1 - (1 - part) ** 3), until: part === 1 ? to.id : undefined });
      if (part < 1) d.frame = requestAnimationFrame(glide);
    };
    glide();
  };
  const choose = (event: React.MouseEvent) => {
    if (drag.current.moved) return; // the end of a drag is no click
    const r = event.currentTarget.getBoundingClientRect();
    const row = Math.floor((event.clientY - r.top - head) / rowHeight);
    const column = (event.clientX - r.left - left) / pitch - 0.5;
    let nearest: Cell | undefined;
    for (const c of rows[row]?.cells ?? []) if (Math.abs(c.column - column) < Math.min(4, nearest ? Math.abs(nearest.column - column) : 4)) nearest = c;
    if (nearest) go({ id: nearest.id, column: nearest.column, row });
  };

  return (
    <div className="timeline bleed">
      {endpoint && (
        <header className="only-endpoint">
          {everything}
          <h2>
            <code>
              <Safe text={endpoint} />
            </code>
          </h2>
          <ArrowLink to={`?${new URLSearchParams({ endpoint })}`}>Its requests</ArrowLink>
        </header>
      )}
      {/* biome-ignore lint: the arrow keys do what a click does */}
      <div className="clock" ref={box} style={{ height: bottom + foot }} data-held={held && ""} onClick={choose} onPointerDown={grab} onPointerMove={pull} onPointerUp={letGo} onPointerCancel={letGo}>
        <ul style={{ top: head, width: left }}>
          {rows.map((r) => {
            const outcome: Outcome = r.failed ? "failed" : r.no_response ? "no_response" : r.blocked ? "blocked" : "passed";
            return (
              <li key={r.resource} className={outcome === "passed" ? undefined : "troubled"} title={`${r.resource}: ${plural(r.total, "request")}, ${count(r.failed)} failed, ${count(r.no_response)} without a response`}>
                <Face name={r.resource} tone={tones[outcome]} size={28} />
                <span>{resourceName(r.resource)}</span>
                <small>{count(r.total)}</small>
              </li>
            );
          })}
        </ul>
        {width > 0 && <Clock data={data} rows={rows.length} left={left} width={width} />}
        {width > 0 && <Hours data={data} left={left} width={width} bottom={bottom} hand={hand} />}
        <Hand x={hand} bottom={bottom} id={point.id} at={held && timeAt(data, (held.x - left) / pitch)} />
      </div>
      {rows.length < data.rows.length && (
        <div className="unfold">
          <Button onClick={() => setUnfolded(true)}>{plural(data.rows.length - rows.length, "more resource")}</Button>
        </div>
      )}
      <Pointed id={point.id} />
      <Foot>
        {troubles.length === 0 ? (
          <Caption title="Everything was answered as expected" note={`${plural(data.rows.reduce((sum, r) => sum + r.total, 0), "request")} to ${plural(data.rows.length, "resource")}`} />
        ) : (
          <div className="steps">
            <Caption
              title={place < 0 ? plural(troubles.length, "failure") : `Failure ${count(place + 1)} of ${count(troubles.length)}`}
              note={`in ${plural(new Set(troubles.map((t) => t.row)).size, "resource")}`}
            />
            <IconButton icon="previous" label="Previous failure" size={18} disabled={!previous} onClick={() => previous && go(previous)} />
            <Press icon="next" label="Next failure" title="Or press →" disabled={!next} onClick={() => next && go(next)} />
            {next ? (
              <div className="coming" data-tone={tones[next.outcome]}>
                <Face name={data.rows[next.row]!.resource} tone={tones[next.outcome]} size={40} ringed />
                <Caption title={<Why>{next.why}</Why>} note={<Later from={point.id} to={next.at} />} />
              </div>
            ) : (
              <div className="coming">That was the last one</div>
            )}
          </div>
        )}
      </Foot>
    </div>
  );
}

const none: Trouble[] = [];

/** Starts with the one asked for, or where several broke together, or with the first that went wrong, or with the last request. */
function startOf(data: TimelineData | undefined, asked: number): Point | undefined {
  if (!data) return;
  const first = data.troubles.find((t) => t.id === asked) ?? data.troubles.find((t) => t.id === data.together?.id) ?? data.troubles[0];
  if (first) return { id: first.id, column: first.column, row: first.row };
  let last: Point | undefined;
  data.rows.forEach((r, row) => {
    const c = r.cells.at(-1);
    if (c && (!last || c.column > last.column || (c.column === last.column && c.id > last.id))) last = { id: c.id, column: c.column, row };
  });
  return last;
}

/** The hours, and where time without requests was left out. The one in the hand's way is not named. */
function Hours({ data, left, width, bottom, hand }: { data: TimelineData; left: number; width: number; bottom: number; hand: number }) {
  const pitch = (width - left) / data.columns;
  const x = (column: number) => left + (column + 0.5) * pitch;
  const days = !sameDay(data.stretches[0]!.from, Date.now()) || !sameDay(data.stretches[0]!.from, data.stretches.at(-1)!.to);
  let day = 0;
  let taken = Number.NEGATIVE_INFINITY;
  return (
    <svg width={width} height={bottom} aria-hidden="true">
      {data.stretches.map((s, i) => (
        <g key={s.from}>
          {i > 0 && (
            <path className="cut" d={`M${x(s.column) - pitch * 1.5} ${head}V${bottom}`}>
              <title>{`Nothing was sent for ${span(s.from - data.stretches[i - 1]!.to)}`}</title>
            </path>
          )}
          {hours(s, s.columns * pitch).map(({ at, label }) => {
            const to = x(s.column + ((at - s.from) / (s.to - s.from + 1)) * s.columns - 0.5);
            const named = days && !sameDay(at, day);
            const wide = named ? 88 : 40;
            const from = Math.min(Math.max(to - wide / 2, left - 12), width - wide);
            if (from < taken) return null;
            taken = from + wide + 12;
            day = at;
            return (
              <g key={at}>
                {(from > hand + 42 || from + wide < hand - 42) && (
                  <text className="hour" x={from} y={head - 16}>
                    {named && <tspan>{date(at)} </tspan>}
                    {label}
                  </text>
                )}
                <path className="hour-line" d={`M${to} ${head}V${bottom}`} />
              </g>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

/** Drawn once for each answer of the server. A taller mark took longer to answer; what went wrong has the full height. */
function Clock({ data, rows, left, width }: { data: TimelineData; rows: number; left: number; width: number }) {
  return useMemo(() => {
    const pitch = (width - left) / data.columns;
    const x = (column: number) => left + (column + 0.5) * pitch;
    const bottom = head + rows * rowHeight;
    const { together } = data;
    return (
      <svg width={width} height={bottom + 4} aria-hidden="true">
        {together && (
          <g className="together">
            <rect x={x(together.column) - pitch} y={head - 4} width={Math.max(34, together.columns * pitch + pitch)} height={bottom - head + 6} rx="13" />
            <text x={Math.min(Math.max(x(together.column), left + 96), width - 100)} y="14" textAnchor="middle">
              {together.resources} broke together <tspan>at {minute(together.at)}</tspan>
            </text>
          </g>
        )}
        {data.rows.slice(0, rows).map((r, row) => {
          const y = head + (row + 0.5) * rowHeight;
          const paths = new Map<Outcome, string>();
          for (const c of r.cells) {
            const half = c.outcome === "passed" || c.outcome === "sending" ? Math.min(9, 1.5 + Math.log10(Math.max(1, c.slowest)) * 2) : 13;
            paths.set(c.outcome, `${paths.get(c.outcome) ?? ""}M${x(c.column).toFixed(1)} ${(y - half).toFixed(1)}v${(half * 2).toFixed(1)}`);
          }
          return [...paths].map(([outcome, d]) => <path key={`${r.resource} ${outcome}`} className="ticks" data-tone={tones[outcome]} d={d} strokeWidth={Math.min(3.4, pitch * (outcome === "passed" ? 0.52 : 0.68))} />);
        })}
      </svg>
    );
  }, [data, rows, left, width]);
}

/** The hand of the clock. It goes down to the request it points at. While it is dragged it says the time it is at. */
function Hand({ x, bottom, id, at }: { x: number; bottom: number; id: number; at?: number }) {
  const { data: e } = useExchange(id);
  const turn = bottom + 18;
  return (
    <svg className="hand" aria-hidden="true">
      <path d={`M${x} ${head - 20}V${turn - 20}Q${x} ${turn} ${x - 20} ${turn}H60Q40 ${turn} 40 ${turn + 20}V${bottom + foot + 6}`} />
      <g transform={`translate(${Math.max(x, 0)} ${head - 20})`}>
        <rect x="-37" y="-13" width="74" height="26" rx="13" />
        <text y="4.5" textAnchor="middle">
          {at !== undefined ? time(at) : e && time(e.created_at)}
        </text>
      </g>
    </svg>
  );
}

/** The request that the hand points at. */
function Pointed({ id }: { id: number }) {
  const { data: e, error } = useExchange(id);
  if (!e) return <Notice title={error.message} />;
  const { name, expected, got } = verdict(e);
  const large = e.outcome === "failed" && !name && (expected?.length ?? 0) < 12 && got.length < 12;
  return (
    <article className="pointed">
      <QuestionHead
        exchange={e}
        as="h2"
        size={68}
        beside={
          large ? (
            <p className="scores">
              {expected && (
                <>
                  expected <b>{expected}</b>
                </>
              )}{" "}
              got <Said tone="fail">{got}</Said>
            </p>
          ) : (
            e.outcome === "passed" && (
              <p className="scores">
                <Said tone="pass">{e.status}</Said>
              </p>
            )
          )
        }
      >
        <RequestLine of={e} />
        {e.state !== "blocked" && e.outcome !== "sending" && <span>{duration(e.duration_ms)}</span>}
        <span>{e.env}</span>
        {!large && e.outcome !== "passed" && e.outcome !== "sending" && <Verdict exchange={e} />}
        <ArrowLink to={e.outcome === "passed" || e.outcome === "sending" ? `/request/${id}` : `/turn/${id}`}>Details</ArrowLink>
      </QuestionHead>
      <Proof id={id} />
    </article>
  );
}

/** How long after the request that the hand points at. */
function Later({ from, to }: { from: number; to: number }) {
  const { data: e } = useExchange(from);
  return e && (to - e.created_at < 1000 ? "at the same time" : `${span(to - e.created_at)} later`);
}
