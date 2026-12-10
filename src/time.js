// Time helpers. All timestamps are whole seconds; we work in epoch seconds.
// Dhaka is a fixed UTC+6 (no DST), so "Dhaka clock" = epoch + 6h.
const DHAKA_OFFSET = 6 * 3600;

/** Parse YYYY-MM-DDTHH:MM:SS+HH:MM strictly. Returns epoch seconds or null. */
export function parseTs(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-])(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const [Y, Mo, D, h, mi, se] = m.slice(1, 7).map(Number);
  const oh = Number(m[8]);
  const om = Number(m[9]);
  if (Mo < 1 || Mo > 12 || D < 1 || h > 23 || mi > 59 || se > 59 || oh > 23 || om > 59) return null;
  const ms = Date.UTC(Y, Mo - 1, D, h, mi, se);
  const d = new Date(ms);
  // reject impossible calendar dates such as 2026-02-31
  if (d.getUTCFullYear() !== Y || d.getUTCMonth() !== Mo - 1 || d.getUTCDate() !== D) return null;
  const off = (oh * 3600 + om * 60) * (m[7] === '-' ? -1 : 1);
  return ms / 1000 - off;
}

/** Parse YYYY-MM-DD. Returns days since 1970-01-01 or null. */
export function parseDateDays(s) {
  if (typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [Y, Mo, D] = m.slice(1).map(Number);
  const ms = Date.UTC(Y, Mo - 1, D);
  const d = new Date(ms);
  if (d.getUTCFullYear() !== Y || d.getUTCMonth() !== Mo - 1 || d.getUTCDate() !== D) return null;
  return ms / 86400000;
}

const mod = (a, n) => ((a % n) + n) % n;

/** Hour (0-23) shown on a Dhaka clock at epoch t. */
export function dhakaHour(t) {
  return Math.floor(mod(t + DHAKA_OFFSET, 86400) / 3600);
}

/** Calendar day number (days since epoch) on a Dhaka calendar. */
export function dhakaDay(t) {
  return Math.floor((t + DHAKA_OFFSET) / 86400);
}

/** Unique id of the Dhaka clock-hour containing t (for hold capacity). */
export function dhakaHourKey(t) {
  return Math.floor((t + DHAKA_OFFSET) / 3600);
}
