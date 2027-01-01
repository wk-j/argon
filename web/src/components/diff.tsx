import { Diff, Part, Printed } from "@wk-j/helium";
import type { Line } from "../lib/api";
import { Safe, SafeCode } from "./text";

/** What differs between two texts. What is the same in both is folded, and what neither has is left out. */
export function Differences({ lines, title }: { lines: Line[]; title: string }) {
  if (lines.length === 0) return null;
  if (lines.every((l) => l.op === " "))
    return (
      <Part title={`${title}, same in both`} folds>
        <Printed>
          <SafeCode text={lines.map((l) => l.text).join("\n")} />
        </Printed>
      </Part>
    );
  return (
    <Part title={title}>
      <Diff lines={lines.map(({ op, text }) => ({ op, text: <Safe text={text} /> }))} />
    </Part>
  );
}
