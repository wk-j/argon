import { Command, Notice } from "@wk-j/helium";
import type { Info } from "../lib/api";

const sample = `argon send GET http://localhost:8080/health \\
  --session "first look" --why "is the API up?" --expect 200`;

/** How to get the CLI from this server and give it to agents. */
export const InstallPage = ({ info, first }: { info?: Info; first?: boolean }) => (
  <Notice title={first ? "No requests yet" : "Install the Argon CLI"}>
    <p>{first ? "Requests appear here as your coding agents send them." : "Coding agents send requests with it, and they appear here."}</p>
    {info?.install && <Command title="On each machine where an agent works" language="sh">{info.install}</Command>}
    <Command title="Teach your agents to use it, once" language="sh">argon skill setup</Command>
    <Command title="Send one yourself, in a project that has an argon.toml" language="sh">{sample}</Command>
    {info?.install && (
      <>
        <Command title="Later, get the version this server has" language="sh">argon update</Command>
        <p>
          The server has Argon {info.version}
          {info.user && ` and knows you as ${info.user}`}.
        </p>
      </>
    )}
  </Notice>
);
