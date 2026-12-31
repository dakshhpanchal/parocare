'use client';

import { DataTable, EmptyState } from '@parocare/ui';
import Link from 'next/link';

import { useRecord } from '../../records/api';
import { Searched } from '../../records/searched';
import { Loaded } from '../../records/query-state';
import {
  AddAgreement,
  ChangeAgreement,
  EditAgreement,
  dates,
  terms,
  type Agreement,
} from './agreement-form';

/** All agreements, or one client's with a button to add more. */
export function AgreementsTable({ clientId }: { clientId?: string }) {
  const agreements = useRecord<Agreement[]>(
    `/billing/agreements${clientId ? `?clientId=${clientId}` : ''}`,
  );
  return (
    <>
      {clientId ? <AddAgreement clientId={clientId} /> : null}
      <Loaded query={agreements}>
        {(items) =>
          items.length === 0 ? (
            <EmptyState
              title="No billing agreements"
              message={
                clientId
                  ? 'You need one before you can bill this client.'
                  : 'Add one from a client’s Billing tab.'
              }
            />
          ) : (
            <Searched rows={items} label="Search by client" text={(item) => [item.clientName]}>
              {(found) => (
                <DataTable
                  caption="Billing agreements"
                  rows={found}
                  rowKey={(item) => item.id}
                  columns={[
                    ...(clientId
                      ? []
                      : [
                          {
                            header: 'Client',
                            cell: (item: Agreement) => (
                              <Link
                                href={`/clients/${item.clientId}`}
                                className="text-primary underline"
                              >
                                {item.clientName}
                              </Link>
                            ),
                          },
                        ]),
                    { header: 'Dates', cell: dates },
                    { header: 'Terms', cell: terms },
                    { header: 'Notes', cell: (item) => item.notes ?? '—' },
                    {
                      header: 'Actions',
                      cell: (item) => (
                        <span className="inline-flex flex-wrap gap-2">
                          <EditAgreement agreement={item} />
                          {item.endsOn === null ? <ChangeAgreement agreement={item} /> : null}
                        </span>
                      ),
                    },
                  ]}
                />
              )}
            </Searched>
          )
        }
      </Loaded>
    </>
  );
}
