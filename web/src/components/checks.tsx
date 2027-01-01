import { type Check as Shown, Checks } from "@wk-j/helium";
import type { Check } from "../lib/api";
import { plural } from "../lib/format";
import { inLine, nameOf, partsOf } from "../lib/verdict";
import { Safe } from "./text";

/** What a predicate says, without the quotes of Hurl: contains json. */
const said = (predicate: string) => predicate.replace(/^((?:not )?\S+\s+)"([^"\\]*)"$/, "$1$2");

/** What was looked at, and what came, without the syntax of Hurl. The check as it was written is in the title. */
function shown(c: Check): Shown {
  if (c.kind === "capture") {
    const { name, filters } = nameOf(c.expected);
    return { name: <Safe text={c.expression} />, detail: <Safe text={`from ${name} ${filters}`.trim()} />, passed: c.passed, got: <Safe text={inLine(c.actual, 60)} />, title: `${c.expression}: ${c.expected}` };
  }
  const { query, predicate } = partsOf(c);
  const { name, filters } = nameOf(query);
  const common = { name: <Safe text={name} />, detail: filters && <Safe text={filters} />, passed: c.passed, title: c.expression };
  if (!c.passed) return { ...common, expected: <Safe text={predicate ? said(predicate) : inLine(c.expected, 120)} />, got: <Safe text={inLine(c.actual, 120)} /> };
  if (!predicate) return { ...common, got: <Safe text={inLine(c.expected, 120)} /> };
  // That a text contains another says enough, and so does that something is not there. Otherwise a short value is told: 125 > 100.
  const enough = /^(not )?(contains|includes|startsWith|endsWith|matches)\b|^not exists$/.test(predicate) || c.actual.includes("\n") || c.actual.length > 40;
  return { ...common, got: <Safe text={enough ? said(predicate) : `${c.actual || '""'} ${predicate}`} /> };
}

/** Failed checks in full, and the rest as a count that opens. */
export function CheckSummary({ checks, open }: { checks: Check[]; open?: boolean }) {
  if (checks.length === 0) return null;
  const captured = checks.filter((c) => c.passed && c.kind === "capture").length;
  const label = (passed: number, others: boolean) =>
    [passed > captured && `${plural(passed - captured, others ? "other check" : "check")} passed`, captured && `${plural(captured, "value")} captured`].filter(Boolean).join(", ");
  return <Checks checks={checks.map(shown)} open={open} passedLabel={label} />;
}
