import type { ReactNode } from "react";
import type { Exchange } from "../lib/api";
import { result, type Tone, tones } from "../lib/format";
import { Icon } from "./icon";
import "./pill.css";

/** A word on something, such as Fixed, with an icon and in a colour that say the same. */
export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`pill ${tone}`}>
      <Icon name={tone} size={12} />
      {children}
    </span>
  );
}

export const ResultPill = ({ exchange }: { exchange: Exchange }) => <Pill tone={tones[exchange.outcome]}>{result(exchange, true)}</Pill>;

/** A name that is only worth a mention, such as an environment. */
export const Tag = ({ children }: { children: ReactNode }) => <span className="tag">{children}</span>;
