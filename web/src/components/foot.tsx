import type { CSSProperties, ReactNode, Ref } from "react";
import { classes } from "../lib/classes";
import "./foot.css";

/** The foot of a page. It stays in view, and what scrolls behind it fades. */
export const Foot = ({ ref, className, children }: { ref?: Ref<HTMLElement>; className?: string; children: ReactNode }) => (
  <>
    <div className="room" />
    <footer className={classes("foot", className)} ref={ref}>
      {children}
    </footer>
  </>
);

/** The foot of a page whose lines go down at its right edge. They are seen down to its button, which is right below them. */
export const RailFoot = ({ fromEdge, children }: { fromEdge: number; children: ReactNode }) => (
  <footer className="rail-foot" style={{ "--from-edge": `${fromEdge}px` } as CSSProperties}>
    {children}
  </footer>
);
