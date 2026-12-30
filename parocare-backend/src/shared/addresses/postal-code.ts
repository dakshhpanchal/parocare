/** Canadian postal codes: how they are written, and which province they belong to. */

const POSTAL_CODE = /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\d[ABCEGHJ-NPRSTV-Z]\d$/;

type Province = { code: string; names: readonly string[]; letters: string };

/** The first letter of a postal code names its province or territory. */
const PROVINCES: readonly Province[] = [
  { code: 'AB', names: ['alberta'], letters: 'T' },
  { code: 'BC', names: ['british columbia', 'colombie-britannique'], letters: 'V' },
  { code: 'MB', names: ['manitoba'], letters: 'R' },
  { code: 'NB', names: ['new brunswick', 'nouveau-brunswick'], letters: 'E' },
  { code: 'NL', names: ['newfoundland and labrador', 'newfoundland'], letters: 'A' },
  { code: 'NS', names: ['nova scotia'], letters: 'B' },
  { code: 'NT', names: ['northwest territories'], letters: 'X' },
  { code: 'NU', names: ['nunavut'], letters: 'X' },
  { code: 'ON', names: ['ontario'], letters: 'KLMNP' },
  { code: 'PE', names: ['prince edward island', 'pei'], letters: 'C' },
  { code: 'QC', names: ['quebec', 'québec'], letters: 'GHJ' },
  { code: 'SK', names: ['saskatchewan'], letters: 'S' },
  { code: 'YT', names: ['yukon'], letters: 'Y' },
];

/** "v6k1a1" becomes "V6K 1A1"; null for anything that isn't a Canadian postal code. */
export function normalizePostalCode(text: string): string | null {
  const joined = text.replace(/\s+/g, '').toUpperCase();
  return POSTAL_CODE.test(joined) ? `${joined.slice(0, 3)} ${joined.slice(3)}` : null;
}

function provinceOf(text: string): Province | undefined {
  const name = text.trim().toLowerCase().replaceAll('.', '');
  return PROVINCES.find((item) => item.code.toLowerCase() === name || item.names.includes(name));
}

/**
 * Why an address cannot have this postal code, or null when it can. The province is free text, so
 * one that isn't recognised is left alone.
 */
export function postalCodeProblem(postalCode: string, province: string): string | null {
  const code = normalizePostalCode(postalCode);
  if (!code) {
    return `“${postalCode.trim()}” isn’t a Canadian postal code. Write it like V6K 1A1.`;
  }
  const given = provinceOf(province);
  if (!given || given.letters.includes(code.charAt(0))) {
    return null;
  }
  const actual = PROVINCES.filter((item) => item.letters.includes(code.charAt(0)));
  return `${code} is a postal code in ${actual.map((item) => item.code).join(' or ')}, but the province is ${given.code}. Check both.`;
}
