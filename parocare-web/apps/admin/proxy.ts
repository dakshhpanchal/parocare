import { contentSecurityPolicy } from '@parocare/api';
import { NextResponse, type NextRequest } from 'next/server';

import { API_BASE_URL } from '@/lib/config';

/** Gives every page its own content security policy. */
export function proxy(request: NextRequest) {
  const policy = contentSecurityPolicy({
    apiBaseUrl: API_BASE_URL,
    nonce: btoa(crypto.randomUUID()),
    development: process.env.NODE_ENV === 'development',
  });
  // Next.js reads the nonce from the request and adds it to the scripts it writes.
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = { matcher: '/((?!_next/static|_next/image|favicon.ico).*)' };
