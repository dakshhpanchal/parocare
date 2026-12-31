'use client';

import { ApiError } from '@parocare/api';
import type { CodeStep } from '@parocare/auth';
import { Alert, Button, TextField } from '@parocare/ui';
import { useState, type FormEvent } from 'react';

import { authClient } from '@/lib/api';

const messageOf = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : 'Could not sign in. Try again.';

/** Second step for every operator: the 6-digit code from their email. */
export function CodeForm({ step, onRestart }: { step: CodeStep; onRestart: () => void }) {
  const [current, setCurrent] = useState(step);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'verify' | 'resend' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);

  async function run(action: 'verify' | 'resend', work: () => Promise<void>) {
    setBusy(action);
    setError(null);
    setResent(false);
    try {
      await work();
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The session change takes the operator on to the portal.
    void run('verify', async () => {
      await authClient.signIn('login/code', { challenge: current.challenge, code });
    });
  }

  function resend() {
    void run('resend', async () => {
      const { challenge } = current;
      setCurrent(await authClient.call<CodeStep>('login/code/resend', { challenge }));
      setResent(true);
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border bg-card p-6">
      <p>
        We sent a 6-digit code to <strong>{current.sentTo}</strong>. Enter it within 10 minutes of
        entering your password.
      </p>
      {current.demoCode ? (
        <Alert tone="success">
          Demo mode: your code is <strong className="font-mono">{current.demoCode}</strong>
        </Alert>
      ) : null}
      {error ? <Alert>{error}</Alert> : null}
      {resent && !current.demoCode ? <Alert tone="success">New code sent</Alert> : null}
      <TextField
        label="Sign-in code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        title="The 6-digit code"
        maxLength={6}
        required
        autoFocus
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      <Button type="submit" loading={busy === 'verify'}>
        Verify and sign in
      </Button>
      <div className="flex justify-between">
        <Button
          type="button"
          variant="ghost"
          size="small"
          loading={busy === 'resend'}
          onClick={resend}
        >
          Send a new code
        </Button>
        <Button type="button" variant="ghost" size="small" onClick={onRestart}>
          Use a different account
        </Button>
      </div>
    </form>
  );
}
