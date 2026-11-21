import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@parocare/ui', '@parocare/api', '@parocare/auth', '@parocare/permissions'],
};

export default nextConfig;
