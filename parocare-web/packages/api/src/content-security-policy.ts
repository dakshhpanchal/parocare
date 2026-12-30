export type ContentSecurityPolicyOptions = {
  /** The only other origin the browser may call. */
  apiBaseUrl: string;
  /** New for every page load; Next.js puts it on its own scripts. */
  nonce: string;
  development: boolean;
};

/** What a page of the agency app or the admin portal may load and where it may send data. */
export function contentSecurityPolicy({
  apiBaseUrl,
  nonce,
  development,
}: ContentSecurityPolicyOptions): string {
  return [
    "default-src 'self'",
    // React's development build needs eval for its error messages.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    // Exception: toasts and dialogs add their own style tags, which carry no nonce.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${new URL(apiBaseUrl).origin}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
