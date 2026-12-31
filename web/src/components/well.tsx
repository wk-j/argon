import type { ReactNode } from "react";
import { classes } from "../lib/classes";
import type { Tone } from "../lib/format";
import "./well.css";

/** What was sent or came back, set into the page. */
export const Well = ({ title, children }: { title?: string; children: ReactNode }) => (
  <div className="well">
    {title && <h3>{title}</h3>}
    {children}
  </div>
);

/** What went wrong, what was checked, sent and received, and where to go from there, as one shape. */
export const Block = ({ children }: { children: ReactNode }) => <div className="block">{children}</div>;

/** What argon, or the server, says went wrong. */
export const Problem = ({ tone, children }: { tone?: Tone; children: ReactNode }) => (
  <p className={classes("problem", tone)} role={tone ? undefined : "alert"}>
    {children}
  </p>
);
