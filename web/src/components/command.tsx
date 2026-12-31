import { CopyButton } from "./copy";
import "./command.css";

export function Command({ children }: { children: string }) {
  return (
    <div className="command">
      <pre className="well">{children}</pre>
      <CopyButton text={children}>Copy</CopyButton>
    </div>
  );
}
