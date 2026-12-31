import { IconButton } from "../components/button";
import type { Session } from "../lib/api";
import { plural, time } from "../lib/format";
import { atWork } from "../lib/history";
import { useNow } from "../lib/hooks";

/** The title of the live page: who is at work, and the button that makes it stand still. */
export function LiveHead({ sessions, pausedAt, onPause }: { sessions: Session[]; pausedAt?: number; onPause: (at?: number) => void }) {
  const now = useNow(5000);
  const agents = sessions.filter((s) => atWork(s, now)).length;
  return (
    <div className="head">
      <h1>{pausedAt ? `Paused at ${time(pausedAt)}` : agents ? `${plural(agents, "agent")} at work` : "No agent is at work"}</h1>
      {pausedAt ? (
        <IconButton icon="resume" label="Resume" size={16} onClick={() => onPause()} />
      ) : (
        <IconButton icon="pause" label="Pause" title="Stops this page. Requests are still sent and recorded." size={16} onClick={() => onPause(Date.now())} />
      )}
    </div>
  );
}
