import { describe, expect, it } from 'vitest';
import { parseContactCsv, parseTagCell } from './parse-contact-csv';

describe('parseTagCell', () => {
  it('splits comma-separated tags and trims whitespace', () => {
    expect(parseTagCell(' VIP , Lead ,  ')).toEqual(['VIP', 'Lead']);
  });

  it('splits semicolon-separated tags', () => {
    expect(parseTagCell('VIP; Lead; Customer')).toEqual([
      'VIP',
      'Lead',
      'Customer',
    ]);
  });

  it('de-dupes case-insensitively', () => {
    expect(parseTagCell('vip, VIP, Lead')).toEqual(['vip', 'Lead']);
  });

  it('returns empty for blank values', () => {
    expect(parseTagCell('')).toEqual([]);
    expect(parseTagCell(undefined)).toEqual([]);
  });
});

describe('parseContactCsv', () => {
  it('parses optional tags column', () => {
    const csv = `phone,name,tags
+15551234567,Alice,"VIP, Lead"
+15559876543,Bob,Customer`;

    expect(parseContactCsv(csv)).toEqual({
      hasPhoneColumn: true,
      hasTagsColumn: true,
      hasCompanyColumn: false,
      rows: [
        {
          phone: '+15551234567',
          name: 'Alice',
          email: undefined,
          company: undefined,
          tagNames: ['VIP', 'Lead'],
        },
        {
          phone: '+15559876543',
          name: 'Bob',
          email: undefined,
          company: undefined,
          tagNames: ['Customer'],
        },
      ],
    });
  });

  it('keeps a row with an empty phone cell instead of dropping it silently', () => {
    const csv = `phone,name
+15551234567,Alice
,Bob`;

    const { rows } = parseContactCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual({
      phone: '',
      name: 'Bob',
      email: undefined,
      company: undefined,
      tagNames: [],
    });
  });

  it('returns empty tagNames when tags column is absent', () => {
    const csv = `phone,name
+15551234567,Alice`;

    expect(parseContactCsv(csv)).toEqual({
      hasPhoneColumn: true,
      hasTagsColumn: false,
      hasCompanyColumn: false,
      rows: [
        {
          phone: '+15551234567',
          name: 'Alice',
          email: undefined,
          company: undefined,
          tagNames: [],
        },
      ],
    });
  });

  it('reads Excel exports: byte-order mark, semicolons and tabs', () => {
    const expected = {
      hasPhoneColumn: true,
      hasTagsColumn: true,
      hasCompanyColumn: false,
      rows: [
        { phone: '+5511999990000', name: 'Ana', email: undefined, company: undefined, tagNames: ['VIP', 'Lead'] },
      ],
    };
    expect(parseContactCsv('\uFEFFphone;name;tags\r\n+5511999990000;Ana;"VIP, Lead"')).toEqual(expected);
    expect(parseContactCsv('phone\tname\ttags\n+5511999990000\tAna\tVIP; Lead')).toEqual(expected);
    expect(parseContactCsv('\uFEFFphone,name,tags\n+5511999990000,Ana,"VIP, Lead"')).toEqual(expected);
  });
});

describe('parseContactCsv — real-world spreadsheets', () => {
  it('finds the phone column under common header names', async () => {
    const { parseContactCsv } = await import('./parse-contact-csv');
    for (const header of ['Phone Number', 'Mobile No.', 'WhatsApp', 'Contact Number', 'MOBILE']) {
      const { rows, hasPhoneColumn } = parseContactCsv(`Customer Name,${header}\nPriya,+919876543210\n`);
      expect(hasPhoneColumn, header).toBe(true);
      expect(rows[0]).toMatchObject({ phone: '+919876543210', name: 'Priya' });
    }
  });

  it('guesses the phone column when the header is unusual', async () => {
    const { parseContactCsv } = await import('./parse-contact-csv');
    const { rows, hasPhoneColumn } = parseContactCsv('Lead,Details\nRavi,+919876543210\nAsha,+919812345678\n');
    expect(hasPhoneColumn).toBe(true);
    expect(rows.map((r) => r.phone)).toEqual(['+919876543210', '+919812345678']);
  });

  it('reads a file with no header row', async () => {
    const { parseContactCsv } = await import('./parse-contact-csv');
    const { rows } = parseContactCsv('+919876543210\n+919812345678\n');
    expect(rows.map((r) => r.phone)).toEqual(['+919876543210', '+919812345678']);
  });

  it('picks up names and emails in a file with no header row', async () => {
    const { parseContactCsv } = await import('./parse-contact-csv');
    const text =
      'priya@example.com,Priya S,+919876543210\r\n' +
      'ravi.k@example.com,Ravi K ,+919876543211\r\n' +
      'asha@example.com,Asha,+919812345678\r\n';
    const { rows } = parseContactCsv(text);
    expect(rows.map((r) => [r.phone, r.name, r.email])).toEqual([
      ['+919876543210', 'Priya S', 'priya@example.com'],
      ['+919876543211', 'Ravi K', 'ravi.k@example.com'],
      ['+919812345678', 'Asha', 'asha@example.com'],
    ]);
  });

  it('still reports a file with no phone numbers at all', async () => {
    const { parseContactCsv } = await import('./parse-contact-csv');
    expect(parseContactCsv('name,email\nPriya,p@x.com\n').hasPhoneColumn).toBe(false);
  });
});

describe('applyDefaultCountryCode', () => {
  it('adds the country code to national numbers only', async () => {
    const { applyDefaultCountryCode } = await import('./parse-contact-csv');
    expect(applyDefaultCountryCode('98765 43210', '91')).toBe('+919876543210');
    expect(applyDefaultCountryCode('098765-43210', '91')).toBe('+919876543210');
    expect(applyDefaultCountryCode('919876543210', '91')).toBe('+919876543210');
    expect(applyDefaultCountryCode('00447700900123', '91')).toBe('+447700900123');
    expect(applyDefaultCountryCode('+15550100123', '91')).toBe('+15550100123');
    expect(applyDefaultCountryCode('12345', '91')).toBe('12345');
    expect(applyDefaultCountryCode('9876543210', '')).toBe('9876543210');
  });
});
