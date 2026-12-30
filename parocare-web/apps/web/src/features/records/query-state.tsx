import { ApiError } from '@parocare/api';
import { Button, ErrorState, LoadingState, NoAccessState } from '@parocare/ui';
import { useEffect, useRef, type ReactNode } from 'react';

import { isAccessDenied } from './access';

type Query<T> = {
  data: T | undefined;
  error: Error | null;
  isFetching?: boolean;
  refetch: () => unknown;
  /** Sensitive data, hidden until the API confirms the person may still see it. */
  unconfirmed?: 'checking' | 'failed' | null;
};

function AccessUnconfirmed({
  what,
  checking,
  onRetry,
}: {
  what: string;
  checking: boolean;
  onRetry: () => void;
}) {
  const retry = useRef<HTMLButtonElement>(null);
  // What had the focus may have been hidden with the record. Focus elsewhere is left alone.
  useEffect(() => {
    if (!checking && document.activeElement === document.body) {
      retry.current?.focus();
    }
  }, [checking]);
  return (
    <div role={checking ? 'status' : 'alert'}>
      <NoAccessState
        title={checking ? 'Checking your access…' : 'We can’t confirm your access right now'}
        message={
          checking
            ? `Your ${what} are hidden until this is done.`
            : `Your ${what} are hidden until we can. Check your connection, then try again.`
        }
        action={
          <Button ref={retry} variant="outline" onClick={onRetry}>
            Try again
          </Button>
        }
      />
    </div>
  );
}

/** The loading, no-access and error states every loaded view needs. */
export function Loaded<T>({
  query,
  what,
  children,
}: {
  query: Query<T>;
  /** What is loading, in the plural. */
  what?: string;
  children: (data: T) => ReactNode;
}) {
  if (query.error instanceof ApiError && query.error.code === 'NO_CAREGIVER_RECORD') {
    return (
      <NoAccessState
        title="An active caregiver profile is required"
        message={query.error.message}
        action={
          <Button
            variant="outline"
            loading={query.isFetching ?? false}
            onClick={() => void query.refetch()}
          >
            Check again
          </Button>
        }
      />
    );
  }
  if (query.unconfirmed) {
    return (
      <AccessUnconfirmed
        what={what ?? 'details'}
        checking={query.unconfirmed === 'checking'}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (query.data !== undefined && !isAccessDenied(query.error)) {
    return children(query.data);
  }
  if (query.error) {
    return query.error instanceof ApiError && query.error.status === 403 ? (
      <NoAccessState />
    ) : (
      <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
    );
  }
  return <LoadingState {...(what ? { label: `Loading ${what}` } : {})} />;
}
