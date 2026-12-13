import { applyDefaultCountryCode, defaultCountryCode } from './parse-contact-csv'

/**
 * Numbers pasted into a text box (copied from WhatsApp, Excel, notes…).
 *
 * Accepts one per line or several separated by commas / semicolons /
 * spaces, with or without +91, spaces or dashes inside the number. Text
 * on the same line as a single number is taken as the name
 * ("Priya 98765 43210", "98765 43210 - Priya", "Priya, 9876543210").
 * National numbers get the default country code (+91 here). Repeats are
 * dropped; anything that isn't a 7–15 digit number is counted as invalid.
 */

export type PastedNumber = { phone: string; name?: string }
export type PastedNumbersResult = { contacts: PastedNumber[]; duplicates: number; invalid: number }

// A run of digits that may contain spaces, dashes, dots or brackets, optionally starting with +.
const NUMBER_RE = /\+?\(?\d[\d\s().-]{5,}\d/g

function cleanName(text: string): string | undefined {
  const name = text
    .replace(/[,;:|\t]+/g, ' ')
    .replace(/^[\s\-–—.]+|[\s\-–—.]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return name && /\p{L}/u.test(name) && name.length <= 60 ? name : undefined
}

export function parsePastedNumbers(text: string, code: string = defaultCountryCode()): PastedNumbersResult {
  const seen = new Set<string>()
  const contacts: PastedNumber[] = []
  let duplicates = 0
  let invalid = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const matches = [...line.matchAll(NUMBER_RE)].map((m) => m[0])
    if (matches.length === 0) {
      if (/\d/.test(line)) invalid++
      continue
    }
    const name = matches.length === 1 ? cleanName(line.replace(matches[0], ' ')) : undefined
    for (const m of matches) {
      const phone = applyDefaultCountryCode(m.replace(/[\s().-]/g, ''), code)
      const digits = phone.replace(/\D/g, '')
      if (!phone.startsWith('+') || digits.length < 7 || digits.length > 15) {
        invalid++
        continue
      }
      if (seen.has(digits)) {
        duplicates++
        continue
      }
      seen.add(digits)
      contacts.push(name ? { phone, name } : { phone })
    }
  }
  return { contacts, duplicates, invalid }
}
