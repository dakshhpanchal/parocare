import { Button, SelectField, TextField } from '@parocare/ui';
import type { ReactNode } from 'react';

export function SearchBar({
  label,
  status,
  statuses,
  onSearch,
  onStatus,
  children,
}: {
  label: string;
  status: string;
  statuses: ReadonlyArray<{ value: string; label: string }>;
  onSearch: (text: string) => void;
  onStatus: (status: string) => void;
  /** More filters, beside the status. */
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <form
        role="search"
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch(String(new FormData(event.currentTarget).get('q') ?? '').trim());
        }}
      >
        <TextField
          label={label}
          name="q"
          type="search"
          onChange={(event) => {
            // Emptying the box, also with its own clear button, brings the whole list back.
            if (!event.target.value) {
              onSearch('');
            }
          }}
        />
        <Button type="submit" variant="outline">
          Search
        </Button>
      </form>
      <SelectField
        label="Status"
        value={status}
        onChange={(event) => onStatus(event.target.value)}
        options={[{ value: '', label: 'All' }, ...statuses]}
      />
      {children}
    </div>
  );
}
