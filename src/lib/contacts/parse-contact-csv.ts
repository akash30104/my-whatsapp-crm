/**
 * CSV parsing for the contacts import modal. Shared + unit-tested so
 * tag-column handling stays aligned with phone/name/email/company.
 */

export interface ParsedContactRow {
  phone: string;
  name?: string;
  email?: string;
  company?: string;
  /** Tag names from the optional `tags` column (comma/semicolon separated). */
  tagNames: string[];
}

/** Split a CSV cell into unique tag names (case-insensitive de-dupe). */
export function parseTagCell(value: string | undefined): string[] {
  if (!value?.trim()) return [];

  const seen = new Set<string>();
  const names: string[] = [];

  for (const part of value.split(/[,;]/)) {
    const name = part.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }

  return names;
}

export interface ParseContactCsvResult {
  rows: ParsedContactRow[];
  /**
   * True when the CSV header includes the required `phone` column.
   * `rows` is empty both when the column is missing and when the file
   * simply has no usable data rows; callers that need to tell those
   * apart (to pick the right error message) read this flag.
   */
  hasPhoneColumn: boolean;
  /** True when the CSV header includes a `tags` column. */
  hasTagsColumn: boolean;
  /** True when the CSV header includes a `company` column. */
  hasCompanyColumn: boolean;
}

// Header spellings people actually use in spreadsheets, compared after
// dropping case, spaces and punctuation ("Phone Number" → "phonenumber").
const PHONE_HEADERS = new Set([
  'phone', 'phonenumber', 'phoneno', 'phonenum', 'ph', 'mobile', 'mobileno',
  'mobilenumber', 'mobilenum', 'mob', 'cell', 'cellphone', 'cellnumber',
  'number', 'no', 'contact', 'contactno', 'contactnumber', 'whatsapp',
  'whatsappno', 'whatsappnumber', 'wanumber', 'tel', 'telephone', 'msisdn',
])
const NAME_HEADERS = new Set([
  'name', 'fullname', 'customername', 'contactname', 'clientname',
  'firstname', 'leadname', 'customer', 'client',
])

function headerKey(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** A cell that looks like a phone number: 7-15 digits, optional +. */
function looksLikePhone(value: string | undefined): boolean {
  const compact = (value ?? '').replace(/["'\s().-]/g, '')
  return /^\+?\d{7,15}$/.test(compact)
}

/**
 * Country code to assume for numbers written without one (no leading
 * `+`), from NEXT_PUBLIC_DEFAULT_COUNTRY_CODE (e.g. "91"). Unset keeps
 * the strict behaviour: such numbers are reported as invalid (#586).
 */
export function defaultCountryCode(): string {
  const raw = (process.env.NEXT_PUBLIC_DEFAULT_COUNTRY_CODE ?? '').replace(/\D/g, '')
  return raw.length >= 1 && raw.length <= 3 ? raw : ''
}

/**
 * Give a national-format number its country code, when one is set:
 * "98765 43210" / "098765 43210" → "+919876543210", and a number that
 * already starts with the code ("919876543210") just gets its "+".
 * Anything else is returned unchanged for the normal validation.
 */
export function applyDefaultCountryCode(phone: string, code = defaultCountryCode()): string {
  const trimmed = phone.trim()
  if (!code || !trimmed || trimmed.startsWith('+')) return trimmed
  let digits = trimmed.replace(/[\s().-]/g, '')
  if (!/^\d+$/.test(digits)) return trimmed
  if (digits.startsWith('00')) return `+${digits.slice(2)}`
  if (digits.length === 10 + code.length && digits.startsWith(code)) return `+${digits}`
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  if (digits.length === 10) return `+${code}${digits}`
  return trimmed
}

export function parseContactCsv(text: string): ParseContactCsvResult {
  // Excel's "CSV UTF-8" starts with a byte-order mark, which would make the
  // first header "\ufeffphone" and hide the phone column.
  const lines = text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (lines.length < 2) {
    return {
      rows: [],
      hasPhoneColumn: false,
      hasTagsColumn: false,
      hasCompanyColumn: false,
    };
  }

  const delimiter = detectDelimiter(lines[0]);
  const headers = parseCsvLine(lines[0], delimiter).map((h) =>
    h.trim().toLowerCase().replace(/["']/g, '')
  );
  const keys = headers.map(headerKey);

  let phoneIdx = headers.indexOf('phone');
  if (phoneIdx === -1) phoneIdx = keys.findIndex((k) => PHONE_HEADERS.has(k));
  let dataStart = 1;
  if (phoneIdx === -1) {
    // No recognisable header: use the column whose cells mostly look
    // like phone numbers. If the first line itself holds a number, the
    // file has no header row at all.
    const sample = lines.slice(0, 21).map((l) => parseCsvLine(l, delimiter));
    const width = Math.max(...sample.map((r) => r.length));
    let best = -1;
    let bestHits = 0;
    for (let c = 0; c < width; c++) {
      const hits = sample.slice(1).filter((r) => looksLikePhone(r[c])).length;
      if (hits > bestHits) {
        best = c;
        bestHits = hits;
      }
    }
    if (best >= 0 && bestHits >= Math.ceil((sample.length - 1) / 2)) {
      phoneIdx = best;
      if (looksLikePhone(sample[0][best])) dataStart = 0;
    }
  }
  if (phoneIdx === -1) {
    return {
      rows: [],
      hasPhoneColumn: false,
      hasTagsColumn: false,
      hasCompanyColumn: false,
    };
  }

  let nameIdx = headers.indexOf('name');
  if (nameIdx === -1) nameIdx = keys.findIndex((k) => NAME_HEADERS.has(k));
  let emailIdx = headers.indexOf('email');
  if (dataStart === 0) {
    // No header row: recognise the name and email columns by what's in them.
    const sample = lines.slice(0, 21).map((l) => parseCsvLine(l, delimiter));
    nameIdx = guessColumn(sample, phoneIdx, looksLikeName);
    emailIdx = guessColumn(sample, phoneIdx, looksLikeEmail);
  }
  const companyIdx = headers.indexOf('company');
  const tagsIdx = headers.indexOf('tags');

  const rows: ParsedContactRow[] = [];

  for (let i = dataStart; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    const values = parseCsvLine(line, delimiter);
    // A row with no usable phone is pushed through rather than dropped
    // here — dedupeByPhone (shared with the webhook/manual-form paths)
    // already treats an empty normalized key as invalid, and counting
    // it there means the import result can tell the user "N contacts
    // had no phone" instead of the row just vanishing with the total
    // row count silently short of what's actually in the file.
    const phone = applyDefaultCountryCode(
      values[phoneIdx]?.replace(/["']/g, '').trim() ?? ''
    );

    rows.push({
      phone,
      name:
        nameIdx >= 0
          ? values[nameIdx]?.replace(/["']/g, '').trim() || undefined
          : undefined,
      email:
        emailIdx >= 0
          ? values[emailIdx]?.replace(/["']/g, '').trim() || undefined
          : undefined,
      company:
        companyIdx >= 0
          ? values[companyIdx]?.replace(/["']/g, '').trim() || undefined
          : undefined,
      tagNames:
        tagsIdx >= 0 ? parseTagCell(values[tagsIdx]?.replace(/["']/g, '')) : [],
    });
  }

  return {
    rows,
    hasPhoneColumn: true,
    hasTagsColumn: tagsIdx >= 0,
    hasCompanyColumn: companyIdx >= 0,
  };
}

function looksLikeEmail(cell: string | undefined): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((cell ?? '').replace(/["']/g, '').trim())
}

function looksLikeName(cell: string | undefined): boolean {
  const v = (cell ?? '').replace(/["']/g, '').trim()
  return v.length >= 2 && v.length <= 60 && /\p{L}/u.test(v) && !v.includes('@') && !/\d{4,}/.test(v)
}

/** The column (other than the phone one) where most sample cells pass `test`, or -1. */
function guessColumn(sample: string[][], skip: number, test: (cell: string | undefined) => boolean): number {
  const width = Math.max(...sample.map((r) => r.length))
  let best = -1
  let bestHits = 0
  for (let c = 0; c < width; c++) {
    if (c === skip) continue
    const hits = sample.filter((r) => test(r[c])).length
    if (hits > bestHits) {
      best = c
      bestHits = hits
    }
  }
  return bestHits >= Math.ceil(sample.length / 2) ? best : -1
}

/**
 * Excel writes ";" instead of "," where the decimal separator is a comma
 * (pt-BR, es, most of Europe), and some exports use tabs. Pick the one the
 * header line uses most, outside quotes; "," when there is none.
 */
function detectDelimiter(header: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const char of header) {
    if (char === '"') inQuotes = !inQuotes;
    else if (!inQuotes && char in counts) counts[char]++;
  }
  let best = ',';
  for (const d of [';', '\t']) if (counts[d] > counts[best]) best = d;
  return best;
}

/** Simple CSV line parse (handles quoted fields). */
function parseCsvLine(line: string, delimiter = ','): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (const char of line) {
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === delimiter && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  values.push(current.trim());
  return values;
}
