import type { ReactNode } from "react";
import { classes } from "../lib/classes";
import type { Tone } from "../lib/format";
import "./threads.css";

/** The colour of a line is that of what it leads from. A gap has none, and is dotted. */
export type LineTone = Tone | "gap";

/** Lines between the things in the element it is in. They are measured, and drawn below or above them. */
export const Threads = ({ children }: { children: ReactNode }) => (
  <svg className="threads" aria-hidden="true">
    {children}
  </svg>
);

/** A line. With a halo it passes over what it crosses. Without a tone it has that of what it is in. */
export const Thread = ({ d, tone, halo, dotted }: { d: string; tone?: LineTone; halo?: boolean; dotted?: boolean }) => (
  <>
    {halo && <path className="halo" d={d} />}
    <path className={classes("thread", tone, dotted && "dotted")} d={d} />
  </>
);

/** Beads on a line, one for each try. */
export const Beads = ({ x, y, count, gap, r = 4.5 }: { x: number; y: number; count: number; gap: number; r?: number }) => (
  <>
    {Array.from({ length: count }, (_, i) => (
      <circle key={i} className="bead" cx={x + i * gap} cy={y} r={r} />
    ))}
  </>
);
