import { useContext, useState } from "react";
import { Face } from "../components/face";
import { FilterField } from "../components/field";
import { Icon } from "../components/icon";
import { Link } from "../components/link";
import { Safe } from "../components/text";
import { Trend } from "../components/trend";
import type { Endpoint } from "../lib/api";
import { classes } from "../lib/classes";
import { byResource, type Counts, inWords, nameOf, sum, worst } from "../lib/endpoints";
import { count } from "../lib/format";
import { Shown } from "../lib/hooks";

/** How the requests of a row went. */
function Cells({ counts }: { counts: Counts }) {
  return (
    <>
      <Trend parts={counts.trend} />
      <span>{count(counts.total)}</span>
      <strong className="fail">{counts.failed > 0 && count(counts.failed)}</strong>
    </>
  );
}

/** With this many endpoints or fewer, all of them are in view and there is nothing to filter. */
const few = 20;

/** Everything a session or project sent requests to, a resource at a time. */
export function EndpointList({ project, list, picked, searching }: { project: string; list: Endpoint[]; picked?: Endpoint; searching: boolean }) {
  const { path } = useContext(Shown);
  const [text, setText] = useState("");
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const wanted = text.trim().toLowerCase();
  const shown = list.filter((e) => nameOf(e).toLowerCase().includes(wanted));
  const openAtFirst = searching || !!wanted || list.length <= few;
  const all = sum(list);
  const about = (words: string) => ({ "aria-label": words, title: words });

  const row = (e: Endpoint, inside: boolean) => (
    <li key={nameOf(e)}>
      <Link
        to={`?endpoint=${encodeURIComponent(nameOf(e))}`}
        className={classes("joined endpoint", inside && "inside")}
        aria-current={e === picked ? "true" : undefined}
        {...about(inWords(nameOf(e), e))}
      >
        <code>
          {!inside && <Face project={project} resource={e.resource} outcome={worst(e)} size={22} />}
          <span>{e.method}</span>
          <span className="route">
            <bdi>
              <Safe text={e.route} />
            </bdi>
          </span>
        </code>
        <Cells counts={e} />
      </Link>
    </li>
  );
  return (
    <nav className="endpoints" aria-label="Endpoints">
      <div className="endpoint titles">
        {list.length > few ? (
          <FilterField
            label="Filter endpoints"
            placeholder={`Filter ${count(list.length)} endpoints`}
            value={text}
            onChange={(value) => {
              setText(value);
              setChoices({}); // a match must not stay folded away
            }}
          />
        ) : (
          <span />
        )}
        <span className="trend" />
        <span aria-hidden="true">Requests</span>
        <span aria-hidden="true">{all.failed > 0 && "Failed"}</span>
      </div>
      <ul className="rows list">
        {list.length > 1 && (
          <li>
            <Link to={`${path}?view=endpoints`} className="joined endpoint" aria-current={picked ? undefined : "true"} {...about(inWords("All endpoints", all))}>
              <span className="all">All endpoints</span>
              <Cells counts={all} />
            </Link>
          </li>
        )}
        {byResource(shown).map(({ name, endpoints, counts }) => {
          if (endpoints.length === 1) return row(endpoints[0]!, false);
          const open = choices[name] ?? (openAtFirst || (!!picked && endpoints.includes(picked)));
          return (
            <li key={name}>
              <button
                type="button"
                className="joined endpoint"
                aria-expanded={open}
                {...about(inWords(`${name}, ${endpoints.length} endpoints`, counts))}
                onClick={() => setChoices({ ...choices, [name]: !open })}
              >
                <span className="resource-name">
                  <Face project={project} resource={name} outcome={worst(counts)} size={22} />
                  <Icon name="chevron" />
                  <code>
                    <Safe text={name} />
                  </code>
                </span>
                <Cells counts={counts} />
              </button>
              {open && <ul>{endpoints.map((e) => row(e, true))}</ul>}
            </li>
          );
        })}
        {shown.length === 0 && <li className="none">No endpoint matches</li>}
      </ul>
    </nav>
  );
}
