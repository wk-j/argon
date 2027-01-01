import { Notice } from "@wk-j/helium";

export const Failure = ({ error }: { error: Error }) => <Notice title={error.message === "not found" ? "This is no longer in the history" : error.message} />;
