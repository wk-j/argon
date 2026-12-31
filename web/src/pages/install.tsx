import { Command } from "../components/command";
import { Notice } from "../components/notice";
import type { Info } from "../lib/api";
import "./install.css";

const sample = `argon send GET http://localhost:8080/health \\
  --session "first look" --why "is the API up?" --expect 200`;

/** How to get the CLI from this server and give it to agents. */
export function InstallPage({ info, first }: { info?: Info; first?: boolean }) {
  return (
    <section className="install">
      <Notice title={first ? "No requests yet" : "Install the argon CLI"}>
        <p>{first ? "Requests appear here as your coding agents send them." : "Coding agents send requests with it, and they appear here."}</p>
        {info?.install && (
          <>
            <h3>On each machine where an agent works</h3>
            <Command>{info.install}</Command>
          </>
        )}
        <h3>Teach your agents to use it, once</h3>
        <Command>argon skill setup</Command>
        <h3>Send one yourself, in a project that has an argon.toml</h3>
        <Command>{sample}</Command>
        {info?.install && (
          <>
            <h3>Later, get the version this server has</h3>
            <Command>argon update</Command>
            <p>
              The server has argon {info.version}
              {info.user && ` and knows you as ${info.user}`}.
            </p>
          </>
        )}
      </Notice>
    </section>
  );
}
