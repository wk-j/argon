import { Fragment } from "react";
import { BodyText, HeaderList } from "../components/body";
import { CheckSummary } from "../components/checks";
import { CopyForAgent } from "../components/copy";
import { Face } from "../components/face";
import { Link } from "../components/link";
import { Failure } from "../components/notice";
import { Actions, ListAndPage, PageHead, Part } from "../components/page";
import { ResultPill } from "../components/pill";
import { Row } from "../components/row";
import { RequestLine, Safe, Why } from "../components/text";
import { Block, Problem, Well } from "../components/well";
import { forAgent } from "../lib/agent";
import type { Exchange } from "../lib/api";
import { bytes, dateTime, duration, result, tones } from "../lib/format";
import { pageSize } from "../lib/history";
import { useApi, useExchange } from "../lib/hooks";
import { comparePath, neighbour, turned } from "../lib/tries";

/** One request: what was sent, what came back, and the others of its session beside it. */
export function RequestPage({ id }: { id: number }) {
  const { data: e, error } = useExchange(id);
  const { data: siblings } = useApi<{ exchanges: Exchange[] }>(e ? `/api/exchanges?session=${e.session_id}&limit=${pageSize}` : null);
  if (!e) return <Failure error={error} />;
  const other = neighbour(e);
  const failed = e.checks.filter((c) => !c.passed).length;
  return (
    <ListAndPage
      label="Requests in this session"
      list={siblings?.exchanges.map((x) => (
        <Row
          key={x.id}
          to={`/request/${x.id}`}
          current={x.id === id ? "page" : undefined}
          face={<Face project={x.project} resource={x.resource} outcome={x.outcome} size={28} />}
          name={x.why}
          why
          side={result(x)}
          tone={tones[x.outcome]}
          sub={<RequestLine of={x} />}
        />
      ))}
    >
      <Fragment key={id}>
        <PageHead tools={<CopyForAgent text={forAgent(e)} />}>
          <Why as="h1">{e.why}</Why>
          <p className="target">
            <ResultPill exchange={e} />
            <RequestLine of={e} full />
          </p>
          <p>{[`#${e.id}`, dateTime(e.created_at), e.state === "blocked" ? "" : duration(e.duration_ms), e.env, e.agent, e.machine].filter(Boolean).join("  ·  ")}</p>
        </PageHead>
        {(e.error || e.redirect_from || e.replay_of) && (
          <Part>
            {e.error && <Problem tone={tones[e.outcome]}>{e.error}</Problem>}
            {e.redirect_from && (
              <p>
                Sent after a redirect from <Link to={`/request/${e.redirect_from}`}>#{e.redirect_from}</Link>.
              </p>
            )}
            {e.replay_of && (
              <p>
                Repeats <Link to={`/request/${e.replay_of}`}>#{e.replay_of}</Link>.
              </p>
            )}
          </Part>
        )}
        {e.checks.length > 0 && (
          <Part title="Checks" side={failed && e.checks.length > 1 ? `${failed} of ${e.checks.length} failed` : undefined}>
            <Block>
              <CheckSummary checks={e.checks} open />
            </Block>
          </Part>
        )}
        <Part title="Request" side={e.request_body.hash ? bytes(e.request_body.size) : undefined}>
          <Well>
            <HeaderList headers={e.request_headers ?? []} />
            <BodyText body={e.request_body} empty="No body" />
          </Well>
        </Part>
        {e.status !== undefined && (
          <Part title="Response" side={bytes(e.response_body.size)}>
            <Well>
              <HeaderList headers={e.response_headers ?? []} />
              <BodyText body={e.response_body} empty="Empty body" />
            </Well>
          </Part>
        )}
        {e.hurl && (
          <Part title="As a Hurl file" folds>
            <Well>
              <pre>
                <Safe text={e.hurl} />
              </pre>
            </Well>
          </Part>
        )}
        {(other || turned(e)) && (
          <Part>
            <Actions>
              {turned(e) && (
                <Link className="button" to={`/turn/${id}`}>
                  Where it turned
                </Link>
              )}
              {other && (
                <Link className="button" to={comparePath(e, other)}>
                  Compare with {other.id > e.id ? "the next try" : "the try before"}, {result(other)}
                </Link>
              )}
            </Actions>
          </Part>
        )}
      </Fragment>
    </ListAndPage>
  );
}
