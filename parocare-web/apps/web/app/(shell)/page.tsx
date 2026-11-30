import { EmptyState, PageHeader } from '@parocare/ui';

export default function HomePage() {
  return (
    <>
      <PageHeader title="Parocare" description="Agency product" />
      <EmptyState title="No screens yet" message="Feature screens arrive in later subphases." />
    </>
  );
}
