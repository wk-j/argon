import type { ReactNode } from "react";
import { Face } from "../components/face";
import { RailFoot } from "../components/foot";
import { AllWell, HandOver } from "../components/hand-over";
import { ArrowLink } from "../components/link";
import { Notice } from "../components/notice";
import { Stat, Stats } from "../components/stats";
import { type LineTone, Thread, Threads } from "../components/threads";
import { openForAgent, whatToDo } from "../lib/agent";
import type { Asked, Outcome, ReportData, Totals } from "../lib/api";
import { count, duration, plural, projectPath, resourceName, span, tones } from "../lib/format";
import { firstMissing, gapTask, missing } from "../lib/gaps";
import { ask, useApi, useMeasure } from "../lib/hooks";
import { laneOf, railFrom, toRail } from "../lib/rails";
import { dayOf, daysOf, type Week } from "../lib/week";
import { capital, does, times, when, words } from "../lib/words";
import { course, type Drawing, gapsOf, outage, slower, stillOpen } from "./report-drawings";
import "./report.css";

interface Finding {
  key: string;
  resource: string;
  outcome: Outcome;
  /** The colour of its ring, and of its line to the button. */
  tone: LineTone;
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

  const gaps = asked.filter((a) => missing(a) > 0);
  const total = gaps.reduce((sum, a) => sum + missing(a), 0);
  const [worst] = gaps; // the server puts it first
  if (worst) {
    const name = resourceName(worst.resource);
    const easy = missing(worst) > 1 && worst.kinds.every((k, i) => i === 0 || !k?.count);
    list.push({
      key: "gaps",
      resource: worst.resource,
      outcome: "blocked", // looks away
      tone: "gap",
      open: true,
      title: easy ? `${capital(name)} ${does(name, "were", "was")} only asked easy questions` : total === 1 ? "One kind of question nobody asked" : `${capital(words(total))} kinds of question nobody asked`,
      about: easy ? `${plural(worst.requests, "request")}, and ${worst.requests === 1 ? "it was" : "every one of them was"} expected to work.` : total === 1 ? `“${firstMissing(worst)[0]}”, for ${name}.` : gaps.length === 1 ? `All of them for ${name}.` : `Most are missing for ${name}.`,
      link: { to: `${projectPath(project)}?view=gaps`, label: total > missing(worst) ? `All ${count(total)} that nobody asked` : "What nobody asked" },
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
        {lastAt < week.from && <ArrowLink to={`${projectPath(project)}?view=report&until=${dayOf(new Date(lastAt))}`}>The last week with requests</ArrowLink>}
      </Notice>
    );

  const { now, before } = data;
  // What nobody asked is about all of the history, so it is told of this week only.
  const findings = findingsOf(data, week.current ? (asked ?? []) : [], project);
  const todo = findings.filter((f) => f.open);
  const fromEdge = railFrom(place.width);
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
          <Stats>
            <Stat value={count(now.broke)} label="broke" note={against(`${count(before.broke)} the week before`)} />
            {now.fixed > 0 && <Stat value={span(now.fix_ms ?? 0)} label="to a fix" note={against(before.fixed > 0 ? `${span(before.fix_ms ?? 0)} before` : "none fixed before")} />}
            <Stat value={count(now.open)} label="open" note={against(`${count(before.open)} before`)} />
          </Stats>
        </header>
        {findings.map((f, i) => (
          <section key={f.key}>
            <Face project={project} resource={f.resource} outcome={f.outcome} size={48} ringed={f.tone} />
            <div>
              <h3>{f.title}</h3>
              <p>{f.about}</p>
              {f.link && <ArrowLink to={f.link.to}>{f.link.label}</ArrowLink>}
            </div>
            <div data-drawing>{drawn[i]?.content}</div>
          </section>
        ))}
        {held.length > 0 && <HeldRow project={project} held={held} />}
        <Threads>
          {findings.map((f, i) => {
            const at = place.drawings[i];
            const n = todo.indexOf(f);
            if (n < 0 || !at) return null;
            const rail = place.width - fromEdge + laneOf(n, todo.length, place.width >= 900 ? 40 : 24);
            return drawn[i]!.exits.map(([exit, tone]) => <Thread key={`${f.key} ${exit}`} tone={tone} d={toRail(at.x + at.width, at.y + exit, rail, place.height + 50)} />);
          })}
        </Threads>
      </div>
      <RailFoot fromEdge={fromEdge}>
        {todo.length > 0 ? <HandOver text={task} note={`${plural(todo.length, "finding")}, with proof`} /> : <AllWell note={`${plural(now.requests, "request")}, ${plural(now.questions, "question")}`} />}
      </RailFoot>
    </div>
  );
}

/** Resources with nothing to do for them, on a line that did not break. */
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
            <span>{h.in_a_row === 1 ? "passed once" : `${count(h.in_a_row)} ${h.mended ? "since a fix" : "in a row"}`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
