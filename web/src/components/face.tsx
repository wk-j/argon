import { createContext, type ReactNode, useContext } from "react";
import type { Outcome, Session } from "../lib/api";
import { classes } from "../lib/classes";
import { resourceName, tones } from "../lib/format";
import type { LineTone } from "./threads";
import "./face.css";

/*
 * Each resource of a project has a creature, so it is known at a glance in every list. Its face says how the resource
 * did: awake when it answered as expected, upset when it did not, asleep when it gave no answer, looking up while it is
 * waited for, and looking away when argon did not send the request.
 */
type Mood = "well" | "upset" | "asleep" | "waiting" | "away";

const moods: Record<Outcome, Mood> = { passed: "well", sending: "waiting", failed: "upset", no_response: "asleep", blocked: "away" };
const ink = "#140f22";
const [hi, lo, ground] = ["var(--hi)", "var(--lo)", "var(--ground)"];

function Eyes({ left, right, y, size, mood }: { left: number; right: number; y: number; size: number; mood: Mood }) {
  if (mood === "asleep") return <path d={`M${left - 3.4} ${y}q3.4 3.6 6.8 0M${right - 3.4} ${y}q3.4 3.6 6.8 0`} fill="none" stroke={ink} strokeWidth="1.9" strokeLinecap="round" />;
  const aside = mood === "away" ? -1.6 : 0;
  const up = mood === "waiting" ? 1.5 : 0;
  return (
    <>
      {[left, right].map((x) => (
        <g key={x}>
          <circle cx={x + aside} cy={y - up} r={size} fill={ink} />
          <circle cx={x + aside * 1.6 + 1} cy={y - up * 1.6 - 1} r={size * 0.34} fill="#fff" />
        </g>
      ))}
      {mood === "upset" && (
        <path d={`M${left - 4} ${y - size - 1.6}l7.2-2.4M${right + 4} ${y - size - 1.6}l-7.2-2.4`} fill="none" stroke={ink} strokeWidth="2" strokeLinecap="round" />
      )}
    </>
  );
}

function Mouth({ x = 20, y, mood }: { x?: number; y: number; mood: Mood }) {
  if (mood === "asleep") return <circle cx={x} cy={y + 1.4} r="1.7" fill={ink} />;
  const flat = `M${x - 2.8} ${y + 1.4}h5.6`;
  const shape = { well: `M${x - 3.4} ${y}q3.4 3.8 6.8 0`, upset: `M${x - 3.4} ${y + 2.6}q3.4-4 6.8 0`, waiting: flat, away: flat }[mood];
  return <path d={shape} fill="none" stroke={ink} strokeWidth="1.8" strokeLinecap="round" />;
}

const kinds: Record<string, (mood: Mood) => ReactNode> = {
  owl: (mood) => (
    <>
      <ellipse cx="20" cy="24" rx="16" ry="16" fill={hi} />
      <path d="M4 12q8-4 16 3 8-7 16-3V4l-9 5H13L4 4z" fill={lo} />
      <circle cx="13" cy="20" r="7.4" fill="#fff" />
      <circle cx="27" cy="20" r="7.4" fill="#fff" />
      <Eyes left={13.6} right={26.4} y={20} size={3.4} mood={mood} />
      <path d="M20 23.4l3 4.2q-3 3-6 0z" fill="#ffc56b" />
      <path d="M13 32.5q3.5 3 7 0 3.5 3 7 0" fill="none" stroke={lo} strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  octopus: (mood) => (
    <>
      <path d="M7 40V20a13 13 0 0 1 26 0v20q-3.2-6-6.5 0-3.2-6-6.5 0-3.2-6-6.5 0-3.2-6-6.5 0z" fill={hi} />
      <circle cx="26.5" cy="11.5" r="2" fill="#fff" opacity=".5" />
      <Eyes left={14.6} right={25.4} y={20.5} size={3.2} mood={mood} />
      <Mouth y={25.5} mood={mood} />
      <circle cx="10.8" cy="25" r="1.8" fill={ground} opacity=".5" />
      <circle cx="29.2" cy="25" r="1.8" fill={ground} opacity=".5" />
    </>
  ),
  whale: (mood) => (
    <>
      <path d="M20 11V6M20 7q-5-4-7 0M20 7q5-4 7 0" fill="none" stroke="#dff0ff" strokeWidth="2" strokeLinecap="round" />
      <path d="M3 25a17 13.5 0 0 1 34 0v15H3z" fill={hi} />
      <path d="M5 30q15 8 30 0v12H5z" fill="#e9f5ff" />
      <path d="M12 35v5M17.3 36.3v4M22.7 36.3v4M28 35v5" stroke={hi} strokeWidth="1.5" />
      <Eyes left={11.5} right={28.5} y={23} size={2.9} mood={mood} />
      <Mouth y={26} mood={mood} />
    </>
  ),
  cat: (mood) => (
    <>
      <path d="M7 18V5l9 6zM33 18V5l-9 6z" fill={lo} />
      <path d="M9.5 14V9l4 3zM30.5 14V9l-4 3z" fill="#ffc2d6" />
      <ellipse cx="20" cy="24" rx="14.5" ry="13.5" fill={hi} />
      <path d="M20 11v5M15.6 11.8l1 4M24.4 11.8l-1 4" stroke={lo} strokeWidth="1.8" strokeLinecap="round" />
      <Eyes left={13.8} right={26.2} y={22} size={3.1} mood={mood} />
      <path d="M18.3 26h3.4L20 27.9z" fill="#ff9dbb" />
      <Mouth y={29} mood={mood} />
      <path d="M4 25l5 .8M4 29.5l5-.8M36 25l-5 .8M36 29.5l-5-.8" stroke="#e8fffb" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  rabbit: (mood) => (
    <>
      <path d="M10 5a3.8 3.8 0 0 1 7.6 0v14H10zM22.4 5a3.8 3.8 0 0 1 7.6 0v14h-7.6z" fill={hi} />
      <path d="M13.8 5.5v10M26.2 5.5v10" stroke={ground} strokeWidth="2.8" strokeLinecap="round" />
      <ellipse cx="20" cy="27" rx="13.5" ry="12" fill={hi} />
      <Eyes left={14.5} right={25.5} y={25} size={2.9} mood={mood} />
      <ellipse cx="20" cy="28.6" rx="1.9" ry="1.3" fill="#7a1f53" />
      <Mouth y={30.5} mood={mood} />
    </>
  ),
  elephant: (mood) => (
    <>
      <circle cx="7" cy="20" r="9.5" fill={lo} />
      <circle cx="33" cy="20" r="9.5" fill={lo} />
      <circle cx="7.5" cy="20" r="6" fill="#d9a3b4" opacity=".7" />
      <circle cx="32.5" cy="20" r="6" fill="#d9a3b4" opacity=".7" />
      <path d="M8 19a12 11 0 0 1 24 0q0 8-7.5 10v5a4.5 4.5 0 0 1-9 0v-5Q8 27 8 19z" fill={hi} />
      <path d="M16.5 31h7M16.5 34.2h7" stroke={ground} strokeWidth="1.3" />
      <Eyes left={14.5} right={25.5} y={19.5} size={2.8} mood={mood} />
    </>
  ),
  penguin: (mood) => (
    <>
      <path d="M4 40V20a16 16 0 0 1 32 0v20z" fill={lo} />
      <path d="M20 15q-9-6.5-11 4-1 8 2 21h18q3-13 2-21-2-10.5-11-4z" fill="#f4f6ff" />
      <Eyes left={14.8} right={25.2} y={20.5} size={2.9} mood={mood} />
      <path d="M16 25q4-2.8 8 0-1.5 4-4 4t-4-4z" fill="#ffb347" />
      <circle cx="11.8" cy="26" r="1.9" fill="#ffb3c4" opacity=".8" />
      <circle cx="28.2" cy="26" r="1.9" fill="#ffb3c4" opacity=".8" />
    </>
  ),
  bat: (mood) => (
    <>
      <path d="M8 16L9 3l8 7zM32 16L31 3l-8 7z" fill={lo} />
      <ellipse cx="20" cy="23" rx="13.5" ry="13" fill={hi} />
      <Eyes left={14.3} right={25.7} y={21.5} size={3.1} mood={mood} />
      <Mouth y={26.5} mood={mood} />
      <path d="M17.6 28.2l.9 2.4.9-2.2M22.4 28.2l-.9 2.4-.9-2.2" fill="#fff" />
    </>
  ),
};

const names = Object.keys(kinds);

/** Every face once. Face shows them by name. */
export function Creatures() {
  return (
    <svg width="0" height="0" className="creatures" aria-hidden="true">
      <defs>
        <clipPath id="face">
          <circle cx="20" cy="20" r="20" />
        </clipPath>
        {names.flatMap((name) =>
          (["well", "upset", "asleep", "waiting", "away"] as const).map((mood) => (
            <g id={`${name}-${mood}`} key={`${name}-${mood}`}>
              <circle cx="20" cy="20" r="20" fill={ground} />
              <g clipPath="url(#face)">{kinds[name]!(mood)}</g>
            </g>
          )),
        )}
      </defs>
    </svg>
  );
}

interface Creature {
  kind: number;
  colour: number;
}

type Cast = ReadonlyMap<string, Creature>;
export const CastContext = createContext<Cast>(new Map());
const keyOf = (project: string, resource: string) => `${project}\n${resource}`;

/** Where a name would like to be among the creatures, so that it seldom changes when older ones are forgotten. */
function wish(name: string) {
  let sum = 7;
  for (const c of name) sum = (sum * 31 + c.codePointAt(0)!) % 9973;
  return sum % names.length;
}

/** Gives each resource of each project a creature. The ninth and later ones come in other colours. */
export function castOf(sessions: Session[]): Cast {
  const cast = new Map<string, Creature>();
  const taken = new Map<string, Set<number>>();
  for (const s of [...sessions].sort((a, b) => a.id - b.id)) {
    let used = taken.get(s.project);
    if (!used) taken.set(s.project, (used = new Set()));
    for (const { name } of s.resources) {
      const key = keyOf(s.project, name);
      if (cast.has(key)) continue;
      const round = Math.floor(used.size / names.length);
      let kind = wish(name);
      while (used.has(round * names.length + kind)) kind = (kind + 1) % names.length;
      used.add(round * names.length + kind);
      cast.set(key, { kind, colour: (kind + round * 3) % names.length });
    }
  }
  return cast;
}

interface FaceProps {
  project: string;
  resource: string;
  outcome?: Outcome;
  size: number;
  /** A ring in the colour of the outcome, or in the one that is named. */
  ringed?: boolean | LineTone;
}

/** The creature of a resource. Its face shows how the resource did. */
export function Face({ project, resource, outcome = "passed", size, ringed }: FaceProps) {
  const kind = wish(resource);
  const creature = useContext(CastContext).get(keyOf(project, resource)) ?? { kind, colour: kind };
  // Clear of the face and its ring, up and to the right. There is less room beside a face than above it.
  const clear = (ringed ? 20 + 220 / size : 20) + 2.8;
  return (
    <svg className={classes("face", `coat-${creature.colour}`, ringed && `ringed ${ringed === true ? tones[outcome] : ringed}`)} width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <title>{resourceName(resource)}</title>
      <circle className={ringed ? "ring" : "rim"} cx="20" cy="20" r={ringed ? 20 + 170 / size : 20} />
      <use href={`#${names[creature.kind]}-${moods[outcome]}`} />
      {moods[outcome] === "asleep" && <path className="zzz" transform={`translate(${20 + clear * 0.574} ${20 - clear * 0.819}) scale(${Math.min(1, 50 / size)})`} d="M0-6h5.6L0 0h5.6M8-12.2h3.6L8-8.200h3.600" />}
    </svg>
  );
}

/** Several of them, overlapping. Those with something open come first. */
export function Faces({ project, of, most, size = 22 }: { project: string; of: { name: string; open?: Outcome | "" }[]; most: number; size?: number }) {
  const shown = [...of].sort((a, b) => Number(!a.open) - Number(!b.open)).slice(0, most);
  return (
    <span className="faces">
      {of.length > most && <small>+{of.length - most}</small>}
      {shown.map((r) => (
        <Face key={r.name} project={project} resource={r.name} outcome={r.open || "passed"} size={size} />
      ))}
    </span>
  );
}
