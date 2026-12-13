'use client';

import { Alert, Button, SelectField, TextAreaField, TextField } from '@parocare/ui';
import { useState, type FormEvent } from 'react';

import { API_BASE_URL } from './links';

const SIZES = [
  { value: '', label: 'Choose one' },
  { value: '1-9', label: 'Fewer than 10' },
  { value: '10-30', label: '10 to 30' },
  { value: '31-60', label: '31 to 60' },
  { value: '60+', label: 'More than 60' },
];

type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'failed'; message: string };

/** Sends a demo or contact request. Parocare staff see it in the admin portal. */
export function DemoForm() {
  const [state, setState] = useState<State>({ kind: 'idle' });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    setState({ kind: 'sending' });
    try {
      const response = await fetch(`${API_BASE_URL}/api/public/v1/demo-requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: text('name'),
          email: text('email'),
          organization: text('organization'),
          phone: text('phone') || null,
          caregiverCount: text('caregiverCount') || null,
          message: text('message') || null,
          website: text('website'),
        }),
      });
      if (response.status === 429) {
        setState({ kind: 'failed', message: 'Too many requests. Please wait a minute and try again.' });
        return;
      }
      if (!response.ok) {
        setState({
          kind: 'failed',
          message: 'Please check that your name, email and agency name are filled in.',
        });
        return;
      }
      setState({ kind: 'sent' });
    } catch {
      setState({
        kind: 'failed',
        message: 'We could not send your request. Check your connection and try again.',
      });
    }
  }

  if (state.kind === 'sent') {
    return (
      <Alert tone="success">
        Thank you. Your request has reached the Parocare team, and we will contact you by email.
      </Alert>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate={false}>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="Your name" name="name" required maxLength={200} autoComplete="name" />
        <TextField
          label="Work email"
          name="email"
          type="email"
          required
          maxLength={320}
          autoComplete="email"
        />
        <TextField
          label="Agency name"
          name="organization"
          required
          maxLength={200}
          autoComplete="organization"
        />
        <TextField label="Phone" name="phone" type="tel" maxLength={40} autoComplete="tel" />
      </div>
      <SelectField label="How many caregivers do you schedule?" name="caregiverCount" options={SIZES} />
      <TextAreaField
        label="What would you like to see? (optional)"
        name="message"
        rows={4}
        maxLength={2000}
      />
      {/* Hidden from people; robots that fill every field are quietly ignored. */}
      <div aria-hidden className="hidden">
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      {state.kind === 'failed' ? <Alert>{state.message}</Alert> : null}
      <div>
        <Button type="submit" loading={state.kind === 'sending'}>
          Request a demo
        </Button>
      </div>
    </form>
  );
}
