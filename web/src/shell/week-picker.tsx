import { Icon } from "../components/icon";
import { Link } from "../components/link";
import { dayMonth } from "../lib/format";
import { dayOf, daysOf, moved, type Week } from "../lib/week";
import "./week-picker.css";

/** Goes from week to week, as far back as there are requests. */
export function WeekPicker({ path, week, since }: { path: string; week?: Week; since: number }) {
  if (!week) return <span className="week">since {dayMonth.format(since)}</span>;
  const to = (days: number) => {
    const until = moved(new Date(week.to), days - 1);
    return `${path}?view=report${until < moved(new Date(), 0) ? `&until=${dayOf(until)}` : ""}`;
  };
  const step = (days: number, label: string, there: boolean) =>
    there ? (
      <Link to={to(days)} aria-label={label} title={label}>
        <Icon name="chevron" />
      </Link>
    ) : (
      <span className="none-there">
        <Icon name="chevron" />
      </span>
    );
  return (
    <span className="week">
      {step(-7, "The week before", since < week.from)}
      <strong>{daysOf(week)}</strong>
      {step(7, "The week after", !week.current)}
    </span>
  );
}
