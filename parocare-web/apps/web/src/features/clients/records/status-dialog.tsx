'use client';

import { Can, Permission } from '@parocare/permissions';
import { Alert, Button } from '@parocare/ui';
import { z } from 'zod';

import { useRecord } from '../../records/api';
import { timeText } from '../../records/clock-text';
import { FormDialog, type Field } from '../../records/form-dialog';
import { blankToNull, formatDate, optionalDate, required } from '../../records/values';
import { nextStatusOptions, STATUSES, type AffectedVisit, type Client } from './model';

const schema = z.object({
  status: z.string().min(1, 'Choose the new status'),
  expectedReturnOn: optionalDate,
  reason: required('a reason', 500),
});
const returnField: Field = {
  name: 'expectedReturnOn',
  label: 'Expected return',
  type: 'date',
  hint: 'If known. For information only: visits don’t change by themselves.',
};

function Impact({ clientId }: { clientId: string }) {
  const impact = useRecord<AffectedVisit[]>(`/clients/${clientId}/status-impact`);
  return (
    <section aria-label="Impact on future visits" className="rounded-md border bg-muted p-3">
      <p className="font-medium">Impact on future visits</p>
      {impact.error ? <Alert>{impact.error.message}</Alert> : null}
      {impact.data?.length === 0 ? <p>No future visits are scheduled.</p> : null}
      <ul>
        {impact.data?.map((visit) => (
          <li key={visit.visitId}>
            {formatDate(visit.date)} {timeText(visit.startMinute)} — flagged for handling
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">Past visits stay as they are. Nothing is cancelled.</p>
    </section>
  );
}

export function StatusDialog({ client }: { client: Client }) {
  const options = [{ value: '', label: 'Choose a status' }, ...nextStatusOptions(client.status)];
  return (
    <FormDialog
      title="Change client status"
      description={`${client.name} · currently ${STATUSES[client.status].label.toLowerCase()}`}
      trigger={<Button>Change status</Button>}
      schema={schema}
      initial={{ status: '', expectedReturnOn: '', reason: '' }}
      notice={<Impact clientId={client.id} />}
      fields={({ status }) => [
        { name: 'status', label: 'New status', type: 'select', options },
        ...(status === 'hospitalized' ? [returnField] : []),
        { name: 'reason', label: 'Reason', type: 'textarea' },
      ]}
      write={({ status, expectedReturnOn, reason }) => ({
        method: 'POST',
        path: `/clients/${client.id}/status`,
        body: {
          status,
          reason,
          ...(status === 'hospitalized' ? { expectedReturnOn: blankToNull(expectedReturnOn) } : {}),
          version: client.version,
        },
      })}
      done="Status changed"
      submit="Confirm status"
    />
  );
}

const returnSchema = z.object({
  expectedReturnOn: optionalDate,
  reason: required('a reason', 500),
});

/** When a hospitalized client is expected home, and a way to correct it. */
export function ExpectedReturn({ client }: { client: Client }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p>
        {client.expectedReturnOn
          ? `Expected return: ${formatDate(client.expectedReturnOn)}`
          : 'No expected return date yet'}
      </p>
      <Can need={Permission.clients.records.changeStatus}>
        <FormDialog
          title="Change expected return"
          trigger={
            <Button variant="outline" size="small">
              Change expected return
            </Button>
          }
          schema={returnSchema}
          initial={{ expectedReturnOn: client.expectedReturnOn ?? '', reason: '' }}
          fields={[returnField, { name: 'reason', label: 'Reason', type: 'textarea' }]}
          write={({ expectedReturnOn, reason }) => ({
            method: 'PATCH',
            path: `/clients/${client.id}/expected-return`,
            body: {
              expectedReturnOn: blankToNull(expectedReturnOn),
              reason,
              version: client.version,
            },
          })}
          done="Expected return saved"
        />
      </Can>
    </div>
  );
}
