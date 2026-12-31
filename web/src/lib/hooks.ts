import { createContext, startTransition, use, useContext, useEffect, useLayoutEffect, useReducer, useRef, useState, useTransition } from "react";
import { ApiError, type Detail, get, watch } from "./api";

export type Connection = "connecting" | "live" | "offline";

export function useLive(): { connection: Connection; denied?: ApiError } {
  const [denied, setDenied] = useState<ApiError>();
  const [connection, setConnection] = useState<Connection>("connecting");
  useEffect(() => {
    let stop = new AbortController();
    let retry: number | undefined;
    let pending: number | undefined;
    const changed = () => {
      // A burst of requests causes one reload, not one each.
      pending ??= window.setTimeout(() => {
        pending = undefined;
        reload();
      }, 150);
    };
    const connect = async () => {
      const { signal } = stop;
      try {
        await watch(
          changed,
          () => {
            setConnection("live");
            changed(); // catch up on what happened while disconnected
          },
          signal,
        );
        if (!signal.aborted) setConnection("offline");
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          setDenied(error);
          return;
        }
        setConnection("offline");
      }
      if (!signal.aborted) retry = window.setTimeout(connect, 1500);
    };
    const close = () => {
      stop.abort();
      clearTimeout(retry);
      clearTimeout(pending);
      pending = undefined;
    };
    // A page that the browser keeps to go back to must let go of its connection: over HTTP/1 a server gets only six.
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      stop = new AbortController();
      void connect();
    };
    void connect();
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", onShow);
    return () => {
      close();
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);
  return { connection, denied };
}

type Loaded<T> = { data: T; error?: Error } | { data?: undefined; error: Error };

/** What the server answered for one path. */
class Answer {
  loaded?: Loaded<unknown>;
  loading?: Promise<void>;
  /** Settles when there is a first answer, good or bad. */
  readonly first: Promise<void>;
  /** The history changed since it was asked for. */
  stale = false;
  /** Shows a newer answer, for each component that uses this one. */
  readonly users = new Set<() => void>();

  constructor(readonly path: string) {
    this.load();
    this.first = this.loading!;
  }

  load() {
    // One at a time. What changes during a load is loaded after it.
    this.stale = !!this.loading;
    if (this.loading) return;
    this.loading = get<unknown>(this.path)
      .then(
        (data) => ({ data }),
        (error: Error) => ({ data: this.loaded?.data, error }),
      )
      .then((loaded) => {
        this.loaded = loaded;
        this.loading = undefined;
        Object.assign(this.first, { status: "fulfilled", value: undefined }); // React goes by this, and does not wait then
        for (const show of this.users) show();
        if (this.stale && this.users.size > 0) this.load();
      });
  }
}

const answers = new Map<string, Answer>();
const spare = 50; // answers kept for pages that are not shown

/** Asks for a path before a component needs the answer. */
export function ask(path: string): Answer {
  let answer = answers.get(path);
  if (!answer) answers.set(path, (answer = new Answer(path)));
  return answer;
}

function reload() {
  for (const answer of answers.values()) {
    if (answer.users.size > 0) answer.load();
    else answer.stale = true;
  }
}

/** Drops what the next page must not start with, and the oldest of what is not in use. */
function tidy() {
  let kept = 0;
  for (const answer of [...answers.values()].reverse())
    if (answer.users.size === 0 && (answer.stale || answer.loaded?.error || ++kept > spare)) answers.delete(answer.path);
}

/**
 * Loads path and keeps it current. The component waits for the first answer, so an update that leads to another path
 * must be a transition: what was shown then stays until the answer is there.
 */
export function useApi<T>(path: string): Loaded<T>;
export function useApi<T>(path: string | null): Loaded<T> | { data?: undefined; error?: undefined };
export function useApi(path: string | null) {
  const answer = path === null ? undefined : ask(path);
  // Also when the answer is there: React renders a component that waited once more, and must find the same calls in it.
  if (answer) use(answer.first);
  const loaded = answer?.loaded;
  const [, count] = useReducer((n: number) => n + 1, 0);
  // Before anything else can happen: an effect would wait until the page has faded in, and tidy() could come first.
  useLayoutEffect(() => {
    if (!answer) return;
    const show = () => startTransition(() => count());
    answers.set(answer.path, answer);
    answer.users.add(show);
    if (answer.loaded !== loaded) show(); // it came between rendering and now
    if (answer.stale) answer.load();
    return () => {
      answer.users.delete(show);
    };
  }, [answer]);
  return loaded ?? {};
}

/** A request with all that is known of it. */
export const useExchange = (id: number) => useApi<Detail>(`/api/exchanges/${id}`);

/** The address of a page. */
export interface Place {
  path: string;
  search: string;
  /** Tells the entries of the browser's history apart. */
  key: number;
}

/** The page that is shown. The browser's address is changed when a page appears, not when it is asked for. */
export const Shown = createContext<Place>({ path: "/", search: "", key: 0 });

// The browser would scroll the old page while the new one loads.
history.scrollRestoration = "manual";

const scrolledKey = "argon-scrolled";

/** How far down each entry of the history was. */
const scrolled = new Map<number, number>(JSON.parse(sessionStorage.getItem(scrolledKey) ?? "[]"));

let shown = 0;
let leftAt = 0;

/** Where the browser is. */
function here(): Place {
  if (!history.state) history.replaceState({ key: Math.random() }, "");
  return { path: location.pathname, search: location.search, key: history.state.key };
}

let go: (to: Place) => void = () => {};

export function navigate(to: string) {
  const { pathname, search } = new URL(to, location.href);
  go({ path: pathname, search, key: Math.random() });
}

/**
 * Opens links without loading the app again. Modified clicks keep their usual meaning. This is not left to React: a
 * link clicked just as React replaces it has lost its handler, and the browser would follow it.
 */
export function followLinks() {
  document.addEventListener("click", (event) => {
    const fade = document.activeViewTransition;
    if (fade && !(event.target as Element).closest(".app")) {
      // A page takes no clicks while it fades in, so this one ends that, and then goes where it was meant to.
      fade.skipTransition();
      void fade.finished.then(() =>
        document.elementFromPoint(event.clientX, event.clientY)?.closest("a, button, label, summary")?.dispatchEvent(new MouseEvent("click", event)),
      );
      return;
    }
    const link = (event.target as Element).closest("a");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(link.href);
  });
}

/** The page to show, whether another one is loading, and whether this one is only now taking the place of another. */
export function usePlace(): { place: Place; pending: boolean; arriving: boolean } {
  const [place, setPlace] = useState(here);
  const [arrived, setArrived] = useState(place);
  const [pending, start] = useTransition();
  useEffect(() => setArrived(place), [place]);
  useEffect(() => {
    go = (to) => {
      leftAt = window.scrollY;
      scrolled.set(shown, leftAt);
      tidy();
      start(() => setPlace(to));
    };
    // Later, because React renders at once what changes during this event, and would show that it is loading.
    const onPop = () => setTimeout(() => go(here()));
    // For when the page is loaded again
    const onHide = () => sessionStorage.setItem(scrolledKey, JSON.stringify([...scrolled.set(shown, window.scrollY)]));
    window.addEventListener("popstate", onPop);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("pagehide", onHide);
    };
  }, []);
  return { place, pending, arriving: place !== arrived };
}

/** Makes the browser's address and scroll position those of the page, as it appears. */
export function useArrival(place: Place) {
  useLayoutEffect(() => {
    if (history.state?.key !== place.key) history.pushState({ key: place.key }, "", place.path + place.search);
    shown = place.key;
    const y = scrolled.get(place.key) ?? 0;
    document.documentElement.style.setProperty("--left-at", `${y - leftAt}px`);
    window.scrollTo(0, y);
  }, [place]);
}

export const useSearch = () => new URLSearchParams(useContext(Shown).search);

/**
 * Measures an element before the page is painted, and again when it or a child changes its size. For lines between
 * things that are laid out by the browser.
 */
export function useMeasure<E extends Element, M>(measure: (element: E) => M, empty: M, deps: unknown[]) {
  const ref = useRef<E>(null);
  const [value, setValue] = useState(empty);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const run = () => {
      const now = measure(element);
      setValue((before) => (JSON.stringify(before) === JSON.stringify(now) ? before : now));
    };
    run();
    const observer = new ResizeObserver(run);
    for (const e of [element, ...element.children]) observer.observe(e);
    return () => observer.disconnect();
  }, deps);
  return [ref, value] as const;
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
