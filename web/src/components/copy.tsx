import { CopyButton } from "@wk-j/helium";

/** Copies what points an agent at the request, or requests, that are shown. */
export const CopyForAgent = ({ text }: { text: string }) => <CopyButton text={text} label="Copy for agent" />;
