import type { Span } from "./activity.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// First and last moment of any span.
export function boundsOf(spans: Span[]): Span | undefined {
  if (spans.length === 0) {
    return undefined;
  }
  return spans.reduce<Span>(
    ([from, to], span) => [Math.min(from, span[0]), Math.max(to, span[1])],
    spans[0]!,
  );
}

export function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

function clock(at: number): string {
  const date = new Date(at);
  const hour = date.getHours();
  const minute = date.getMinutes();
  const minutes = minute ? `:${String(minute).padStart(2, "0")}` : "";
  return `${hour % 12 || 12}${minutes}${hour < 12 ? "am" : "pm"}`;
}

// Local time. Windows longer than a day show days, and dates past a week.
export function formatRange(from: number, to: number, windowMs: number, labelled: boolean): string {
  const weekday = (at: number): string => WEEKDAYS[new Date(at).getDay()]!;
  if (windowMs > DAY_MS) {
    const day = (at: number): string =>
      windowMs > 7 * DAY_MS
        ? `${MONTHS[new Date(at).getMonth()]} ${new Date(at).getDate()}`
        : weekday(at);
    return sameDay(from, to) ? day(from) : `${day(from)} - ${day(to)}`;
  }
  const start = clock(from);
  const end = clock(to);
  if (!sameDay(from, to)) {
    return `${weekday(from)} ${start} - ${weekday(to)} ${end}`;
  }
  const range = start === end ? start : `${start}-${end}`;
  return labelled ? `${weekday(from)} ${range}` : range;
}
