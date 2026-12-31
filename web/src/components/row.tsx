import type { ReactNode } from "react";
import { classes } from "../lib/classes";
import type { Tone } from "../lib/format";
import { Link } from "./link";
import "./row.css";

interface RowProps {
  to: string;
  /** "page" is the one that is open, "true" one of several that are. */
  current?: "page" | "true";
  title?: string;
  face?: ReactNode;
  name: ReactNode;
  /** The name is the reason for a request. */
  why?: boolean;
  /** At the right of the name. */
  side: ReactNode;
  tone: Tone;
  /** Below the name. */
  sub: ReactNode;
  /** Beside that. */
  children?: ReactNode;
}

/** A row in a list beside a page. The chosen one runs into what it opened. */
export const Row = ({ to, current, title, face, name, why, side, tone, sub, children }: RowProps) => (
  <li>
    <Link to={to} className={classes("joined", "row", face !== undefined && "with-face")} aria-current={current} title={title}>
      {face}
      <span className={classes("row-title", why && "why")}>{name}</span>
      <strong className={`row-side ${tone}`}>{side}</strong>
      <span className="row-sub">{sub}</span>
      {children}
    </Link>
  </li>
);
