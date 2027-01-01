import { Face, Facts } from "@wk-j/helium";
import type { ReactNode } from "react";
import type { Exchange, Outcome } from "../lib/api";
import { tones } from "../lib/format";
import { Why } from "./text";
import "./question-head.css";

interface QuestionHeadProps {
  exchange: Exchange;
  /** Of its last try, when that is another. */
  outcome?: Outcome;
  as: "h1" | "h2";
  size: number;
  /** At the right. */
  beside?: ReactNode;
  children: ReactNode;
}

/** What a page, or a part of one, is about: the face of a request, its reason, and what else is known of it. */
export const QuestionHead = ({ exchange: e, outcome = e.outcome, as, size, beside, children }: QuestionHeadProps) => (
  <header className="question-head">
    <Face name={e.resource} tone={tones[outcome]} size={size} ringed />
    <div>
      <Why as={as}>{e.why}</Why>
      <Facts>{children}</Facts>
    </div>
    {beside}
  </header>
);
