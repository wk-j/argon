import type { ReactNode } from "react";
import "./stats.css";

/** Numbers beside each other. */
export const Stats = ({ children }: { children: ReactNode }) => <dl className="stats">{children}</dl>;

/** A number, what it counts, and what to compare it with. */
export const Stat = ({ value, label, note }: { value: ReactNode; label: string; note: ReactNode }) => (
  <div>
    <dt>{label}</dt>
    <dd>{value}</dd>
    <dd>{note}</dd>
  </div>
);
