import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/**/src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@parocare/permissions': path.join(root, 'packages/permissions/src/index.ts'),
      '@parocare/auth': path.join(root, 'packages/auth/src/index.ts'),
      '@parocare/api': path.join(root, 'packages/api/src/index.ts'),
      '@parocare/ui': path.join(root, 'packages/ui/src/index.ts'),
    },
  },
});
