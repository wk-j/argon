import type { Comparison, Detail, Exchange, Line, Try } from "./api";
import { Face } from "./creatures";
import { count, dateTime, plural, result, span, target, tones } from "./format";
import { useApi, useMeasure } from "./hooks";
import { relaxed } from "./story";
import { BodyText, HandOver, Icon, Link, noAnswer, Notice, Safe, verdictText } from "./ui";

/** Tries after each other that went well, or that did not. */
interface Phase {
  passed: boolean;
  tries: Try[];
}

function phasesOf(tries: Try[]): Phase[] {
  const list: Phase[] = [];
  for (const t of tries) {
    const passed = t.outcome === "passed";
    const last = list.at(-1);
    if (last?.passed === passed) last.tries.push(t);
    else list.push({ passed, tries: [t] });
  }
  return list;
}

/**
 * One question through all its tries. The line falls where it broke and rises where it was fixed, and both sides of the
 * chosen turn lie next to each other below it.
 */
export function TurnPage({ id }: { id: number }) {
  const { data: e, error } = useApi<Detail>(`/api/exchanges/${id}`);
  if (!e) return <Notice title={error.message === "not found" ? "This is no longer in the history" : error.message} />;
  const phases = phasesOf(e.tries);
  const at = phases.findIndex((p) => p.tries.some((t) => t.id === id));
  if (at < 0)
    return (
      <Notice title="This request is still being sent">
        <Link to={`/request/${id}`} className="go">
          Details
          <Icon name="chevron" />
        </Link>
      </Notice>
    );
  const now = phases.at(-1)!;
  const before = phases[at - 1]?.tries.at(-1);
  const after = phases[at]!.tries[0]!;
  return (
    <article className="turn">
      <header>
        <Face project={e.project} resource={e.resource} outcome={now.tries.at(-1)!.outcome} size={72} ringed />
        <div>
          <h1>{e.why}</h1>
          <p className="about">
            <code>
              {e.method} <Safe text={target(e.url)} />
            </code>
            <span>{e.tries.length === 1 ? "tried once" : `${count(e.tries.length)} tries`}</span>
            <b className={now.passed ? "pass" : tones[now.tries.at(-1)!.outcome]}>
              {now.passed ? (phases.length > 1 ? "works since " : "always worked, last ") : phases.length > 1 ? "broken since " : "never worked, since "}
              {dateTime(now.passed && phases.length === 1 ? now.tries.at(-1)!.created_at : now.tries[0]!.created_at)}
            </b>
          </p>
        </div>
      </header>
      <Course phases={phases} at={at} />
      {before ? <Turned before={before.id} after={after.id} /> : <Alone id={after.id} passed={phases[at]!.passed} />}
    </article>
  );
}

const high = 52;
const low = 148;
const height = 238;
/** How many phases are drawn, around the chosen one. */
const mostPhases = 12;
/** The width of the way from one level to the other. */
const slope = 40;

/** The tries as beads on a line with two levels. */
function Course({ phases, at }: { phases: Phase[]; at: number }) {
  const [box, width] = useMeasure((e: HTMLDivElement) => e.clientWidth, 0, []);
  const from = Math.max(0, Math.min(at - 2, phases.length - mostPhases));
  const shown = phases.slice(from, from + mostPhases);
  const left = width < 640 ? 12 : 116;
  const room = width - left - 8 - slope * (shown.length - 1);
  const weights = shown.map((p) => 1 + Math.sqrt(p.tries.length));
  const all = weights.reduce((a, b) => a + b, 0);
  let x = left;
  const parts = shown.map((phase, i) => {
    const start = x;
    const end = start + (room * weights[i]!) / all;
    x = end + slope;
    return { phase, start, end, y: phase.passed ? high : low };
  });
  const chosen = parts[at - from]!;
  const before = parts[at - from - 1];
  const tone = (p: Phase) => (p.passed ? "pass" : tones[p.tries[0]!.outcome]);
  // A line down to each of the two sides below.
  const down = (x0: number, y0: number, x1: number) => `M${x0} ${y0 + 16}C${x0} ${(y0 + height) / 2 + 30} ${x1} ${(y0 + height) / 2} ${x1} ${height}`;
  /** Where a text begins that should end at x, or begin there, so that all of it can be read. */
  const place = (text: string, x: number, side: "start" | "end") => Math.max(0, Math.min(side === "end" ? x - text.length * 7.5 : x, width - text.length * 7.7));
  const broke = `${before ? (chosen.phase.passed ? "worked" : "broke") : "first tried"} at ${dateTime(chosen.phase.tries[0]!.created_at)}`;
  const worked = before && `${before.phase.passed ? "worked" : "failed"} at ${dateTime(before.phase.tries.at(-1)!.created_at)}`;
  // What is said at the lower level, so that nothing else is said there.
  const [saidFrom, saidTo] = chosen.phase.passed ? (worked ? [place(worked, before.end, "end"), before.end] : [0, 0]) : [place(broke, chosen.start + 26, "start"), chosen.start + 26 + broke.length * 7.7];
  return (
    <div className="course" ref={box} style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          {width >= 640 && (
            <>
              <text className="pass" x="0" y={high + 5}>
                {phases.some((p) => p.passed) && "As expected"}
              </text>
              <text className={tone(phases.findLast((p) => !p.passed) ?? phases[0]!)} x="0" y={low + 5}>
                {phases.some((p) => !p.passed) && "Broken"}
              </text>
            </>
          )}
          {parts.map((p, i) => {
            const last = parts[i - 1];
            return (
              <g key={p.start} className={tone(p.phase)}>
                {last && <path className="thread" d={`M${last.end} ${last.y}C${(last.end + p.start) / 2} ${last.y} ${(last.end + p.start) / 2} ${p.y} ${p.start} ${p.y}`} />}
                <path className="thread" d={`M${p.start} ${p.y}H${Math.max(p.end, p.start + 1)}`} />
              </g>
            );
          })}
          {parts.map(({ phase, start, end, y }) => {
            const n = Math.min(phase.tries.length, Math.max(1, Math.floor((end - start) / 11)));
            return (
              <g key={start} className={tone(phase)}>
                {Array.from({ length: n }, (_, i) => (
                  <circle key={i} className="bead" cx={n === 1 ? start + 6 : start + 6 + ((end - start - 12) * i) / (n - 1)} cy={y} r="4.6" />
                ))}
              </g>
            );
          })}
          {parts.map(
            ({ phase, start, end }, i) =>
              width >= 640 &&
              !phase.passed &&
              parts[i + 1] &&
              end - start > 50 &&
              ((start + end) / 2 + 50 < saidFrom || (start + end) / 2 - 50 > saidTo) && (
                <text key={start} className="small" x={(start + end) / 2} y={low - 18} textAnchor="middle">
                  fixed in {span(parts[i + 1]!.phase.tries[0]!.created_at - phase.tries[0]!.created_at)}
                </text>
              ),
          )}
          {before && (
            <>
              <path className={`lead ${tone(before.phase)}`} d={down(before.end - 6, before.y, width * 0.25)} />
              <circle className={`turning ${tone(before.phase)}`} cx={before.end - 6} cy={before.y} r="10" />
              <text x={place(worked!, before.end, "end")} y={before.y - 24}>
                {worked}
              </text>
            </>
          )}
          <path className={`lead ${tone(chosen.phase)}`} d={down(chosen.start + 6, chosen.y, before ? width * 0.75 : width * 0.5)} />
          <circle className={`turning ${tone(chosen.phase)}`} cx={chosen.start + 6} cy={chosen.y} r="10" />
          <text x={place(broke, chosen.start + 26, "start")} y={chosen.y - 24}>
            {broke}
          </text>
        </svg>
      )}
      {parts.map(({ phase, start, end, y }, i) => {
        const about = `${phase.passed ? "As expected" : "Broken"}, ${phase.tries.length === 1 ? "one try" : `${count(phase.tries.length)} tries`} from ${dateTime(phase.tries[0]!.created_at)}`;
        return <Link key={start} to={`/turn/${phase.tries[0]!.id}`} style={{ left: start - slope / 2, width: end - start + slope, top: y - 18 }} aria-current={i === at - from ? "true" : undefined} aria-label={about} title={about} />;
      })}
    </div>
  );
}

/** One thing that is not the same on both sides. */
interface Difference {
  name: string;
  before: string;
  after: string;
}

/** Headers that differ each time, or only because something else does. */
const noise = /^(date|age|etag|expires|last-modified|content-length|connection|keep-alive|vary|set-cookie|server-timing|traceparent|cf-ray|user-agent|x-(request|correlation|amzn|trace|runtime|response-time|ratelimit).*|(request|correlation|trace)-id|ratelimit.*)$/i;
const versionLike = /version|release|revision|commit|build|deploy|^server$|^x-powered-by$/i;

/** Pairs what was taken away with what was added, by name where they have one. */
function differences(lines: Line[], read: (text: string) => [string, string], unnamed: string): Difference[] {
  const list: Difference[] = [];
  let gone: [string, string][] = [];
  let come: [string, string][] = [];
  const settle = () => {
    for (const [name, value] of gone) {
      const at = come.findIndex(([other]) => other === name);
      const [, now] = at < 0 ? ["", "—"] : come.splice(at, 1)[0]!;
      list.push({ name: name || unnamed, before: value, after: now });
    }
    for (const [name, value] of come) list.push({ name: name || unnamed, before: "—", after: value });
    [gone, come] = [[], []];
  };
  for (const { op, text } of lines) {
    if (op === "-") gone.push(read(text));
    else if (op === "+") come.push(read(text));
    else settle();
  }
  settle();
  return list;
}

const header = (text: string): [string, string] => {
  const colon = text.indexOf(": ");
  return colon < 0 ? ["", text] : [text.slice(0, colon), text.slice(colon + 2)];
};
/** A line of indented JSON. */
const field = (text: string): [string, string] => {
  const [, name, value] = /^\s*"((?:\\.|[^"\\])*)": (.*?),?$/.exec(text) ?? [];
  return name === undefined ? ["", text.trim()] : [name, value!];
};

const headersOf = (e: Exchange) => new Map((e.request_headers ?? []).filter(([name]) => !noise.test(name)).map(([name, value]) => [name, value]));

function sentDifferently({ a, b, request }: Comparison): Difference[] {
  const list: Difference[] = [];
  if (a.url !== b.url) list.push({ name: "URL", before: target(a.url) === target(b.url) ? a.url : target(a.url), after: target(a.url) === target(b.url) ? b.url : target(b.url) });
  const [x, y] = [headersOf(a), headersOf(b)];
  for (const name of new Set([...x.keys(), ...y.keys()])) if (x.get(name) !== y.get(name)) list.push({ name, before: x.get(name) ?? "—", after: y.get(name) ?? "—" });
  return [...list, ...differences(request, field, "Body")];
}

/** What changed between both, in a sentence and what that means. */
function reading({ a, b }: Comparison, sent: Difference[], version: Difference | undefined, checks: boolean): [string, string] {
  const same = sent.length === 0;
  const nothing = "Nothing the agent sent has changed.";
  if (b.outcome === "blocked") return ["argon did not send it.", b.error ?? ""];
  if (a.outcome === "blocked") return ["Now it was sent.", "Before, argon had refused to: the host belongs to another environment."];
  if (relaxed(a, b)) return ["The answer is the same, the check changed.", `Both times the server answered ${a.status}. Only what is expected of it is different.`];
  if (b.outcome === "no_response") return ["It stopped answering.", `${same ? `${nothing} ` : ""}${b.error ? `${b.error[0]!.toUpperCase()}${b.error.slice(1)}.` : ""}`];
  if (a.outcome === "no_response") return ["It answers again.", same ? nothing : "The agent also sent something else this time."];
  if (!same) return [b.outcome === "passed" ? "Another request, and it works." : "Another request, and it broke.", "The agent sent something else this time. What differs is under Sent."];
  if (version) return ["Same request, new server version.", `${nothing} ${version.name} went from ${version.before} to ${version.after} in between.`];
  if (checks) return ["Same request, other checks.", `${nothing} But the answer is not checked in the same way.`];
  return ["Same request, another answer.", `${nothing} The cause is on the server: its code, its settings or its data.`];
}

const mostLines = 6;

function Turned({ before, after }: { before: number; after: number }) {
  const { data, error } = useApi<Comparison>(`/api/compare/${before}/${after}`);
  const { data: detail } = useApi<Detail>(`/api/exchanges/${after}`);
  if (!data || !detail) return <Notice title={error!.message} />;
  const { a, b } = data;
  const sent = sentDifferently(data);
  const answered = !!a.status && !!b.status; // otherwise all of an answer differs from none
  const headers = answered ? differences(data.headers, header, "Header") : [];
  const worth = headers.filter((d) => !noise.test(d.name)).sort((x, y) => Number(versionLike.test(y.name)) - Number(versionLike.test(x.name)));
  const version = worth.find((d) => versionLike.test(d.name) && d.before !== "—" && d.after !== "—");
  const expressions = (e: Exchange) => e.checks.map((c) => c.expression);
  const lost = expressions(a).filter((c) => !expressions(b).includes(c));
  const gained = expressions(b).filter((c) => !expressions(a).includes(c));
  const checks = answered ? Array.from({ length: Math.max(lost.length, gained.length) }, (_, i) => ({ name: "Check", before: lost[i] ?? "—", after: gained[i] ?? "—" })) : [];
  const body = answered ? differences(data.response, field, "Body") : [];
  const left = headers.length - worth.length;
  const hidden = Math.max(0, body.length - mostLines) + Math.max(0, sent.length - mostLines) + left;
  const [title, meaning] = reading(data, sent, version, checks.length > 0);
  const said = (e: Exchange) => (e.outcome === "blocked" ? "not sent" : e.outcome === "no_response" ? noAnswer(e) : result(e, true));
  const text = `argon: "${b.why}" (${b.method} ${target(b.url)}) ${b.outcome === "passed" ? `failed in #${a.id} and worked in #${b.id}` : `worked in #${a.id} and broke in #${b.id}: ${verdictText(b)}`}. ${title} ${meaning} Run "argon diff ${a.id} ${b.id}" for all that differs, and "argon show ${b.id}" for the request.`;

  const row = (d: Difference, i: number, className?: string, colours?: boolean) => (
    <div key={`${d.name} ${i}`} className={className ? `difference ${className}` : "difference"}>
      <span>{d.name}</span>
      <code className={colours ? tones[a.outcome] : undefined}>
        <Safe text={d.before} />
      </code>
      <i aria-hidden="true" />
      <code className={colours ? tones[b.outcome] : undefined}>
        <Safe text={d.after} />
      </code>
    </div>
  );
  const side = (e: Exchange, words: string) => (
    <h2>
      {words}
      <Link to={`/request/${e.id}`}>#{e.id}</Link>
    </h2>
  );
  return (
    <>
      <div className="sides">
        {side(a, a.outcome === "passed" ? "Last time it worked" : "Last time it failed")}
        {side(b, b.outcome === "passed" ? "First time it worked" : "First time it broke")}
        {sent.length === 0 ? (
          <section className="both">
            <h3>Sent</h3>
            {detail.request_body.hash ? <BodyText body={detail.request_body} /> : <pre>{`${b.method} ${target(b.url)}`}</pre>}
            <strong>
              <Icon name="pass" size={18} />
              the same in both
            </strong>
          </section>
        ) : (
          <section className="both">
            <h3>Sent</h3>
            {sent.slice(0, mostLines).map((d, i) => row(d, i))}
          </section>
        )}
        {checks.slice(0, mostLines).map((d, i) => row(d, i))}
        {worth.map((d, i) => row(d, i, d === version ? "telling" : undefined))}
        {said(a) !== said(b) && row({ name: "Answer", before: said(a), after: said(b) }, 0, undefined, true)}
        {body.slice(0, mostLines).map((d, i) => row(d, i, undefined, true))}
        <p>
          <Link to={`/compare/${a.id}/${b.id}`} className="go">
            {hidden > 0 ? `${plural(hidden, "more difference")}` : "Everything side by side"}
            <Icon name="chevron" />
          </Link>
        </p>
      </div>
      <div className="room" />
      <footer className="reading">
        <p>
          <strong>{title}</strong>
          <span>{meaning}</span>
        </p>
        <HandOver text={text} note="both tries and what changed" />
      </footer>
    </>
  );
}

/** When there is no other side: it always worked, or never did. */
function Alone({ id, passed }: { id: number; passed: boolean }) {
  const { data: e, error } = useApi<Detail>(`/api/exchanges/${id}`);
  if (!e) return <Notice title={error.message} />;
  return (
    <>
      <div className="sides single">
        <h2>
          The first time
          <Link to={`/request/${id}`}>#{id}</Link>
        </h2>
        <section className="both">
          <h3>Sent</h3>
          {e.request_body.hash ? <BodyText body={e.request_body} /> : <pre>{`${e.method} ${target(e.url)}`}</pre>}
        </section>
        <section className="both">
          <h3>Answered</h3>
          <p className={tones[e.outcome]}>{passed ? result(e, true) : verdictText(e)}</p>
          {e.error && <p>{e.error}</p>}
          <BodyText body={e.response_body} />
        </section>
      </div>
      <div className="room" />
      <footer className="reading">
        <p>
          <strong>{passed ? "It has always worked." : "It never worked."}</strong>
          <span>{passed ? "There is no turning point to show." : "So there is nothing to compare it with. The request itself may be wrong."}</span>
        </p>
        {!passed && <HandOver text={`argon: "${e.why}" (${e.method} ${target(e.url)}) never worked: ${verdictText(e)}. Run "argon show ${id}" for what was sent and what came back.`} note="the request and its answer" />}
      </footer>
    </>
  );
}
