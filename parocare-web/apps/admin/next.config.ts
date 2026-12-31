import path from 'node:path';

import type { NextConfig } from 'next';

// The content security policy is set per request in proxy.ts. HTTPS-only (HSTS) belongs to the
// server that holds the certificate; see deploy/Caddyfile.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  },
];

const nextConfig: NextConfig = {
  // The repository's own AGENTS.md is the contributor guide.
  agentRules: false,
  // A self-contained server for the Docker image; traced from the workspace root so the
  // shared packages are included.
  output: 'standalone',
  poweredByHeader: false,
  outputFileTracingRoot: path.join(__dirname, '../..'),
  transpilePackages: ['@parocare/ui', '@parocare/api', '@parocare/auth', '@parocare/permissions'],
  headers: async () => [{ source: '/:path*', headers: securityHeaders }],
};

export default nextConfig;
