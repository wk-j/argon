import { CheckSummary } from "../components/checks";
import { CopyForAgent } from "../components/copy";
import { Diff } from "../components/diff";
import { Face } from "../components/face";
import { Link } from "../components/link";
import { Failure } from "../components/notice";
import { ListAndPage, PageHead, Pair, Part } from "../components/page";
import { Pill, ResultPill } from "../components/pill";
import { Row } from "../components/row";
import { RequestLine, Why } from "../components/text";
import { Block, Problem } from "../components/well";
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
      list={detail?.tries.map((t) => (
        <Row
          key={t.id}
          to={t.id === b ? `/request/${b}` : comparePath(t, { id: b })}
          current={t.id === a || t.id === b ? "true" : undefined}
          face={<Face project={data.b.project} resource={data.b.resource} outcome={t.outcome} size={28} />}
          name={`#${t.id}`}
          side={result(t)}
          tone={tones[t.outcome]}
          sub={dateTime(t.created_at)}
        />
      ))}
    >
      <PageHead tools={<CopyForAgent text={`Compare argon requests #${a} and #${b}. Run: argon diff ${a} ${b}`} />}>
        <h1 className="target">
          <RequestLine of={data.b} />
          {fixed && <Pill tone="pass">Fixed</Pill>}
          {broke && <Pill tone="fail">Broke</Pill>}
        </h1>
        <p>
          <Why>{data.b.why}</Why>
        </p>
      </PageHead>
      <Part>
        <Pair>
          {[data.a, data.b].map((e) => (
            <div key={e.id}>
              <h2 className="compared">
                <Link to={`/request/${e.id}`}>#{e.id}</Link>
                <span>{duration(e.duration_ms)}</span>
                <ResultPill exchange={e} />
              </h2>
              {e.error && <Problem tone={tones[e.outcome]}>{e.error}</Problem>}
              <Block>
                <CheckSummary checks={e.checks} />
              </Block>
            </div>
          ))}
        </Pair>
      </Part>
      <Diff title="Request body" lines={data.request} />
      <Diff title="Response headers" lines={data.headers} />
      <Diff title="Response body" lines={data.response} />
    </ListAndPage>
  );
}
