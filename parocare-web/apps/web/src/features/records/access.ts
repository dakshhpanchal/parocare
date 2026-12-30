import { ApiError } from '@parocare/api';

/** A visit reassigned to someone else becomes indistinguishable from a missing visit. */
export function isAccessDenied(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.code === 'NO_CAREGIVER_RECORD' ||
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404)
  );
}
