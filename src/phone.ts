import { type CountryCode, parsePhoneNumberFromString } from 'libphonenumber-js/min';

export type { CountryCode };

const E164 = /^\+[1-9]\d{6,14}$/;
// Characters people put inside a number: spaces of every kind, dots, dashes, brackets and the invisible marks a contact card adds.
const SEPARATORS = /[\s.()\-\u00a0\u2010-\u2015\u200e\u200f\u202a-\u202c]/g;

export const isE164 = (value: unknown): value is string => typeof value === 'string' && E164.test(value);

// A number in E.164 form (+, country code, up to 15 digits), or null when the text is not a phone number.
//
// A number that starts with + or 00 is read as international. Any other number needs `defaultCountry` to say where it is dialled from,
// and is rejected without it, because a bare 10 digit number belongs to a different country in every market.
export function normalizePhone(input: unknown, defaultCountry?: CountryCode): string | null {
  if (typeof input !== 'string') return null;
  const compact = input.replace(SEPARATORS, '');
  if (compact === '' || /[^+\d]/.test(compact)) return null;
  const international = compact.startsWith('00') ? `+${compact.slice(2)}` : compact;
  if (international.startsWith('+')) return isE164(international) ? international : null;
  if (!defaultCountry) return null;
  const parsed = parsePhoneNumberFromString(compact, defaultCountry);
  return parsed && isE164(parsed.number) ? parsed.number : null;
}

// The digits of an E.164 number, which is what a thread id carries.
export const digitsOf = (phone: string): string => phone.slice(1);
