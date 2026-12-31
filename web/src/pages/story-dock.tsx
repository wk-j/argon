import { Face, Faces } from "../components/face";
import { Foot } from "../components/foot";
import { AllWell, HandOver } from "../components/hand-over";
import { Why } from "../components/text";
import { Beads, Thread, Threads } from "../components/threads";
import { openForAgent, whatToDo } from "../lib/agent";
import type { Session, Used } from "../lib/api";
import { count, plural, resourceName, tones } from "../lib/format";
import { useMeasure } from "../lib/hooks";
import type { Branch } from "./story";
import "./story-dock.css";

interface DockProps {
  project: string;
  session?: Session;
  used: Used[];
  total: number;
  open: Branch[];
  fixed: number;
  x: number;
  laneX: (lane: number) => number;
}

/** How many open lines have a row of their own. */
const dockRows = 3;

/** Where the lines end: those still open at the button for the agent, and otherwise all is well. */
export function Dock({ project, session, used, total, open, fixed, x, laneX }: DockProps) {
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
${open.map(({ item: { latest, exchange } }) => openForAgent(latest ?? exchange)).join("\n")}
${whatToDo}`;

  return (
    <Foot className="dock" ref={box}>
      <Threads>
        {/* On a phone the end is right below the line. */}
        {open.length === 0 && place.rows[0] && <Thread tone="running" d={end.from < x ? `M${x} -26V${end.y}` : turn(x, end.from, place.rows[0].y)} />}
        {[...rows, ...(rest.length ? [undefined] : [])].map((t, i, all) => {
          const row = place.rows[i];
          if (!row) return null;
          const { from, to, y } = row;
          const start = to + 14;
          const into = end.y + (i - (all.length - 1) / 2) * 16;
          const room = end.from - 56 - start;
          const beads = Math.min((t?.item.tries ?? 0) + 1, Math.floor(room / 13));
          return (
            <g key={t?.item.line ?? "rest"} className={tones[(t ?? rest.at(-1)!).item.exchange.outcome]}>
              {(t ? [t] : rest).map((r) => (
                <Thread key={r.item.line} tone={tones[r.item.exchange.outcome]} d={turn(laneX(r.lane), from - 6, y)} />
              ))}
              {room > 20 && (
                <>
                  <Thread d={`M${start} ${y}H${end.from - 56}C${end.from - 24} ${y} ${end.from - 26} ${into} ${end.from + 6} ${into}`} />
                  {t && <Beads x={start + 10} y={y} count={beads} gap={13} />}
                </>
              )}
            </g>
          );
        })}
      </Threads>
      {open.length > 0 ? (
        <>
          <ul>
            {rows.map(({ item: { exchange: e, tries = 0 } }) => (
              <li key={e.id} title={tries ? `Tried ${count(tries + 1)} times` : undefined}>
                <Face project={project} resource={e.resource} outcome={e.outcome} size={34} />
                <Why to={`/turn/${e.id}`}>{e.why}</Why>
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
          <AllWell note={[plural(total, "request"), fixed > 0 && `${count(fixed)} fixed on the way`].filter(Boolean).join(", ")} />
        </>
      )}
    </Foot>
  );
}
