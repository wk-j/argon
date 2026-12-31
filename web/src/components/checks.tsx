import type { Check } from "../lib/api";
import { plural } from "../lib/format";
import { inLine, nameOf, partsOf } from "../lib/verdict";
import { Icon } from "./icon";
import { Safe } from "./text";
import "./checks.css";

function Value({ children }: { children: string }) {
  return (
    <b>
      <Safe text={children} />
    </b>
  );
}

/** A predicate as words and a value: contains json. */
function Predicate({ text }: { text: string }) {
  const [, words, value] = /^((?:not )?\S+)\s*(.*)$/s.exec(text) ?? [];
  return value ? (
    <>
      {words} <Value>{value.replace(/^"([^"\\]*)"$/, "$1")}</Value>
    </>
  ) : (
    <Value>{text}</Value>
  );
}

/** What came of a check, for the right column. */
function Found({ check: c }: { check: Check }) {
  if (c.kind === "capture") {
    const { name, filters } = nameOf(c.expected);
    return (
      <>
        from {name} {filters}{" "}
        <span className={c.passed ? undefined : "got"}>
          {!c.passed && "got "}
          <Value>{inLine(c.actual, 60)}</Value>
        </span>
      </>
    );
  }
  const { predicate } = partsOf(c);
  if (!c.passed)
    return (
      <>
        expected {predicate ? <Predicate text={predicate} /> : <Value>{inLine(c.expected, 120)}</Value>}{" "}
        <span className="got">
          got <Value>{inLine(c.actual, 120)}</Value>
        </span>
      </>
    );
  if (!predicate) return <Value>{inLine(c.expected, 120)}</Value>;
  // That a text contains another says enough, and so does that something is not there. Otherwise a short value is told: 125 > 100.
  const enough = /^(not )?(contains|includes|startsWith|endsWith|matches)\b|^not exists$/.test(predicate) || c.actual.includes("\n") || c.actual.length > 40;
  if (enough) return <Predicate text={predicate} />;
  return (
    <>
      <Value>{c.actual || '""'}</Value> {predicate}
    </>
  );
}

/** What was looked at on the left, its value on the right. The check as it was written is in the title. */
export function Checks({ checks, marked }: { checks: Check[]; marked?: boolean }) {
  return (
    <ul>
      {checks.map((c, i) => {
        const tone = c.passed ? "pass" : "fail";
        const long = c.expected.length + c.actual.length > 30; // too much to stand beside a name
        const { name, filters } = c.kind === "capture" ? { name: c.expression, filters: "" } : nameOf(partsOf(c).query);
        return (
          <li key={i} className={c.passed ? "check" : long ? "check fail long" : "check fail"} title={c.kind === "capture" ? `${c.expression}: ${c.expected}` : c.expression}>
            {marked && <Icon name={tone} />}
            <code>
              <Safe text={name} />
              {filters && (
                <span>
                  {" "}
                  <Safe text={filters} />
                </span>
              )}
            </code>
            <code className="found">
              <Found check={c} />
            </code>
          </li>
        );
      })}
    </ul>
  );
}

/** Failed checks in full, and the rest as a count that opens. */
export function CheckSummary({ checks, open }: { checks: Check[]; open?: boolean }) {
  if (checks.length === 0) return null;
  const failed = checks.filter((c) => !c.passed);
  const passed = checks.filter((c) => c.passed);
  const captured = passed.filter((c) => c.kind === "capture").length;
  const asserted = passed.length - captured;
  return (
    <div className="checks">
      {failed.length > 0 && <Checks checks={failed} marked />}
      {passed.length === 1 ? (
        <Checks checks={passed} marked />
      ) : (
        passed.length > 1 && (
          <details open={open}>
            <summary>
              <Icon name="pass" />
              {[asserted && `${plural(asserted, failed.length ? "other check" : "check")} passed`, captured && `${plural(captured, "value")} captured`].filter(Boolean).join(", ")}
              <Icon name="chevron" />
            </summary>
            <Checks checks={passed} />
          </details>
        )
      )}
    </div>
  );
}
