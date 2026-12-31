'use client';

import { Can, Permission } from '@parocare/permissions';
import { Alert, Button, DataTable, Drawer, EmptyState, StatusBadge } from '@parocare/ui';
import { toast } from 'sonner';
import { z } from 'zod';

import { useRecord, useWrite } from '../../records/api';
import { FormDialog, type Field } from '../../records/form-dialog';
import { Loaded } from '../../records/query-state';
import { blankToNull, formatDate, optional, optionalDate } from '../../records/values';
import {
  CREDENTIAL_STATUSES,
  whoAndWhen,
  type Credential,
  type CredentialChange,
  type CredentialType,
} from './model';

const schema = z.object({
  credentialTypeId: z.string().min(1, 'Choose a credential'),
  reference: optional(),
  issuedOn: optionalDate,
  expiresOn: optionalDate,
});
type Values = z.infer<typeof schema>;

const body = (values: Values) => ({
  credentialTypeId: values.credentialTypeId,
  reference: blankToNull(values.reference),
  issuedOn: blankToNull(values.issuedOn),
  expiresOn: blankToNull(values.expiresOn),
});

const EVENTS: Record<CredentialChange['event'], string> = {
  added: 'Added',
  changed: 'Changed',
  verified: 'Marked as verified',
  unverified: 'Verification removed',
};

type Details = CredentialChange['after'];

const detailRows = (details: Details): Array<[string, string]> => [
  ['Credential', details.typeName],
  ['Number', details.reference ?? 'None'],
  ['Issued', formatDate(details.issuedOn) || 'Not recorded'],
  ['Expires', formatDate(details.expiresOn) || 'Never'],
  [
    'Verified',
    details.verifiedAt ? whoAndWhen(details.verifiedBy, details.verifiedAt) : 'Not verified',
  ],
];

/** What an entry changed. An added credential shows all it was recorded with. */
function changesIn({ before, after }: CredentialChange): string[] {
  const now = detailRows(after);
  if (!before) {
    return now.map(([label, value]) => `${label}: ${value}`);
  }
  const old = detailRows(before);
  return now.flatMap(([label, value], index) =>
    value === old[index]![1] ? [] : [`${label}: ${old[index]![1]} → ${value}`],
  );
}

function History({ path }: { path: string }) {
  const history = useRecord<CredentialChange[]>(`${path}/history`);
  return (
    <Loaded query={history}>
      {(items) =>
        items.length === 0 ? (
          <p className="text-muted-foreground">No changes recorded yet</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {items.map((item) => (
              <li key={item.id} className="rounded-md border p-3">
                <p className="font-medium">
                  {item.typeName} · {EVENTS[item.event]}
                </p>
                <p className="text-xs text-muted-foreground">
                  {whoAndWhen(item.changedBy, item.changedAt)}
                </p>
                <ul>
                  {changesIn(item).map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )
      }
    </Loaded>
  );
}

function Verification({ path, credential }: { path: string; credential: Credential }) {
  const write = useWrite();
  const { verified, typeName } = credential;
  const save = async () => {
    try {
      await write.mutateAsync({
        method: 'POST',
        path: `${path}/${credential.id}/verification`,
        body: { verified: !verified, version: credential.version },
      });
      toast.success(verified ? 'Verification removed' : 'Marked as verified');
    } catch {
      // Shown below.
    }
  };
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        size="small"
        aria-label={`${verified ? 'Remove verification of' : 'Mark as verified:'} ${typeName}`}
        loading={write.isPending}
        onClick={() => void save()}
      >
        {verified ? 'Remove verification' : 'Mark as verified'}
      </Button>
      {write.error ? <Alert>{write.error.message}</Alert> : null}
    </div>
  );
}

export function CredentialsTab({ caregiverId }: { caregiverId: string }) {
  const path = `/caregivers/${caregiverId}/credentials`;
  const credentials = useRecord<Credential[]>(path);
  const types = useRecord<CredentialType[]>('/credential-types');
  const fields: readonly Field[] = [
    {
      name: 'credentialTypeId',
      label: 'Credential',
      type: 'select',
      options: (types.data ?? []).map((type) => ({ value: type.id, label: type.name })),
    },
    { name: 'reference', label: 'Certificate number' },
    { name: 'issuedOn', label: 'Issued', type: 'date' },
    { name: 'expiresOn', label: 'Expires', type: 'date', hint: 'Last valid day' },
  ];
  const first = types.data?.[0]?.id;

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Can need={Permission.caregivers.credentials.create}>
          {first ? (
            <FormDialog
              title="Add credential"
              trigger={<Button variant="outline">Add credential</Button>}
              schema={schema}
              fields={fields}
              initial={{ credentialTypeId: first, reference: '', issuedOn: '', expiresOn: '' }}
              write={(values) => ({ method: 'POST', path, body: body(values) })}
              done="Credential added"
            />
          ) : (
            <p className="text-muted-foreground">
              Add a credential type on the caregivers page first.
            </p>
          )}
        </Can>
        <Drawer
          title="Credential history"
          description="Every change, newest first. Changes made before this was recorded aren’t listed."
          trigger={<Button variant="outline">History</Button>}
        >
          <History path={path} />
        </Drawer>
      </div>
      <Loaded query={credentials}>
        {(items) =>
          items.length === 0 ? (
            <EmptyState title="No credentials recorded" />
          ) : (
            <DataTable
              caption="Credentials"
              rows={items}
              rowKey={(item) => item.id}
              columns={[
                { header: 'Credential', cell: (item) => item.typeName },
                {
                  header: 'Status',
                  cell: (item) => (
                    <StatusBadge tone={CREDENTIAL_STATUSES[item.status].tone}>
                      {CREDENTIAL_STATUSES[item.status].label}
                    </StatusBadge>
                  ),
                },
                { header: 'Expires', cell: (item) => formatDate(item.expiresOn) || 'Never' },
                { header: 'Number', cell: (item) => item.reference ?? '—' },
                {
                  header: 'Verified',
                  cell: (item) =>
                    item.verified ? whoAndWhen(item.verifiedBy, item.verifiedAt) : 'Not verified',
                },
                {
                  header: 'Actions',
                  cell: (item) => (
                    <Can need={Permission.caregivers.credentials.update}>
                      <div className="flex flex-wrap items-start gap-2">
                        <FormDialog
                          title="Edit credential"
                          trigger={
                            <Button
                              variant="outline"
                              size="small"
                              aria-label={`Edit ${item.typeName}`}
                            >
                              Edit
                            </Button>
                          }
                          schema={schema}
                          fields={fields}
                          initial={{
                            credentialTypeId: item.credentialTypeId,
                            reference: item.reference ?? '',
                            issuedOn: item.issuedOn ?? '',
                            expiresOn: item.expiresOn ?? '',
                          }}
                          write={(values) => ({
                            method: 'PATCH',
                            path: `${path}/${item.id}`,
                            body: { ...body(values), version: item.version },
                          })}
                          done="Credential saved"
                          {...(item.verified
                            ? {
                                description:
                                  'Changing the details removes the verification, so check it again after.',
                              }
                            : {})}
                        />
                        <Verification path={path} credential={item} />
                      </div>
                    </Can>
                  ),
                },
              ]}
            />
          )
        }
      </Loaded>
    </>
  );
}
