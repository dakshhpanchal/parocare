'use client';

import { Alert, Button, Dialog, SelectField, TextField } from '@parocare/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';

import { useRecordPage, useWrite } from '../../records/api';
import type { Client } from '../../clients/records/model';
import { draftNumber, type Created } from './model';

function Form({ close }: { close: () => void }) {
  const clients = useRecordPage<Client>('/clients', { pageSize: 100, direction: 'asc' });
  const write = useWrite();
  const router = useRouter();
  const [clientId, setClientId] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const options = (clients.data?.items ?? []).map((client) => ({
    value: client.id,
    label: client.name,
  }));

  async function save() {
    if (!clientId || !startsOn || !endsOn) {
      setProblem('Choose a client and both dates');
      return;
    }
    setProblem(null);
    try {
      const created = (await write.mutateAsync({
        method: 'POST',
        path: '/billing/drafts',
        body: { clientId, startsOn, endsOn },
      })) as Created;
      const left = created.excluded.length;
      toast.success(
        `${draftNumber(created.draft)} drafted${left ? `; ${left} visit${left === 1 ? '' : 's'} left out` : ''}`,
      );
      close();
      router.push(`/billing/drafts/${created.draft.id}`);
    } catch {
      // Shown below.
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {problem ? <Alert>{problem}</Alert> : null}
      {write.error ? <Alert>{write.error.message}</Alert> : null}
      <SelectField
        label="Client"
        value={clientId}
        onChange={(event) => setClientId(event.target.value)}
        options={[
          { value: '', label: clients.isLoading ? 'Loading…' : 'Choose a client' },
          ...options,
        ]}
      />
      <TextField
        label="From"
        type="date"
        value={startsOn}
        onChange={(event) => setStartsOn(event.target.value)}
      />
      <TextField
        label="To"
        type="date"
        value={endsOn}
        onChange={(event) => setEndsOn(event.target.value)}
      />
      <p className="text-muted-foreground">
        Takes visits in this range that are decided and not yet on another draft, priced by the
        client’s agreement. The range must be over and at most 92 days.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" loading={write.isPending}>
          Create draft
        </Button>
      </div>
    </form>
  );
}

export function CreateDraft() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      title="New invoice draft"
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>New draft</Button>}
    >
      {open ? <Form close={() => setOpen(false)} /> : null}
    </Dialog>
  );
}
