import { Press } from "./button";
import { useCopy } from "./copy";
import { Icon } from "./icon";
import { Caption } from "./text";
import "./hand-over.css";

/** The main thing to do on a page: copies what an agent needs to know. */
export function HandOver({ text, note }: { text: string; note: string }) {
  const [state, copy] = useCopy(text);
  return (
    <div className="hand-over">
      <Press icon={state === "Copied" ? "pass" : "copy"} aria-label="Hand to the agent" title="Copies what the agent needs to know" onClick={copy} />
      <Caption title={state === "Copied" ? "Copied for the agent" : state || "Hand to the agent"} note={note} live />
    </div>
  );
}

/** Where the button for the agent would be, when there is nothing for it to do. */
export function AllWell({ note }: { note: string }) {
  return (
    <div className="hand-over">
      <span className="press large calm">
        <Icon name="pass" size={36} />
      </span>
      <Caption title="Nothing is open" note={note} />
    </div>
  );
}
