import type { ReactNode } from "react";
import { Faces } from "../components/face";
import { Link } from "../components/link";
import { Notice } from "../components/notice";
import type { Session } from "../lib/api";
import { inWords } from "../lib/endpoints";
import { lately, plural, projectPath, stillOpen, tally } from "../lib/format";
import { usedBy } from "../lib/history";
import { useNow } from "../lib/hooks";
import "./projects.css";

/** The projects to choose from. Nothing of what is in them is shown here. */
export function Projects({ sessions, query, install }: { sessions: Session[]; query: string; install: ReactNode }) {
  const now = useNow(30_000);
  const projects = new Map<string, Session[]>(); // latest used first, as the sessions are
  for (const s of sessions) {
    const list = projects.get(s.project);
    if (list) list.push(s);
    else projects.set(s.project, [s]);
  }
  if (projects.size === 0) return <Notice title={`Nothing matches “${query}”`} />;
  return (
    <nav className="projects" aria-label="Projects">
      <header>
        <h1>Projects</h1>
        {install}
      </header>
      <ul>
        {[...projects].map(([name, list]) => {
          const all = { ...tally(list), last_at: list[0]!.last_at };
          const words = inWords(`${name}, ${plural(list.length, "session")}`, all);
          const open = stillOpen(list);
          return (
            <li key={name}>
              <Link to={projectPath(name)} className="project" aria-label={words} title={words}>
                <strong>{name}</strong>
                {open && <strong className="fail">{open}</strong>}
                <span>
                  {lately(all.last_at, now)}
                  {"  ·  "}
                  {plural(all.total, "request")}
                </span>
                <Faces project={name} of={usedBy(list)} most={5} size={30} />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
