import { Cards, Cast, Faces, Notice, PageHead, SummaryCard } from "@wk-j/helium";
import type { ReactNode } from "react";
import type { Session } from "../lib/api";
import { inWords } from "../lib/endpoints";
import { lately, plural, projectPath, stillOpen, tally } from "../lib/format";
import { facesOf, namesOf, usedBy } from "../lib/history";
import { useNow } from "../lib/hooks";

interface ProjectsProps {
  all: Session[];
  /** Those with a match, when something is searched for. */
  shown: Session[];
  query: string;
  install: ReactNode;
}

/** The projects to choose from. Nothing of what is in them is shown here. */
export function Projects({ all, shown, query, install }: ProjectsProps) {
  const now = useNow(30_000);
  const projects = new Map<string, Session[]>(); // latest used first, as the sessions are
  for (const s of shown) {
    const list = projects.get(s.project);
    if (list) list.push(s);
    else projects.set(s.project, [s]);
  }
  if (projects.size === 0) return <Notice title={`Nothing matches “${query}”`} />;
  return (
    <>
      <PageHead title="Projects">{install}</PageHead>
      <Cards label="Projects">
        {[...projects].map(([name, list]) => {
          const counts = { ...tally(list), last_at: list[0]!.last_at };
          return (
            <Cast key={name} names={namesOf(all.filter((s) => s.project === name))}>
              <SummaryCard
                to={projectPath(name)}
                title={inWords(`${name}, ${plural(list.length, "session")}`, counts)}
                name={name}
                state={stillOpen(list) || undefined}
                tone="fail"
                sub={`${lately(counts.last_at, now)} · ${plural(counts.total, "request")}`}
                faces={<Faces of={facesOf(usedBy(list))} most={5} size={30} />}
              />
            </Cast>
          );
        })}
      </Cards>
    </>
  );
}
