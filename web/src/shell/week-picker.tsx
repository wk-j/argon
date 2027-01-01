import { Pager } from "@wk-j/helium";
import { dayMonth } from "../lib/format";
import { dayOf, daysOf, moved, type Week } from "../lib/week";

/** Goes from week to week, as far back as there are requests. */
export function WeekPicker({ path, week, since }: { path: string; week?: Week; since: number }) {
  if (!week) return <span className="since">since {dayMonth.format(since)}</span>;
  const to = (days: number) => {
    const until = moved(new Date(week.to), days - 1);
    return `${path}?view=report${until < moved(new Date(), 0) ? `&until=${dayOf(until)}` : ""}`;
  };
  return (
    <Pager label="Weeks" previous={{ label: "The week before", to: since < week.from ? to(-7) : undefined }} next={{ label: "The week after", to: week.current ? undefined : to(7) }}>
      {daysOf(week)}
    </Pager>
  );
}
