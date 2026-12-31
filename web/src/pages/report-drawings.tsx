import { Fragment, type ReactNode } from "react";
import { Face } from "../components/face";
import { Link } from "../components/link";
import { Beads, type LineTone, Thread } from "../components/threads";
import { HowOpen, OpenLine } from "../components/verdict";
import type { Again, Asked, LiveOpen, Outage, Slower } from "../lib/api";
import { count, duration, projectPath, resourceName, short, span, tones } from "../lib/format";
import { kinds } from "../lib/gaps";
import { times, when } from "../lib/words";

/** A drawing of a finding, and how high the lines leave it that lead on to the button, with their colour. */
export interface Drawing {
  content: ReactNode;
  exits: [y: number, tone: LineTone][];
}

/** Works, broken, works, and so on. */
export function course(x: Again, width: number): Drawing {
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
                <Thread d={`M${from} ${y}H${to}`} />
                <Beads x={from + 5} y={y} count={Math.max(1, Math.min(leg.count, Math.floor((to - from - (last ? 29 : 10)) / 15) + 1))} gap={15} r={5} />
                {!leg.passed && (
                  <text className={next ? "small" : undefined} x={next ? (from + to) / 2 : Math.min(from, width - 130)} y={down + 28} textAnchor={next ? "middle" : undefined}>
                    {next ? span(next.from - leg.from) : `since ${when(leg.from)}`}
                  </text>
                )}
              </g>
              {!last && (
                <g className={leg.passed ? "fail" : "pass"}>
                  <Thread d={`M${to} ${y}C${to + 14} ${y} ${to + 8} ${other} ${to + slope} ${other}`} />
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
export function slower(x: Slower, width: number): Drawing {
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
        <Thread tone="running" d={`M${left} ${before}H${at(fast) - turn}C${at(fast) - 4} ${before} ${at(fast) - turn + 4} ${after} ${at(fast)} ${after}`} />
        <Thread tone="quiet" d={`M${at(fast)} ${after}H${width}`} />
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
export function outage({ parts, open }: Outage, width: number, project: string): Drawing {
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
              <Thread tone="running" d={`M${left} ${y}H${x(p.at)}`} />
              <Thread tone={tones[p.outcome]} d={`M${x(p.at)} ${y}H${node - bend * 2.4}C${node - bend} ${y} ${node - bend} ${middle} ${node - 14} ${middle}`} />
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
        {open > 0 && <Thread tone="fail" d={`M${node} ${middle}H${width}`} />}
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

/** How high a row of what is still open is, and its line in it. */
const [openRow, openLine] = [58, 17];

/** What is still open, a row for each. */
export function stillOpen(list: LiveOpen[], more: number, project: string): Drawing {
  return {
    exits: list.map((o, i) => [i * openRow + openLine, tones[o.last.outcome]]),
    content: (
      <ul className="still-open">
        {list.map((question) => (
          <li key={question.broke.id} className={tones[question.last.outcome]}>
            <Face project={project} resource={question.last.resource} outcome={question.last.outcome} size={32} />
            <OpenLine to={`/turn/${question.broke.id}`} title={question.last.why} about={<HowOpen question={question} now={Date.now()} />} />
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

/** The kinds of question that a resource was asked, and those that it was not. */
export function gapsOf({ kinds: asked }: Asked, width: number): Drawing {
  const shown = asked.flatMap((k, i) => (k ? [{ ...k, name: kinds[i]![0].toLowerCase() }] : []));
  const y = 27;
  const step = (width - 92) / Math.max(1, shown.length - 1);
  const x = (i: number) => 42 + i * step;
  const tight = step < 80; // the names stand in two rows
  return {
    exits: [[y, "gap"]],
    content: (
      <svg width={width} height={tight ? 98 : 82} role="img" aria-label={shown.map((k) => `${k.name}: ${k.count || "nobody asked"}`).join(", ")}>
        <Thread tone="running" d={`M0 ${y}H${x(0)}`} />
        {shown.map((k, i) => {
          const next = shown[i + 1];
          const solid = next && k.count > 0 && next.count > 0;
          return <Thread key={k.name} tone={solid ? "running" : "gap"} d={`M${x(i)} ${y}H${next ? x(i + 1) : width}`} />;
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
