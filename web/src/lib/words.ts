import { count, dayMonth, minute, sameDay } from "./format";

const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "long" });
export const small = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const words = (n: number) => small[n] ?? count(n);
export const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${words(n)} times`);
export const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** Coupons break, but healthz breaks. */
export const does = (name: string, many: string, one: string) => (/[^s]s$/.test(name) ? many : one);

/** When something was, as people say it. */
export const when = (at: number) => (sameDay(at, Date.now()) ? `today, ${minute(at)}` : Date.now() - at < 6 * 24 * 3600_000 ? `${weekday.format(at)}, ${minute(at)}` : `${dayMonth.format(at)}, ${minute(at)}`);
