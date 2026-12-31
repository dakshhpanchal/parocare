/** Forms of text used only to compare it. What a person typed is what is stored. */

const spaced = (text: string) => text.trim().replace(/\s+/g, ' ');

/** Two names are the same whatever their capitals and spacing. */
export function nameKey(name: string): string {
  return spaced(name).toLowerCase();
}

/**
 * The digits of a phone number, without the country code 1. Null when there are too few to be
 * a phone number, such as "n/a".
 */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  const local = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return local.length >= 7 ? local : null;
}

export function emailKey(email: string | null | undefined): string | null {
  return email?.trim().toLowerCase() || null;
}

/** A label as it is stored: no space around it, one space between words. */
export function tidyLabel(label: string): string {
  return spaced(label);
}

/** The list with `from` written as `to`, once. Null when it does not have `from`. */
export function withSkillReplaced(
  skills: readonly string[],
  from: string,
  to: string,
): string[] | null {
  if (!skills.some((skill) => nameKey(skill) === nameKey(from))) {
    return null;
  }
  const next = skills.map((skill) => (nameKey(skill) === nameKey(from) ? to : skill));
  return [...new Map(next.map((skill) => [nameKey(skill), skill])).values()];
}
