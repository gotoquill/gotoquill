export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const;
export type DateFormat = typeof DATE_FORMATS[number];
export function dateFormat(value: unknown, fallback: DateFormat = 'DD/MM/YYYY'): DateFormat {
  if (value === undefined || value === null) return fallback;
  if (!DATE_FORMATS.includes(value as DateFormat)) throw new Error('Invalid date_format');
  return value as DateFormat;
}
export function formatDate(iso: string, format: DateFormat = 'DD/MM/YYYY'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error('Invalid signing date');
  const d = new Date(iso + 'T12:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== iso || +iso.slice(0, 4) < 2000 || +iso.slice(0, 4) > 2100) throw new Error('Invalid signing date');
  const [y, m, day] = iso.split('-');
  return format === 'YYYY-MM-DD' ? iso : format === 'MM/DD/YYYY' ? `${m}/${day}/${y}` : `${day}/${m}/${y}`;
}
/** The authenticated UI sends its calendar date, separately from its UTC timestamp. */
export function signingDate(input: Record<string, unknown>, requesterFormat?: string) {
  const format = dateFormat(input.date_format, dateFormat(requesterFormat,
    String(input.signer_locale || '').toLowerCase() === 'en-us' ? 'MM/DD/YYYY' : 'DD/MM/YYYY'));
  const timestamp = new Date(String(input.client_timestamp || new Date().toISOString()));
  if (!Number.isFinite(timestamp.getTime())) throw new Error('Invalid signing timestamp');
  let iso: string;
  if (input.signing_date !== undefined) {
    if (typeof input.signing_date !== 'string') throw new Error('Invalid signing date');
    iso = input.signing_date;
  } else if (input.signer_timezone) {
    const parts = new Intl.DateTimeFormat('en-GB', {timeZone: String(input.signer_timezone), year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(timestamp);
    const part = (type: string) => parts.find(p => p.type === type)!.value;
    iso = `${part('year')}-${part('month')}-${part('day')}`;
  } else iso = timestamp.toISOString().slice(0, 10);
  const text = formatDate(iso, format);
  // All real timezones lie within one calendar day of UTC.
  if (Math.abs(Date.parse(iso + 'T12:00:00Z') - timestamp.getTime()) > 36 * 3600000) throw new Error('Signing date does not match signing timestamp');
  return {dateIso: iso, dateFormat: format, text};
}
