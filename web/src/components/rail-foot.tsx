import type { CSSProperties, ReactNode } from "react";
import "./rail-foot.css";

/** The foot of a page whose lines go down at its right edge. They are seen down to its button, which is right below them. */
export const RailFoot = ({ fromEdge, children }: { fromEdge: number; children: ReactNode }) => (
  <footer className="rail-foot" style={{ "--from-edge": `${fromEdge}px` } as CSSProperties}>
    {children}
  </footer>
);
