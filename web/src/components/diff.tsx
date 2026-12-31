import type { Line } from "../lib/api";
import { Pair, Part } from "./page";
import { Safe } from "./text";
import "./diff.css";
import "./well.css";

/** What differs between two texts. What is the same in both is folded, and what neither has is left out. */
export function Diff({ lines, title }: { lines: Line[]; title: string }) {
  if (lines.length === 0) return null;
  if (lines.every((l) => l.op === " "))
    return (
      <Part title={`${title}, same in both`} folds>
        <pre className="well">{lines.map((l) => l.text).join("\n")}</pre>
      </Part>
    );
  const side = (op: "-" | "+") => (
    <div className="diff">
      {lines
        .filter((l) => l.op === " " || l.op === op)
        .map((l, i) => (
          <div key={i} className={l.op === " " ? undefined : op === "-" ? "fail" : "pass"}>
            <span>{l.op === "-" ? "−" : l.op}</span>
            <Safe text={l.text} />
          </div>
        ))}
    </div>
  );
  return (
    <Part title={title}>
      <Pair>
        {side("-")}
        {side("+")}
      </Pair>
    </Part>
  );
}
