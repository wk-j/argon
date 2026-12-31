import { Fragment } from "react";
import { useCopy } from "../components/copy";
import { Face } from "../components/face";
import { RailFoot } from "../components/foot";
import { AllWell, HandOver } from "../components/hand-over";
import { Icon } from "../components/icon";
import { ArrowLink, Link } from "../components/link";
import { Notice } from "../components/notice";
import { Caption } from "../components/text";
import { Thread, Threads } from "../components/threads";
import type { Asked } from "../lib/api";
import { count, plural, projectPath, resourceName, short } from "../lib/format";
import { firstMissing, gapTask, kinds, missing } from "../lib/gaps";
import { useApi, useMeasure } from "../lib/hooks";
import { railFrom, toRail } from "../lib/rails";
import { capital, words } from "../lib/words";
import "./gaps.css";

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
  const gaps = data.filter((a) => missing(a) > 0);
  const total = gaps.reduce((sum, a) => sum + missing(a), 0);
  const fromEdge = railFrom(place.width);
  const rail = place.width - fromEdge;
  const [first] = gaps;
  const only = first?.kinds.every((k, i) => i === 0 || !k?.count);
  return (
    <div className="report">
      <div className="gaps" ref={box}>
        <header>
          <ArrowLink to={`${projectPath(project)}?view=report`} back>Report</ArrowLink>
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
                    {k && (k.count ? <AskedBead kind={k} name={kinds[i]![0]} /> : <Hole resource={a.resource} kind={i} />)}
                  </span>
                ))}
                <small className={n ? "missing" : "pass"}>{n ? `${n} never asked` : "all asked"}</small>
              </li>
            );
          })}
        </ul>
        <Threads>
          {data.map((a, r) => {
            const row = place.rows[r];
            if (!row) return null;
            const cells = row.cells.flatMap((c, i) => (a.kinds[i] ? [{ ...c, count: a.kinds[i].count }] : []));
            const { y } = row.said;
            // Its line begins after the name, or below it when there is less room.
            const start = cells[0] && Math.max(Math.abs(row.name.y - cells[0].y) < 20 ? row.name.to + 12 : 18, cells[0].x - 62);
            return (
              <Fragment key={a.resource}>
                {cells[0] && <Thread tone={cells[0].count ? "running" : "gap"} d={`M${start} ${cells[0].y}H${cells[0].x}`} />}
                {cells.slice(1).map((c, i) => (
                  <Thread key={c.x} tone={c.count && cells[i]!.count ? "running" : "gap"} d={`M${cells[i]!.x} ${c.y}H${c.x}`} />
                ))}
                {missing(a) > 0 && <Thread tone="quiet" dotted d={toRail(row.said.to + 12, y, rail, y + 22)} />}
              </Fragment>
            );
          })}
          {gaps.length > 0 && place.rows[0] && <Thread tone="quiet" dotted d={`M${rail} ${place.rows[0].said.y + 22}V${place.height + 50}`} />}
        </Threads>
      </div>
      <RailFoot fromEdge={fromEdge}>
        {first ? (
          <>
            <Caption
              title={`Start with ${resourceName(first.resource)}: “${firstMissing(first)[0].toLowerCase()}”`}
              note={only ? `It has the most gaps: ${plural(first.requests, "request")}, and all were expected to work.` : "It has the most gaps."}
            />
            <HandOver text={`About the API of argon project "${project}".\n${gapTask(gaps)}`} note={`${plural(total, "gap")} to try`} />
          </>
        ) : (
          <AllWell note={plural(data.reduce((sum, a) => sum + a.requests, 0), "request")} />
        )}
      </RailFoot>
    </div>
  );
}

/** How often it was asked. It is larger when that was often, and leads to the latest. */
function AskedBead({ kind, name }: { kind: NonNullable<Asked["kinds"][number]>; name: string }) {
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
