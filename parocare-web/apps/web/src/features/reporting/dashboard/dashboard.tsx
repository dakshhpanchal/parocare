'use client';

import { Permission, useCan } from '@parocare/permissions';
import { EmptyState, LoadingState, PageHeader, ErrorState } from '@parocare/ui';
import Link from 'next/link';

import { useRecord, type Data } from '../../records/api';

type Dashboard = Data<'/api/v1/reporting/dashboard'>;

/** "1 open incident", "3 open incidents". */
const count = (value: number, one: string, many: string) => (value === 1 ? one : many);

export function ReportingDashboard() {
  const canRead = useCan(Permission.reporting.dashboard.read);
  const query = useRecord<Dashboard>('/reporting/dashboard', canRead);
  if (!canRead) return <EmptyState title="No dashboard access" message="Ask an owner or admin for reporting access." />;
  if (!query.data && query.error) return <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  if (!query.data) return <LoadingState />;
  const data = query.data;

  const cards: Array<{ value: number | null; one: string; many: string; href: string }> = [
    { value: data.myCover, one: 'Visit you are finding cover for', many: 'Visits you are finding cover for', href: '/coverage' },
    { value: data.uncoveredVisits, one: 'Visit with nobody assigned', many: 'Visits with nobody assigned', href: '/coverage' },
    { value: data.pendingOffers, one: 'Offer waiting for an answer', many: 'Offers waiting for an answer', href: '/coverage' },
    { value: data.visitsRequiringVerification, one: 'Visit to verify', many: 'Visits to verify', href: '/visits' },
    { value: data.credentialExceptions, one: 'Credential to check', many: 'Credentials to check', href: '/reports?report=credential-status' },
    { value: data.timesheetsAwaitingAction, one: 'Timesheet waiting for action', many: 'Timesheets waiting for action', href: '/timesheets' },
    { value: data.openIncidents, one: 'Open incident', many: 'Open incidents', href: '/incidents' },
    { value: data.invoiceDrafts, one: 'Invoice draft', many: 'Invoice drafts', href: '/billing' },
  ];

  return (
    <>
      <PageHeader title="Operations home" description="What needs attention across the agency" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => {
          if (card.value === null) return null;
          return (
            <Link key={card.many} href={card.href} className="rounded-xl border p-5 hover:bg-muted">
              <div className="text-3xl font-semibold">{card.value}</div>
              <div className="mt-1 text-sm text-muted-foreground">
                {count(card.value, card.one, card.many)}
              </div>
            </Link>
          );
        })}
      </div>
      {cards.every((card) => card.value === null) ? (
        <EmptyState title="No permitted dashboard items" message="This account cannot read any dashboard source modules." />
      ) : null}
    </>
  );
}
