/**
 * A credential's expiry as a validation answer carries it (`data.metadata.expiresAt`), read for the
 * validation caches. An ISO 8601 date-time with a zone (`Z` or an offset), also with a space for the
 * `T` and an offset of `+00` or `+0000`, as a database may write it, is that instant. A value that
 * names a time but no zone is read as the EARLIEST instant it can mean, so a cached answer never
 * outlives the credential in any zone (every zone's offset is within 14 hours of UTC; UTC+14 is the
 * first to reach a given wall-clock time): a time without a zone is that time in UTC minus 14 hours,
 * a date without a time is its UTC midnight minus 14 hours. Anything else (an empty string, garbage,
 * a number, an object) is read like no expiry, so a format surprise does not switch the cache off for
 * every request.
 */
const HOUR_MS = 3_600_000;
const ZONE_SPAN_MS = 14 * HOUR_MS;
const ZONED = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}(?::?\d{2})?)$/i;
const ZONELESS = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** `+00` and `+0100` as `+00:00` and `+01:00`. */
function offset(zone: string): string {
  if (zone.toUpperCase() === 'Z') return 'Z';
  const digits = zone.slice(1).replace(':', '');
  return `${zone[0]}${digits.slice(0, 2)}:${digits.slice(2, 4) || '00'}`;
}

/** The expiry in ms since the epoch, or null when the answer names none that can be relied on (see above). */
export function readCredentialExpiry(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const zoned = ZONED.exec(text);
  if (zoned) {
    const ms = Date.parse(`${zoned[1]}T${zoned[2]}${offset(zoned[3])}`);
    return Number.isFinite(ms) ? ms : null;
  }
  let earliest = NaN;
  if (DATE_ONLY.test(text)) earliest = Date.parse(`${text}T00:00:00Z`) - ZONE_SPAN_MS;
  const zoneless = ZONELESS.exec(text);
  if (zoneless) earliest = Date.parse(`${zoneless[1]}T${zoneless[2]}Z`) - ZONE_SPAN_MS;
  return Number.isFinite(earliest) ? earliest : null;
}
