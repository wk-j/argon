import { Block, Face, Lead, Link, ListAndPage, Pair, Pill, Problem, Row } from "@wk-j/helium";
import { CheckSummary } from "../components/checks";
import { CopyForAgent } from "../components/copy";
import { Differences } from "../components/diff";
import { Failure } from "../components/notice";
import { RequestLine, Why } from "../components/text";
import type { Comparison } from "../lib/api";
import { dateTime, duration, result, tones } from "../lib/format";
import { useApi, useExchange } from "../lib/hooks";
import { comparePath } from "../lib/tries";
import "./compare.css";

/** Two tries of a request beside each other, and all other tries to choose from. */
export function ComparePage({ a, b }: { a: number; b: number }) {
  const { data, error } = useApi<Comparison>(`/api/compare/${a}/${b}`);
  const { data: detail } = useExchange(b);
  if (!data) return <Failure error={error} />;
  const fixed = data.a.outcome === "failed" && data.b.outcome === "passed";
  const broke = data.a.outcome === "passed" && data.b.outcome === "failed";
  return (
    <ListAndPage
      label="Every try of this request"
      picked
      list={detail?.tries.map((t) => (
        <Row
          key={t.id}
          to={t.id === b ? `/request/${b}` : comparePath(t, { id: b })}
          current={t.id === a || t.id === b}
          face={<Face name={data.b.resource} tone={tones[t.outcome]} />}
          name={`#${t.id}`}
          sub={dateTime(t.created_at)}
          side={result(t)}
          tone={tones[t.outcome]}
        />
      ))}
    >
      <Lead
        title={
          <span className="compared-title">
            <RequestLine of={data.b} />
            {fixed && <Pill tone="pass">Fixed</Pill>}
            {broke && <Pill tone="fail">Broke</Pill>}
          </span>
        }
        actions={<CopyForAgent text={`Compare Argon requests #${a} and #${b}. Run: argon diff ${a} ${b}`} />}
      >
        <Why>{data.b.why}</Why>
      </Lead>
      <Pair>
        {[data.a, data.b].map((e) => (
          <div key={e.id}>
            <h2 className="compared">
              <Link to={`/request/${e.id}`}>#{e.id}</Link>
              <span>{duration(e.duration_ms)}</span>
              <Pill tone={tones[e.outcome]}>{result(e, true)}</Pill>
            </h2>
            <Block>
              {e.error && <Problem tone={tones[e.outcome]}>{e.error}</Problem>}
              <CheckSummary checks={e.checks} />
            </Block>
          </div>
        ))}
      </Pair>
      <Differences title="Request body" lines={data.request} />
      <Differences title="Response headers" lines={data.headers} />
      <Differences title="Response body" lines={data.response} />
    </ListAndPage>
  );
}
