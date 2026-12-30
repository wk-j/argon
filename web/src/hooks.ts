import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, get, watch } from "./api";

export type Connection = "connecting" | "live" | "offline";

/** Counts writes to the history. Everything shown is loaded again when it grows. */
export const Version = createContext(0);

export function useLive(): { version: number; connection: Connection; denied?: ApiError } {
  const [version, setVersion] = useState(0);
  const [denied, setDenied] = useState<ApiError>();
  const [connection, setConnection] = useState<Connection>("connecting");
  useEffect(() => {
    const stop = new AbortController();
    let retry: number | undefined;
    let pending: number | undefined;
    const bump = () => {
      // A burst of requests causes one reload, not one each.
      pending ??= window.setTimeout(() => {
        pending = undefined;
        setVersion((v) => v + 1);
      }, 150);
    };
    const connect = async () => {
      try {
        await watch(
          bump,
          () => {
            setConnection("live");
            bump(); // catch up on what happened while disconnected
          },
          stop.signal,
        );
        if (!stop.signal.aborted) setConnection("offline");
      } catch (error) {
        if (stop.signal.aborted) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          setDenied(error);
          return;
        }
        setConnection("offline");
      }
      if (!stop.signal.aborted) retry = window.setTimeout(connect, 1500);
    };
    void connect();
    return () => {
      stop.abort();
      clearTimeout(retry);
      clearTimeout(pending);
    };
  }, []);
  return { version, connection, denied };
}

interface Loaded<T> {
  path: string;
  data?: T;
  error?: Error;
}

/** Loads path and keeps it current. Old data stays while the same path reloads. */
export function useApi<T>(path: string | null): { data?: T; error?: Error } {
  const version = useContext(Version);
  const [state, setState] = useState<Loaded<T>>();
  useEffect(() => {
    if (path === null) return;
    const stop = new AbortController();
    get<T>(path, stop.signal).then(
      (data) => setState({ path, data }),
      (error: Error) => {
        if (!stop.signal.aborted) setState((old) => ({ path, data: old?.path === path ? old.data : undefined, error }));
      },
    );
    return () => stop.abort();
  }, [path, version]);
  return state && state.path === path ? state : {};
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

export function navigate(to: string) {
  history.pushState(null, "", to);
  window.scrollTo(0, 0);
  for (const listener of listeners) listener();
}

export function usePath() {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

/** The current time, updated every ms milliseconds. */
export function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

/** Keeps the end of the page in view while key changes, if it was in view. */
export function useFollow(key: unknown) {
  const atEnd = useRef(false);
  useEffect(() => {
    const onScroll = () => {
      const page = document.documentElement;
      atEnd.current = window.scrollY > 0 && page.scrollHeight - window.scrollY - window.innerHeight < 80;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    if (atEnd.current) window.scrollTo(0, document.documentElement.scrollHeight);
  }, [key]);
}
