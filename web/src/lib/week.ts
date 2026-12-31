import { dayMonth } from "./format";

/** Seven days, and the days themselves in words. */
export interface Week {
  from: number;
  to: number;
  /** Its last day, as in the address. */
  until: string;
  current: boolean;
}

export const dayOf = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
export const moved = (at: Date, days: number) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);

/** The week that an address asks for. Without one it ends today. */
export function weekOf(search: string): Week {
  const today = moved(new Date(), 0);
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(new URLSearchParams(search).get("until") ?? "") ?? [];
  const asked = y ? new Date(Number(y), Number(m) - 1, Number(d)) : today;
  const last = asked < today ? asked : today;
  return { from: moved(last, -6).getTime(), to: moved(last, 1).getTime(), until: dayOf(last), current: last >= today };
}

export const daysOf = ({ from, to }: Week) => {
  const [a, b] = [new Date(from), moved(new Date(to), -1)];
  return `${a.getMonth() === b.getMonth() ? a.getDate() : dayMonth.format(a)} to ${dayMonth.format(b)}`;
};
