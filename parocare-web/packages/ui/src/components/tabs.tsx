'use client';

import { Tabs as Primitive } from 'radix-ui';
import type { ReactNode } from 'react';

export type Tab = { value: string; label: string; content: ReactNode };

export function Tabs({
  label,
  tabs,
  initial,
}: {
  label: string;
  tabs: readonly Tab[];
  /** The tab to open first, when it is one of them. */
  initial?: string | null | undefined;
}) {
  const first = tabs.some((tab) => tab.value === initial) ? initial : tabs[0]?.value;
  return (
    <Primitive.Root defaultValue={first ?? ''} className="flex flex-col gap-4">
      <Primitive.List aria-label={label} className="flex gap-1 overflow-x-auto border-b">
        {tabs.map((tab) => (
          <Primitive.Trigger
            key={tab.value}
            value={tab.value}
            className="h-10 border-b-2 border-transparent px-3 font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:border-primary data-[state=active]:text-primary-hover"
          >
            {tab.label}
          </Primitive.Trigger>
        ))}
      </Primitive.List>
      {tabs.map((tab) => (
        <Primitive.Content key={tab.value} value={tab.value} className="flex flex-col gap-4">
          {tab.content}
        </Primitive.Content>
      ))}
    </Primitive.Root>
  );
}
