import { EmptyState, PageHeader } from '@parocare/ui';

export default function HomePage() {
  return (
    <>
      <PageHeader title="Operations home" description="What needs attention today" />
      <EmptyState title="Nothing to show yet" message="The action queue arrives with reporting." />
    </>
  );
}
