// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';

import { SearchBar } from './search-bar';

afterEach(cleanup);

it('searches on submit, and brings the whole list back when the box is emptied', async () => {
  const onSearch = vi.fn();
  render(
    <SearchBar label="Search" status="" statuses={[]} onSearch={onSearch} onStatus={vi.fn()} />,
  );
  const user = userEvent.setup();
  const box = screen.getByLabelText('Search');
  await user.type(box, ' Asha ');
  expect(onSearch).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Search' }));
  expect(onSearch).toHaveBeenLastCalledWith('Asha');
  await user.clear(box);
  expect(onSearch).toHaveBeenLastCalledWith('');
  expect(onSearch).toHaveBeenCalledTimes(2);
});
