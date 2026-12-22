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
