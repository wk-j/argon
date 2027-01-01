import { IconButton } from "@wk-j/helium";
import type { Session } from "../lib/api";
import { plural, time } from "../lib/format";
import { atWork } from "../lib/history";
import { useNow } from "../lib/hooks";

/** The title of the live page: who is at work. */
export function LiveTitle({ sessions, pausedAt }: { sessions: Session[]; pausedAt?: number }) {
  const now = useNow(5000);
  const agents = sessions.filter((s) => atWork(s, now)).length;
  return pausedAt ? `Paused at ${time(pausedAt)}` : agents ? `${plural(agents, "agent")} at work` : "No agent is at work";
}

/** Makes the live page stand still. */
export const PauseButton = ({ pausedAt, onPause }: { pausedAt?: number; onPause: (at?: number) => void }) =>
  pausedAt ? (
    <IconButton icon="resume" label="Resume" size={16} onClick={() => onPause()} />
  ) : (
    <IconButton icon="pause" label="Pause" title="Stops this page. Requests are still sent and recorded." size={16} onClick={() => onPause(Date.now())} />
  );
