'use client';

import { TextField } from '@parocare/ui';
import { useState, type ReactNode } from 'react';

/** A search box over a list that is already loaded whole. Case and accents are ignored. */
export function Searched<T>({
  rows,
  label,
  text,
  children,
}: {
  rows: T[];
  label: string;
  /** The words a row can be found by. */
  text: (row: T) => Array<string | null | undefined>;
  children: (rows: T[]) => ReactNode;
}) {
  const [query, setQuery] = useState('');
  const fold = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  const words = fold(query).split(/\s+/).filter(Boolean);
  const found = words.length
    ? rows.filter((row) => {
        const haystack = fold(text(row).filter(Boolean).join(' '));
        return words.every((word) => haystack.includes(word));
      })
    : rows;
  return (
    <div className="flex flex-col gap-3">
      <div className="max-w-sm">
        <TextField
          label={label}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {found.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing matches “{query.trim()}”.</p>
      ) : (
        children(found)
      )}
    </div>
  );
}
