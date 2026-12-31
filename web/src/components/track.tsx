import type { CSSProperties } from "react";
import { duration, span } from "../lib/format";
import { useRun } from "../lib/motion";
import "./track.css";

/**
 * The time that a request may take, as a line that it walks since a moment, or did until another. It is amber from when it
 * usually is answered. In something with a tone it has that of what became of it.
 */
export function Track({ since, usual, limit, until, width }: { since: number; usual?: number; limit: number; until?: number; width: number }) {
  const walked = useRun<HTMLSpanElement>(() => [{ clipPath: "inset(-10px 100% -10px 0)" }, { clipPath: "inset(-10px 0 -10px 0)" }], limit, since, until, [limit]);
  const walker = useRun<HTMLSpanElement>(() => [{ transform: "translateX(0)" }, { transform: `translateX(${width}px)` }], limit, since, until, [limit, width]);
  const notch = usual ? Math.min(1, usual / limit) * width : undefined;
  const last = `gives up at ${span(limit)}`;
  return (
    <span className="track">
      <span ref={walked} style={{ "--notch": `${notch ?? width}px` } as CSSProperties} />
      {notch !== undefined && <i style={{ left: notch }} />}
      <span ref={walker} />
      {notch !== undefined && <small style={notch < width * 0.4 ? { left: Math.max(0, notch - 34) } : { right: Math.min(width - notch, width) + 8 }}>usually {duration(usual!)}</small>}
      {(notch === undefined || notch < width * 0.4) && <small style={{ right: 0 }}>{last}</small>}
    </span>
  );
}
