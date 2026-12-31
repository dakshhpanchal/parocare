'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { useSession, type CodeStep } from '@parocare/auth';
import { Alert, Button, TextField } from '@parocare/ui';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';

import { auth } from '@/lib/session';

import { AuthCard } from './auth-card';
import { safeNext } from './safe-next';
import { codeSchema, loginSchema } from './schemas';

/** Second step for Owners and Admins: the 6-digit code from their email. */
function CodeForm({ step, onRestart }: { step: CodeStep; onRestart: () => void }) {
  const [current, setCurrent] = useState(step);
  const form = useForm<z.infer<typeof codeSchema>>({ resolver: zodResolver(codeSchema) });
  const verify = useMutation({
    mutationFn: ({ code }: z.infer<typeof codeSchema>) =>
      auth.signIn('login/code', { challenge: current.challenge, code }),
  });
  const resend = useMutation({
    mutationFn: () => auth.call<CodeStep>('login/code/resend', { challenge: current.challenge }),
    onSuccess: (next) => setCurrent(next),
  });
  const { errors } = form.formState;

  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={form.handleSubmit((values) => verify.mutate(values))}
    >
      <p>
        We sent a 6-digit code to <strong>{current.sentTo}</strong>. Enter it within 10 minutes of
        entering your password.
      </p>
      {current.demoCode ? (
        <Alert tone="success">
          Demo mode: your code is <strong className="font-mono">{current.demoCode}</strong>
        </Alert>
      ) : null}
      {verify.error ? <Alert>{verify.error.message}</Alert> : null}
      {resend.error ? <Alert>{resend.error.message}</Alert> : null}
      {resend.isSuccess && !current.demoCode ? <Alert tone="success">New code sent</Alert> : null}
      <TextField
        label="Sign-in code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        autoFocus
        error={errors.code?.message}
        {...form.register('code')}
      />
      <Button type="submit" loading={verify.isPending}>
        Verify and sign in
      </Button>
      <div className="flex justify-between">
        <Button
          type="button"
          variant="ghost"
          size="small"
          loading={resend.isPending}
          onClick={() => resend.mutate()}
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

export function LoginForm() {
  const router = useRouter();
  const { status } = useSession();
  const [step, setStep] = useState<CodeStep | null>(null);
  const form = useForm<z.infer<typeof loginSchema>>({ resolver: zodResolver(loginSchema) });
  const login = useMutation({
    mutationFn: (values: z.infer<typeof loginSchema>) => auth.signIn('login', values),
    onSuccess: (next) => setStep(next),
  });
  const { errors } = form.formState;

  // Covers both a fresh sign-in and arriving here already signed in.
  useEffect(() => {
    if (status === 'signedIn') {
      router.replace(safeNext(new URLSearchParams(window.location.search).get('next')));
    }
  }, [status, router]);

  if (step) {
    return (
      <AuthCard title="Check your email" description="Two-step sign-in for owners and admins">
        <CodeForm
          step={step}
          onRestart={() => {
            setStep(null);
            login.reset();
          }}
        />
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Parocare" description="Sign in to your agency workspace">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={form.handleSubmit((values) => login.mutate(values))}
      >
        {login.error ? <Alert>{login.error.message}</Alert> : null}
        <TextField
          label="Email"
          type="email"
          autoComplete="username"
          error={errors.email?.message}
          {...form.register('email')}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...form.register('password')}
        />
        <Button type="submit" loading={login.isPending}>
          Sign in
        </Button>
        <Link href="/forgot-password" className="text-center text-primary underline">
          Forgot password?
        </Link>
      </form>
    </AuthCard>
  );
}
