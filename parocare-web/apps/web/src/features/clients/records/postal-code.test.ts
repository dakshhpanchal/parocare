import { expect, it } from 'vitest';

import { normalizePostalCode, postalCodeProblem, postalPrefix } from './postal-code';

it('writes postal codes the usual way and refuses anything else', () => {
  expect(normalizePostalCode(' v6k1a1 ')).toBe('V6K 1A1');
  for (const text of ['ABC', 'V6K', '98101', 'V6O 1A1', '']) {
    expect(postalCodeProblem(text, 'BC')).toContain('isn’t a Canadian postal code');
  }
});

it('compares the code with the province when it knows the province', () => {
  expect(postalCodeProblem('V6K 1A1', 'British Columbia')).toBeNull();
  expect(postalCodeProblem('V6K 1A1', 'Lower Mainland')).toBeNull();
  expect(postalCodeProblem('m5v 2t6', 'B.C.')).toBe(
    'M5V 2T6 is a postal code in ON, but the province is BC. Check both.',
  );
});

it('reads the prefix as soon as it is typed', () => {
  expect(postalPrefix('v6k')).toBe('V6K');
  expect(postalPrefix('v6')).toBeNull();
});
