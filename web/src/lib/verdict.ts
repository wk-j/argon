import type { Check, Exchange } from "./api";
import { result } from "./format";

/** Why there was no answer, in a few words. */
export function noAnswer(e: Exchange) {
  const error = e.error ?? "";
  const within = /within (\d+)\s?s/.exec(error);
  if (within) return `no answer in ${within[1]} s`;
  if (e.state === "interrupted") return "Argon was stopped";
  if (error.includes("connection refused")) return "connection refused";
  if (error.includes("no such host")) return "host not found";
  return "no answer";
}

/** The first thing that was not as expected. The status needs no name. */
export function verdict(e: Exchange): { name?: string; expected?: string; got: string; more: number } {
  if (e.outcome === "blocked") return { got: "not sent", more: 0 };
  if (e.outcome === "no_response") return { got: noAnswer(e), more: 0 };
  const failed = e.checks.filter((c) => !c.passed);
  const c = failed[0];
  if (!c) return { got: result(e, true), more: 0 };
  const { predicate, query } = partsOf(c);
  const { name, filters } = c.kind === "capture" ? { name: c.expression, filters: "" } : nameOf(query);
  return {
    name: name === "status" ? undefined : `${name} ${filters}`.trim(),
    expected: inLine(predicate ?? c.expected, 60),
    got: inLine(c.actual, 60),
    more: failed.length - 1,
  };
}

export function verdictText(e: Exchange) {
  const { name, expected, got } = verdict(e);
  return [name, expected && `expected ${expected},`, e.outcome === "failed" ? `got ${got}` : got].filter(Boolean).join(" ");
}

/** What a query in Hurl looks at, without the syntax: jsonpath "$.items" count is items, then count. */
export function nameOf(query: string): { name: string; filters: string } {
  const [, kind, quoted, rest] = /^(jsonpath|header|cookie|variable) "((?:\\.|[^"\\])*)"(.*)$/s.exec(query) ?? [];
  if (quoted !== undefined) return { name: kind === "jsonpath" ? quoted.replace(/^\$\.?(?=.)/, "") : quoted, filters: rest!.trim() };
  const [name, ...filters] = query.split(" ");
  return { name: name!, filters: filters.join(" ") };
}

/** An expression is a query and a predicate. For == only the value is kept as what was expected. */
export function partsOf({ expression, expected }: Check): { query: string; predicate?: string } {
  const before = expression.slice(0, -expected.length - 1);
  if (expected && expression.endsWith(` ${expected}`) && !before.endsWith(" ==")) return { query: before, predicate: expected };
  return { query: /^((?:"(?:\\.|[^"\\])*"|[^"])*?)\s==\s/.exec(expression)?.[1] ?? expression };
}

/** A value in a list of checks. The whole of a long one is in the headers or the body. */
export const inLine = (text: string, length: number) => {
  const line = text.trim().replace(/\s+/g, " ") || '""';
  return line.length > length ? `${line.slice(0, length)}…` : line;
};

/** Whether what was asked for changed, and not what came back. */
export function relaxed(before: Exchange, after: Exchange) {
  const failed = before.checks.filter((c) => !c.passed);
  return before.outcome === "failed" && before.status === after.status && failed.length > 0 && failed.every((c) => !after.checks.some((d) => d.expression === c.expression));
}
