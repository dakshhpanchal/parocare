// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import { Searched } from './searched';

it('finds rows by every word typed, ignoring case and accents', async () => {
  const user = userEvent.setup();
  render(
    <Searched
      rows={['Margaret Chen', 'José Álvarez', 'Frank Miller']}
      label="Search"
      text={(row) => [row]}
    >
      {(rows) => (
        <ul>
          {rows.map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
      )}
    </Searched>,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  await user.type(screen.getByLabelText('Search'), 'jose alv');
  expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual(['José Álvarez']);
  await user.clear(screen.getByLabelText('Search'));
  await user.type(screen.getByLabelText('Search'), 'nobody');
  expect(screen.getByText('Nothing matches “nobody”.')).toBeDefined();
});
