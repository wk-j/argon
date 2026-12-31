import { type CSSProperties, Fragment, type ReactNode } from "react";
import type { Again, Asked, LiveOpen, Outcome, Outage, ReportData, Slower, Totals } from "./api";
import { Face } from "./creatures";
import { count, duration, minute, plural, projectPath, resourceName, sameDay, span, tones } from "./format";
import { ask, useApi, useMeasure } from "./hooks";
import { openForAgent, whatToDo } from "./story";
import { AllWell, HandOver, Icon, Link, Notice, Safe, useCopy, verdict } from "./ui";

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" });

/** Seven days, and the days themselves in words. */
export interface Week {
  from: number;
  to: number;
  /** Its last day, as in the address. */
  until: string;
  current: boolean;
}

const dayOf = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
const moved = (at: Date, days: number) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);

/** The week that an address asks for. Without one it ends today. */
export function weekOf(search: string): Week {
  const today = moved(new Date(), 0);
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(new URLSearchParams(search).get("until") ?? "") ?? [];
  const asked = y ? new Date(Number(y), Number(m) - 1, Number(d)) : today;
  const last = asked < today ? asked : today;
  return { from: moved(last, -6).getTime(), to: moved(last, 1).getTime(), until: dayOf(last), current: last >= today };
}

const daysOf = ({ from, to }: Week) => {
  const [a, b] = [new Date(from), moved(new Date(to), -1)];
  return `${a.getMonth() === b.getMonth() ? a.getDate() : dayMonth.format(a)} to ${dayMonth.format(b)}`;
};

/** Goes from week to week, as far back as there are requests. */
export function WeekPicker({ path, week, since }: { path: string; week?: Week; since: number }) {
  if (!week) return <span className="week">since {dayMonth.format(since)}</span>;
  const to = (days: number) => {
    const until = moved(new Date(week.to), days - 1);
    return `${path}?view=report${until < moved(new Date(), 0) ? `&until=${dayOf(until)}` : ""}`;
  };
  const step = (days: number, label: string, there: boolean) =>
    there ? (
      <Link to={to(days)} aria-label={label} title={label}>
        <Icon name="chevron" />
      </Link>
    ) : (
      <span className="none-there">
        <Icon name="chevron" />
      </span>
    );
  return (
    <span className="week">
      {step(-7, "The week before", since < week.from)}
      <strong>{daysOf(week)}</strong>
      {step(7, "The week after", !week.current)}
    </span>
  );
}

const small = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const words = (n: number) => small[n] ?? count(n);
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${words(n)} times`);
const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
/** Coupons break, but healthz breaks. */
const does = (name: string, many: string, one: string) => (/[^s]s$/.test(name) ? many : one);
/** When something was, as people say it. */
const when = (at: number) => (sameDay(at, Date.now()) ? `today, ${minute(at)}` : Date.now() - at < 6 * 24 * 3600_000 ? `${weekday.format(at)}, ${minute(at)}` : `${dayMonth.format(at)}, ${minute(at)}`);

/** A drawing of a finding, and how high the lines leave it that lead on to the button, with their colour. */
interface Drawing {
  content: ReactNode;
  exits: [y: number, tone: string][];
}

interface Finding {
  key: string;
  resource: string;
  outcome: Outcome;
  /** The colour of its ring, and of its line to the button. */
  tone: string;
  /** Something is left to do. */
  open: boolean;
  title: string;
  about: ReactNode;
  link?: { to: string; label: string };
  draw: (width: number) => Drawing;
  /** Of what is said about it in the headline. */
  short?: string;
  /** What the agent is told. */
  task: string;
}

function findingsOf(data: ReportData, asked: Asked[], project: string): Finding[] {
  const list: Finding[] = [];
  const told = new Set<number>();
  for (const x of data.again) {
    if (!x.last) continue; // deleted meanwhile
    const name = resourceName(x.last.resource);
    const fixes = x.course.flatMap((leg, i) => (leg.passed && i > 0 ? [leg.from - x.course[i - 1]!.from] : []));
    // Nobody mends an API in half a minute: this one works at one time and not at another.
    const byItself = fixes.length > 0 && Math.max(...fixes) < 30_000;
    told.add(x.last.id);
    list.push({
      key: `again ${x.last.id}`,
      resource: x.last.resource,
      outcome: x.open ? x.last.outcome : "passed",
      tone: x.open ? tones[x.last.outcome] : "pass",
      open: x.open,
      title: byItself ? `${capital(name)} ${does(name, "come and go", "comes and goes")}` : `${capital(name)} ${does(name, "break", "breaks")} again after ${fixes.length > 1 ? "each" : "a"} fix`,
      about: (
        <>
          “{capital(x.last.why)}” broke {times(x.breaks)}
          {byItself ? " and passed again by itself" : ""}
          {x.version && `, the last time with version ${x.version}`}.
        </>
      ),
      link: { to: `/turn/${x.last.id}`, label: "The turning point" },
      draw: (width) => course(x, width),
      short: byItself ? `${name} ${does(name, "come and go", "comes and goes")}` : `${name} ${does(name, "do", "does")} not stay fixed`,
      task: `It broke ${times(x.breaks)}, each time after it had worked. Find out why the fix does not last:\n${openForAgent(x.last)}`,
    });
  }
  for (const x of data.slower) {
    const name = resourceName(x.resource);
    const factor = x.after_ms / Math.max(1, x.before_ms);
    const since = x.points[x.split]!;
    list.push({
      key: `slower ${x.endpoint}`,
      resource: x.resource,
      outcome: "sending",
      tone: "quiet",
      open: true,
      title: `${capital(name)} ${does(name, "take", "takes")} ${factor < 2.5 ? "twice" : `${words(Math.round(factor))} times`} as long as before`,
      about: (
        <>
          <code>{x.endpoint}</code>, since {when(since.at)}. {x.larger ? "The answer is larger, too." : "The answer is no larger."}
        </>
      ),
      link: { to: `/compare/${x.points[x.split - 1]!.id}/${since.id}`, label: "Before and after" },
      draw: (width) => slower(x, width),
      short: `${name} got slower`,
      task: `${x.endpoint} needs ${duration(x.after_ms)} for an answer, and needed ${duration(x.before_ms)} until #${x.points[x.split - 1]!.id}. #${since.id} was the first that was slow.`,
    });
  }
  const { together } = data;
  if (together) {
    const [first] = together.parts;
    for (const p of together.parts) told.add(p.id);
    list.push({
      key: "together",
      resource: first!.resource,
      outcome: together.open ? first!.outcome : "passed",
      tone: together.open ? "fail" : "pass",
      open: together.open > 0,
      title: `${capital(words(together.parts.length))} broke together, probably for one reason`,
      about: `${capital(resourceName(first!.resource))} was the first. ${together.open ? `${capital(words(together.open))} of them ${together.open === 1 ? "is" : "are"} still open.` : `All were fixed ${span(together.fix_ms ?? 0)} later.`}`,
      link: { to: `${projectPath(project)}?view=timeline&at=${first!.id}`, label: "That moment in the timeline" },
      draw: (width) => outage(together, width, project),
      short: together.open ? `${words(together.parts.length)} resources broke at once` : undefined,
      task: `${together.parts.map((p) => `${resourceName(p.resource)} (#${p.id})`).join(", ")} broke within ${span(together.parts.at(-1)!.at - first!.at)}. Look for one cause.`,
    });
  }
  const open = data.open.filter((o) => o.last && !told.has(o.broke.id));
  const others = data.now.open - (data.open.length - open.length);
  if (open.length > 0) {
    const oldest = Math.min(...open.map((o) => o.since));
    list.push({
      key: "open",
      resource: open[0]!.last.resource,
      outcome: open[0]!.last.outcome,
      tone: tones[open[0]!.last.outcome],
      open: true,
      title: others === 1 ? "One question is still open" : `${capital(words(others))} questions are still open`,
      about: others === 1 ? `Since ${when(oldest)}.` : `The oldest since ${when(oldest)}.`,
      draw: () => stillOpen(open.slice(0, 4), others - Math.min(open.length, 4), project),
      short: others === 1 ? "one question is still open" : `${words(others)} questions are still open`,
      task: `Not answered as expected yet:\n${open.map((o) => openForAgent(o.last)).join("\n")}${others > open.length ? `\nand ${others - open.length} more: argon list --failed` : ""}`,
    });
  }
  // What is left to do comes first, and what broke again before what is only slow.
  list.sort((a, b) => Number(b.open) - Number(a.open));

  const gaps = asked.map((a) => ({ ...a, missing: a.kinds.filter((k) => k?.count === 0).length })).filter((a) => a.missing > 0);
  const total = gaps.reduce((sum, a) => sum + a.missing, 0);
  const [worst] = gaps; // the server puts it first
  if (worst) {
    const name = resourceName(worst.resource);
    const easy = worst.missing > 1 && worst.kinds.every((k, i) => i === 0 || !k?.count);
    list.push({
      key: "gaps",
      resource: worst.resource,
      outcome: "blocked", // looks away
      tone: "gap",
      open: true,
      title: easy ? `${capital(name)} ${does(name, "were", "was")} only asked easy questions` : total === 1 ? "One kind of question nobody asked" : `${capital(words(total))} kinds of question nobody asked`,
      about: easy ? `${plural(worst.requests, "request")}, and ${worst.requests === 1 ? "it was" : "every one of them was"} expected to work.` : total === 1 ? `“${kinds[worst.kinds.findIndex((k) => k?.count === 0)]![0]}”, for ${name}.` : gaps.length === 1 ? `All of them for ${name}.` : `Most are missing for ${name}.`,
      link: { to: `${projectPath(project)}?view=gaps`, label: total > worst.missing ? `All ${count(total)} that nobody asked` : "What nobody asked" },
      draw: (width) => gapsOf(worst, width),
      task: gapTask(gaps),
    });
  }
  return list;
}

/** Nothing here is alarming when less broke, so what follows is a "but". */
function headline(now: Totals, before: Totals, findings: Finding[]) {
  const good = now.broke === 0 || (before.requests > 0 && now.broke < before.broke);
  const first =
    now.broke === 0
      ? "Nothing broke this week"
      : before.requests === 0
        ? `${capital(words(now.questions))} ${now.questions === 1 ? "question" : "questions"} to ${words(now.resources)} ${now.resources === 1 ? "resource" : "resources"}`
        : now.broke === before.broke
          ? "As many failures as the week before"
          : `${good ? "Fewer" : "More"} failures than the week before`;
  const news = findings.find((f) => f.open && f.short)?.short;
  if (!news) return now.broke > 0 && now.open === 0 ? `${first}, and everything that broke is fixed.` : `${first}.`;
  return `${first}, ${good || before.requests === 0 ? "but" : "and"} ${news}.`;
}

/** Where the lines to the button are, from the right edge. */
const railAt = (width: number) => (width >= 900 ? 67 : 26);
const measure = (box: HTMLDivElement) => ({
  width: box.clientWidth,
  height: box.clientHeight,
  drawings: [...box.querySelectorAll<HTMLElement>("[data-drawing]")].map((e) => {
    const { left, top } = box.getBoundingClientRect();
    const r = e.getBoundingClientRect();
    return { x: r.left - left, y: r.top - top, width: r.width };
  }),
});
const unmeasured = { width: 0, height: 0, drawings: [] as { x: number; y: number; width: number }[] };

/** What a person should know about a week of a project, each with its proof. */
export function ReportPage({ project, week, lastAt }: { project: string; week: Week; lastAt: number }) {
  const path = `/api/report?${new URLSearchParams({ project, from: String(week.from), to: String(week.to) })}`;
  const gapsPath = `/api/gaps?${new URLSearchParams({ project })}`;
  for (const one of [path, gapsPath]) ask(one); // at once
  const { data, error } = useApi<ReportData>(path);
  const { data: asked } = useApi<Asked[]>(gapsPath);
  const [box, place] = useMeasure(measure, unmeasured, [data, asked]);
  if (!data) return <Notice title={error.message} />;
  if (data.now.requests === 0)
    return (
      <Notice title={`Nothing was sent from ${daysOf(week)}`}>
        {lastAt < week.from && (
          <Link to={`${projectPath(project)}?view=report&until=${dayOf(new Date(lastAt))}`} className="go">
            The last week with requests
            <Icon name="chevron" />
          </Link>
        )}
      </Notice>
    );

  const { now, before } = data;
  // What nobody asked is about all of the history, so it is told of this week only.
  const findings = findingsOf(data, week.current ? (asked ?? []) : [], project);
  const todo = findings.filter((f) => f.open);
  const rail = place.width - railAt(place.width);
  const apart = Math.min(12, (place.width >= 900 ? 40 : 24) / Math.max(1, todo.length - 1));
  const drawn = findings.map((f, i) => (place.drawings[i] ? f.draw(place.drawings[i].width) : undefined));
  const held = data.held.filter((h) => !todo.some((f) => f.resource === h.resource)).slice(0, 5);
  const against = (value: ReactNode) => (before.requests > 0 ? value : "no week before it");
  const task = `Report of argon project "${project}", ${daysOf(week)}. This needs work:
${todo.map((f, i) => `\n${i + 1}. ${f.title}\n${f.task}`).join("\n")}

${whatToDo}`;

  return (
    <div className="report">
      <div className="findings" ref={box}>
        <header>
          <h2>{headline(now, before, findings)}</h2>
          <dl>
            <div>
              <dt>broke</dt>
              <dd>{count(now.broke)}</dd>
              <dd>{against(`${count(before.broke)} the week before`)}</dd>
            </div>
            {now.fixed > 0 && (
              <div>
                <dt>to a fix</dt>
                <dd>{span(now.fix_ms ?? 0)}</dd>
                <dd>{against(before.fixed > 0 ? `${span(before.fix_ms ?? 0)} before` : "none fixed before")}</dd>
              </div>
            )}
            <div>
              <dt>open</dt>
              <dd>{count(now.open)}</dd>
              <dd>{against(`${count(before.open)} before`)}</dd>
            </div>
          </dl>
        </header>
        {findings.map((f, i) => (
          <section key={f.key} className={f.tone}>
            <Face project={project} resource={f.resource} outcome={f.outcome} size={48} ringed />
            <div>
              <h3>{f.title}</h3>
              <p>{f.about}</p>
              {f.link && (
                <Link to={f.link.to} className="go">
                  {f.link.label}
                  <Icon name="chevron" />
                </Link>
              )}
            </div>
            <div data-drawing>{drawn[i]?.content}</div>
          </section>
        ))}
        {held.length > 0 && <HeldRow project={project} held={held} />}
        <svg className="threads" aria-hidden="true">
          {findings.map((f, i) => {
            const at = place.drawings[i];
            const n = todo.indexOf(f);
            if (n < 0 || !at) return null;
            const to = rail + ((todo.length - 1) / 2 - n) * apart;
            const from = at.x + at.width;
            return drawn[i]!.exits.map(([exit, tone]) => {
              const y = at.y + exit;
              const turn = Math.min(22, Math.max(2, to - from));
              return <path key={`${f.key} ${exit}`} className={`thread ${tone}`} d={`M${from} ${y}H${to - turn}Q${to} ${y} ${to} ${y + turn}V${place.height + 50}`} />;
            });
          })}
        </svg>
      </div>
      <Ends width={place.width}>
        {todo.length > 0 ? (
          <HandOver text={task} note={`${plural(todo.length, "finding")}, with proof`} />
        ) : (
          <AllWell note={`${plural(now.requests, "request")}, ${plural(now.questions, "question")}`} />
        )}
      </Ends>
    </div>
  );
}

/** The foot of a page, with the button that the lines at the right edge lead to. */
function Ends({ width, children }: { width: number; children: ReactNode }) {
  const wide = width >= 900;
  return (
    <footer className="ends" style={{ paddingRight: Math.max(0, railAt(width) - (wide ? 41 : 33)), "--edge": `${railAt(width) + 30}px` } as CSSProperties}>
      {children}
    </footer>
  );
}

function HeldRow({ project, held }: { project: string; held: ReportData["held"] }) {
  return (
    <section className="held">
      <div>
        <h3>What held</h3>
        <p>Nothing to do here</p>
      </div>
      <ul>
        {held.map((h) => (
          <li key={h.resource}>
            <Face project={project} resource={h.resource} size={46} />
            <strong>{resourceName(h.resource)}</strong>
            <span>
              {h.in_a_row === 1 ? "passed once" : `${count(h.in_a_row)} ${h.mended ? "since a fix" : "in a row"}`}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const beads = (from: number, to: number, y: number, most: number) =>
  Array.from({ length: Math.max(1, Math.min(most, Math.floor((to - from) / 15) + 1)) }, (_, i) => <circle key={i} className="bead" cx={from + i * 15} cy={y} r="5" />);

/** Works, broken, works, and so on. */
function course(x: Again, width: number): Drawing {
  const up = x.version ? 58 : 16;
  const down = up + 80;
  const left = 72;
  const slope = 22;
  const legs = x.course.slice(-Math.max(3, Math.floor((width - left) / 56)));
  const weights = legs.map((l) => Math.min(7, 2.4 + Math.log2(l.count)));
  const room = width - left - slope * (legs.length - 1);
  const all = weights.reduce((sum, w) => sum + w, 0);
  let at = left;
  return {
    exits: x.open ? [[down, "fail"]] : [],
    content: (
      <svg width={width} height={down + 34} role="img" aria-label={`Broke ${times(x.breaks)}`}>
        <text className="pass" x="0" y={up + 5}>
          works
        </text>
        <text className="fail" x="0" y={down + 5}>
          broken
        </text>
        {legs.map((leg, i) => {
          const from = at;
          const to = from + (room * weights[i]!) / all;
          const y = leg.passed ? up : down;
          const last = i === legs.length - 1;
          at = to + slope;
          const other = leg.passed ? down : up;
          const next = legs[i + 1];
          return (
            <Fragment key={leg.from}>
              <g className={leg.passed ? "pass" : "fail"}>
                <path className="thread" d={`M${from} ${y}H${to}`} />
                {beads(from + 5, to - (last ? 24 : 5), y, leg.count)}
                {!leg.passed && (
                  <text className={next ? "small" : undefined} x={next ? (from + to) / 2 : Math.min(from, width - 130)} y={down + 28} textAnchor={next ? "middle" : undefined}>
                    {next ? span(next.from - leg.from) : `since ${when(leg.from)}`}
                  </text>
                )}
              </g>
              {!last && (
                <g className={leg.passed ? "fail" : "pass"}>
                  <path className="thread" d={`M${to} ${y}C${to + 14} ${y} ${to + 8} ${other} ${to + slope} ${other}`} />
                </g>
              )}
              {x.version && leg.passed && i === legs.findLastIndex((l, k) => l.passed && legs[k + 1]) && (
                <>
                  <path className="hint" d={`M${to} ${up - 34}V${up - 9}`} />
                  <text x={Math.min(to, width - 60)} y={up - 42} textAnchor="middle">
                    version {x.version.length > 16 ? `${x.version.slice(0, 15)}…` : x.version}
                  </text>
                </>
              )}
            </Fragment>
          );
        })}
      </svg>
    ),
  };
}

/** How long each answer took, and when that changed. */
function slower(x: Slower, width: number): Drawing {
  const left = 72;
  const foot = 128;
  const fits = Math.max(6, Math.floor((width - left) / 14));
  const slow = Math.min(x.points.length - x.split, Math.max(3, Math.floor(fits * 0.44)));
  const fast = Math.min(x.split, fits - slow);
  const points = x.points.slice(x.split - fast, x.split + slow);
  const top = Math.max(...points.map((p) => p.took_ms), x.after_ms);
  const y = (ms: number) => foot - Math.max(3, (ms / top) * 92);
  const step = (width - left - 8) / Math.max(1, points.length - 1);
  const at = (i: number) => left + i * step;
  const [before, after] = [y(x.before_ms), y(x.after_ms)];
  const turn = Math.min(16, step);
  return {
    exits: [[after, "quiet"]],
    content: (
      <svg width={width} height={foot + 30} role="img" aria-label={`${duration(x.before_ms)} before, ${duration(x.after_ms)} after`}>
        {points.map((p, i) => (
          <path key={p.id} className={`took ${i < fast ? "running" : "quiet"}`} d={`M${at(i)} ${foot}V${y(p.took_ms)}`} />
        ))}
        <path className="thread running" d={`M${left} ${before}H${at(fast) - turn}C${at(fast) - 4} ${before} ${at(fast) - turn + 4} ${after} ${at(fast)} ${after}`} />
        <path className="thread quiet" d={`M${at(fast)} ${after}H${width}`} />
        <text className="large" x="0" y={before + 6}>
          {duration(x.before_ms)}
        </text>
        <text className="large quiet" x={at(fast)} y={after - 13}>
          {duration(x.after_ms)}
        </text>
        <text className="small" x={Math.min(at(fast) - step / 2, width - 60)} y={foot + 24} textAnchor="middle">
          {when(x.points[x.split]!.at)}
        </text>
      </svg>
    ),
  };
}

/** Lines that break one after the other and lead to one cause. */
function outage({ parts, open }: Outage, width: number, project: string): Drawing {
  const shown = parts.slice(0, parts.length > 6 ? 5 : 6);
  const rest = parts.length - shown.length;
  const rows = shown.length + (rest ? 1 : 0);
  const tight = width < 460;
  const left = 96;
  const node = tight ? width - 30 : Math.min(width - 170, left + 320);
  const height = rows * 34;
  const middle = height / 2;
  const [first, last] = [parts[0]!.at, parts.at(-1)!.at];
  const x = (at: number) => left + (node - left) * (0.36 + (last > first ? ((at - first) / (last - first)) * 0.14 : 0));
  const bend = node - left > 200 ? 46 : 26;
  const said = [when(first), last > first ? `all within ${span(last - first)}` : "all at once"];
  const [tx, ty] = tight ? [width, height + 20] : [node + 32, open ? middle - 34 : middle - 5];
  return {
    exits: open ? [[middle, "fail"]] : [],
    content: (
      <svg width={width} height={height + (tight ? 46 : 0)} role="img" aria-label={`${parts.length} resources broke ${said[1]}`}>
        {shown.map((p, i) => {
          const y = 17 + i * 34;
          return (
            <Fragment key={p.id}>
              <text className="small" x={left - 14} y={y + 5} textAnchor="end">
                {resourceName(p.resource)}
              </text>
              <path className="thread running" d={`M${left} ${y}H${x(p.at)}`} />
              <path className={`thread ${tones[p.outcome]}`} d={`M${x(p.at)} ${y}H${node - bend * 2.4}C${node - bend} ${y} ${node - bend} ${middle} ${node - 14} ${middle}`} />
              <g transform={`translate(${x(p.at) - 13} ${y - 13})`}>
                <Face project={project} resource={p.resource} outcome={p.outcome} size={26} />
              </g>
            </Fragment>
          );
        })}
        {rest > 0 && (
          <text className="small" x={left - 14} y={17 + (rows - 1) * 34 + 5} textAnchor="end">
            and {rest} more
          </text>
        )}
        {open > 0 && <path className="thread fail" d={`M${node} ${middle}H${width}`} />}
        <circle className="cause" cx={node} cy={middle} r="16" />
        <text className="large" x={node} y={middle + 7} textAnchor="middle">
          ?
        </text>
        <text x={tx} y={ty} textAnchor={tight ? "end" : undefined}>
          {said[0]}
        </text>
        <text className="small" x={tx} y={ty + 21} textAnchor={tight ? "end" : undefined}>
          {said[1]}
        </text>
      </svg>
    ),
  };
}

const openRow = 58;

function stillOpen(list: LiveOpen[], more: number, project: string): Drawing {
  return {
    exits: list.map((o, i) => [i * openRow + 17, tones[o.last.outcome]]),
    content: (
      <ul className="still-open">
        {list.map(({ broke, since, tries, last: e }) => (
          <li key={broke.id} className={tones[e.outcome]}>
            <Face project={project} resource={e.resource} outcome={e.outcome} size={32} />
            <p>
              <Link to={`/turn/${broke.id}`}>{e.why}</Link>
              <i />
            </p>
            <p>
              <b>
                <Safe text={verdict(e).got} />
              </b>
              {tries > 1 ? `for ${span(Date.now() - since)}, tried ${count(tries)} times` : `${span(Date.now() - since)} ago, not tried again`}
            </p>
          </li>
        ))}
        {more > 0 && (
          <li className="more-open">
            <Link to={`${projectPath(project)}?view=endpoints&result=failed`}>and {count(more)} more</Link>
          </li>
        )}
      </ul>
    ),
  };
}

const kinds = [
  ["Works", "2xx", "that it works"],
  ["Wrong input", "400 422", "wrong input, such as a value that is missing, too large or of another type (400, 422)"],
  ["Not allowed", "401 403", "a request without permission, or by somebody else (401, 403)"],
  ["Not there", "404", "something that does not exist (404)"],
  ["Conflict", "409", "the same thing twice, or in the wrong order (409)"],
] as const;

const gapTask = (gaps: Asked[]) => `Nobody has asked these yet:
${gaps.map((a) => `- ${a.resource}: ${a.kinds.flatMap((k, i) => (k?.count === 0 ? [kinds[i]![2]] : [])).join("; ")}`).join("\n")}
Look at what was sent before with "argon list --text PATH", then ask each with "argon send", with --why for the question and --expect for the status that the API should answer. Skip what cannot happen with this API.`;

/** The kinds of question a resource was asked, and those it was not. */
function gapsOf({ kinds: asked }: Asked, width: number): Drawing {
  const shown = asked.flatMap((k, i) => (k ? [{ ...k, name: kinds[i]![0].toLowerCase() }] : []));
  const y = 27;
  const step = (width - 92) / Math.max(1, shown.length - 1);
  const x = (i: number) => 42 + i * step;
  const tight = step < 80; // the names stand in two rows
  return {
    exits: [[y, "gap"]],
    content: (
      <svg width={width} height={tight ? 98 : 82} role="img" aria-label={shown.map((k) => `${k.name}: ${k.count || "nobody asked"}`).join(", ")}>
        <path className="thread running" d={`M0 ${y}H${x(0)}`} />
        {shown.map((k, i) => {
          const next = shown[i + 1];
          const solid = next && k.count > 0 && next.count > 0;
          return <path key={k.name} className={solid ? "thread running" : "thread gap"} d={`M${x(i)} ${y}H${next ? x(i + 1) : width}`} />;
        })}
        {shown.map((k, i) => (
          <Fragment key={k.name}>
            {k.count ? (
              <>
                <circle className="cut-out" cx={x(i)} cy={y} r="26" />
                <circle className="asked" cx={x(i)} cy={y} r="22" />
                <text className="on-asked" x={x(i)} y={y + 5.5} textAnchor="middle">
                  {short(k.count)}
                </text>
              </>
            ) : (
              <circle className="hole" cx={x(i)} cy={y} r="16" />
            )}
            <text className="small" x={x(i)} y={y + (tight && i % 2 ? 63 : 46)} textAnchor="middle">
              {k.name}
            </text>
          </Fragment>
        ))}
      </svg>
    ),
  };
}

const short = (n: number) => (n < 1000 ? String(n) : n < 10_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

/** How large a bead is: twice as many requests are not twice as wide. */
const sizeOf = (n: number) => Math.min(50, Math.round(22 + Math.sqrt(n) * 2));

interface Spot {
  x: number;
  y: number;
  /** Its right edge. */
  to: number;
}

/** Where the beads and the words of each resource are. */
interface Rows {
  width: number;
  height: number;
  rows: { name: Spot; cells: Spot[]; said: Spot }[];
}

const measureRows = (box: HTMLDivElement): Rows => {
  const { left, top } = box.getBoundingClientRect();
  const at = (e: Element): Spot => {
    const r = e.getBoundingClientRect();
    return { x: r.left - left + r.width / 2, y: r.top - top + r.height / 2, to: r.right - left };
  };
  return {
    width: box.clientWidth,
    height: box.clientHeight,
    rows: [...box.querySelectorAll("li")].map((li) => ({ name: at(li.querySelector("h3")!), cells: [...li.querySelectorAll("[data-cell]")].map(at), said: at(li.querySelector("small")!) })),
  };
};

/** What nobody has asked of each resource, in all of the history. */
export function GapsPage({ project, sessions }: { project: string; sessions: number }) {
  const { data, error } = useApi<Asked[]>(`/api/gaps?${new URLSearchParams({ project })}`);
  const [box, place] = useMeasure<HTMLDivElement, Rows>(measureRows, { width: 0, height: 0, rows: [] }, [data]);
  if (!data) return <Notice title={error.message} />;
  const missing = (a: Asked) => a.kinds.filter((k) => k?.count === 0).length;
  const gaps = data.filter((a) => missing(a) > 0);
  const total = gaps.reduce((sum, a) => sum + missing(a), 0);
  const rail = place.width - railAt(place.width);
  const [first] = gaps;
  const firstKind = first && kinds[first.kinds.findIndex((k) => k?.count === 0)]![0].toLowerCase();
  const only = first?.kinds.every((k, i) => i === 0 || !k?.count);
  return (
    <div className="report">
      <div className="gaps" ref={box}>
        <header>
          <Link to={`${projectPath(project)}?view=report`} className="go back">
            <Icon name="chevron" />
            Report
          </Link>
          <h2>{total === 0 ? "Every kind of question was asked." : `${total === 1 ? "One kind" : `${capital(words(total))} kinds`} of question nobody asked.`}</h2>
          <p>
            What the agents expected of each resource, in {sessions === 1 ? "one session" : `all ${count(sessions)} sessions`}. A gap in a line is something no request has tried.
          </p>
        </header>
        <div className="kinds" aria-hidden="true">
          {kinds.map(([name, codes]) => (
            <span key={name}>
              <strong>{name}</strong>
              <code>{codes}</code>
            </span>
          ))}
        </div>
        <ul>
          {data.map((a) => {
            const n = missing(a);
            const open = a.kinds.some((k) => k?.open);
            return (
              <li key={a.resource}>
                <Face project={project} resource={a.resource} outcome={open ? "failed" : n > 1 ? "blocked" : "passed"} size={40} />
                <h3 title={a.resource}>{resourceName(a.resource)}</h3>
                {a.kinds.map((k, i) => (
                  <span key={kinds[i]![0]} data-cell>
                    {k && (k.count ? <Bead kind={k} name={kinds[i]![0]} /> : <Hole resource={a.resource} kind={i} />)}
                  </span>
                ))}
                <small className={n ? "missing" : "pass"}>{n ? `${n} never asked` : "all asked"}</small>
              </li>
            );
          })}
        </ul>
        <svg className="threads" aria-hidden="true">
          {data.map((a, r) => {
            const row = place.rows[r];
            if (!row) return null;
            const cells = row.cells.flatMap((c, i) => (a.kinds[i] ? [{ ...c, count: a.kinds[i].count }] : []));
            const { y } = row.said;
            // Its line begins after the name, or below it when there is less room.
            const start = cells[0] && Math.max(Math.abs(row.name.y - cells[0].y) < 20 ? row.name.to + 12 : 18, cells[0].x - 62);
            return (
              <Fragment key={a.resource}>
                {cells[0] && <path className={cells[0].count ? "thread running" : "thread gap"} d={`M${start} ${cells[0].y}H${cells[0].x}`} />}
                {cells.slice(1).map((c, i) => (
                  <path key={c.x} className={c.count && cells[i]!.count ? "thread running" : "thread gap"} d={`M${cells[i]!.x} ${c.y}H${c.x}`} />
                ))}
                {missing(a) > 0 && <path className="thread missing-line" d={`M${row.said.to + 12} ${y}H${rail - 22}Q${rail} ${y} ${rail} ${y + 22}`} />}
              </Fragment>
            );
          })}
          {gaps.length > 0 && place.rows[0] && <path className="thread missing-line" d={`M${rail} ${place.rows[0].said.y + 22}V${place.height + 50}`} />}
        </svg>
      </div>
      <Ends width={place.width}>
        {first ? (
          <>
            <p className="start">
              <strong>
                Start with {resourceName(first.resource)}: “{firstKind}”
              </strong>
              <span>{only ? `It has the most gaps: ${plural(first.requests, "request")}, and all were expected to work.` : "It has the most gaps."}</span>
            </p>
            <HandOver text={`About the API of argon project "${project}".\n${gapTask(gaps)}`} note={`${plural(total, "gap")} to try`} />
          </>
        ) : (
          <AllWell note={plural(data.reduce((sum, a) => sum + a.requests, 0), "request")} />
        )}
      </Ends>
    </div>
  );
}

function Bead({ kind, name }: { kind: NonNullable<Asked["kinds"][number]>; name: string }) {
  const size = sizeOf(kind.count);
  return (
    <Link to={kind.open ? `/turn/${kind.id}` : `/request/${kind.id}`} className="asked-bead" style={{ width: size, height: size }} title={`${name}: ${plural(kind.count, "request")}${kind.open ? `, ${kind.open} open` : ""}. Opens the latest.`}>
      {short(kind.count)}
      {!!kind.open && <b>{kind.open}</b>}
    </Link>
  );
}

/** Copies a task for the agent to try just this. */
function Hole({ resource, kind }: { resource: string; kind: number }) {
  const [name, , what] = kinds[kind]!;
  const [state, copy] = useCopy(`Nobody has asked ${resource} yet about ${what}. Look at what was sent before with "argon list --text ${resource}", then try it with "argon send", with --why for the question and --expect for the status that the API should answer.`);
  return (
    <button type="button" className="hole-button" onClick={copy} aria-label={`${name}: nobody asked. Copy a task for the agent`} title={state || `${name}: nobody asked. Click to copy a task for the agent.`}>
      {state === "Copied" && <Icon name="pass" size={18} />}
    </button>
  );
}
