export interface TimeOfDay {
  hour: number;
  minute: number;
}

// Returns undefined for anything that is not clearly a time of day. A bare
// number is ambiguous, so it needs minutes or am/pm.
export function readTime(text: string): TimeOfDay | undefined {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(text.trim());
  if (!m || (m[2] === undefined && m[3] === undefined)) {
    return undefined;
  }
  let hour = Number(m[1]);
  const minute = Number(m[2] ?? 0);
  const half = m[3]?.toLowerCase();
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) {
    return undefined;
  }
  if (half) {
    hour = (hour % 12) + (half === "pm" ? 12 : 0);
  }
  return { hour, minute };
}

export interface Window {
  ms: number;
  label: string;
}

const HOUR_MS = 60 * 60 * 1000;
const MAX_DAYS = 30;
// "m" is a month, taken as 30 days.
const UNIT_HOURS: Record<string, number> = { h: 1, d: 24, w: 7 * 24, m: 30 * 24 };

export const DAY_WINDOW: Window = { ms: 24 * HOUR_MS, label: "24h" };

export function readWindow(text: string): Window | undefined {
  if (text.trim() === "") {
    return DAY_WINDOW;
  }
  const m = /^(\d+)\s*([hdwm])$/i.exec(text.trim());
  if (!m) {
    return undefined;
  }
  const count = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  const ms = count * UNIT_HOURS[unit]! * HOUR_MS;
  if (ms <= 0 || ms > MAX_DAYS * 24 * HOUR_MS) {
    return undefined;
  }
  return ms === DAY_WINDOW.ms ? DAY_WINDOW : { ms, label: `${count}${unit}` };
}
