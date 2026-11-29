/** Keep normalization and ID exclusions aligned with gotoquill/labels.py. */
export const MAX_LABEL_WORDS = 8;
export const isRtlText = (text: string): boolean => /[\u0590-\u06ff]/u.test(text);
export function normalizeLabel(text: string): string {
  return text.normalize('NFKC').replace(/[\u0000\u0591-\u05c7]/gu, '')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')
    .replace(/[׳’]/gu, "'").replace(/[״“”]/gu, '"')
    .replace(/[:：]/gu, " ")
    .replace(/[ךםןףץ]/gu, c => ({ך:'כ',ם:'מ',ן:'נ',ף:'פ',ץ:'צ'}[c]!))
    .replace(/(^|[^א-ת])([א-ת](?:\s+[א-ת]){2,})(?=$|[^א-ת])/gu, (_, lead, letters) => lead + letters.replace(/\s/g, ''))
    .toLowerCase().replace(/\s+/gu, ' ').trim().replace(/^[\s:：._\u2013\u2014*-]+|[\s:：._\u2013\u2014*-]+$/gu, '');
}
export function labelVariants(text: string): string[] {
  const s = normalizeLabel(text);
  return [s, [...s].reverse().join(''), s.split(' ').map(w => [...w].reverse().join('')).join(' '), s.split(' ').reverse().join(' ')];
}
export function isIdLabel(text: string): boolean {
  return labelVariants(text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')).some(s =>
    /(?:^|[^a-zא-ת])(?:ו?ת[.\s'"/]*ז|ו?תעודת\s+זהות|ו?מספר\s+זהות|ו?מס['.]?\s+(?:זהות|ת[.\s'"/]*ז)|id(?:\s*(?:number|no))?|national\s+id|passport\s*(?:no|number)|teudat\s+zehut|tz)(?=$|[^a-zא-ת])/u.test(s));
}
export function isDateLabel(text: string): boolean {
  if (isIdLabel(text)) return false;
  return labelVariants(text).some(s => s.split(/\s+/).length <= MAX_LABEL_WORDS &&
    ( /^(date|dated|fecha|datum|data)$/i.test(s) || /(?:^|[\s/:])תאריכ(?:$|[\s/:])/u.test(s) ));
}
export function isSignatureLabel(text: string): boolean {
  if (isDateLabel(text)) return false;
  return labelVariants(text).some(s => {
    if (s.split(/\s+/).length > MAX_LABEL_WORDS) return false;
    if (/(?:^|\s)(signature|sign\s*here|signatory|firma|unterschrift|assinatura)(?:$|\s)/i.test(s)) return true;
    return /(?:^|[\s/:])ו?חתימ(?:ה|ת|ות)(?:$|[\s/:])/u.test(s) ||
      /(?:^|[\s/:])חתומ\/ה(?:$|[\s/:])/u.test(s) ||
      (/(?:^|[\s/:])(?:חתומ|חתמו|חתמי)(?:$|[\s/:])/u.test(s) && /(?:^|\s)כאנ(?:$|\s)/u.test(s));
  });
}
export function isNameLabel(text: string): boolean {
  if (isIdLabel(text)) return false;
  return labelVariants(text).some(s => /^(name|full\s*name|print\s*name|nombre|nome|שמ|שמ מלא|שמ המבקש|שמ העובד|שמ פרטי ומשפחה)$/u.test(s));
}
export function isDateField(text: string): boolean {
  return !isIdLabel(text) && labelVariants(text).some(s => /date|תאריכ/u.test(s));
}
export function isSignatureField(text: string): boolean {
  return !isIdLabel(text) && !isDateField(text) && labelVariants(text).some(s => /sign|חתימ[הת]/u.test(s));
}

/** Repair visual Hebrew only when recognized words improve the interpretation. */
export function logicalLabel(text: string): string {
  const known = new Set(['חתימת','חתימה','הנישום','המבקש','המבוטח','פקיד','הפקיד','תאריך','לשימוש','המשרד']);
  return (text || '').replace(/[א-ת]+(?:[ \t]+[א-ת]+)*/gu, original => {
    const words = original.split(/\s+/), reverse = (w: string) => [...w].reverse().join('');
    const variants = [words, words.map(reverse), [...words].reverse(), [...words].reverse().map(reverse)];
    const score = (ws: string[]) => ws.filter(w => known.has(w)).length * 2 + Number(['חתימת','חתימה','לשימוש'].includes(ws[0]));
    const best = variants.reduce((a,b) => score(b) > score(a) ? b : a);
    return score(best) > score(words) ? best.join(' ') : original;
  });
}
export function roleHint(text: string): 'signer?' | 'official?' | 'unknown' {
  text = logicalLabel(text).toLowerCase();
  if (['פקיד','inspector','for office use','לשימוש המשרד','official','reviewer'].some(w => text.includes(w))) return 'official?';
  return ['חתימת הנישום','חתימת המבקש','signature of taxpayer','taxpayer','applicant','signer'].some(w => text.includes(w)) ? 'signer?' : 'unknown';
}
