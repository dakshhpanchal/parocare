import path from 'node:path';

import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The repository's own AGENTS.md is the contributor guide.
  agentRules: false,
  // A self-contained server for the Docker image; traced from the workspace root so the
  // shared packages are included.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  transpilePackages: ['@parocare/ui', '@parocare/api', '@parocare/auth', '@parocare/permissions'],
};

export default nextConfig;
