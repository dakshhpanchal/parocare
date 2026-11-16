import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');

const boundaries: ReadonlyArray<{ directory: string; forbidden: readonly string[] }> = [
  {
    directory: 'modules/users/domain',
    forbidden: [
      'fastify',
      'drizzle-orm',
      'zod',
      '/infrastructure/',
      '/presentation/',
      '/application/',
    ],
  },
  {
    directory: 'modules/users/application',
    forbidden: ['fastify', 'drizzle-orm', 'zod', '/infrastructure/', '/presentation/'],
  },
  {
    directory: 'modules/users/presentation',
    forbidden: ['drizzle-orm', '/infrastructure/'],
  },
  {
    directory: 'modules/users/infrastructure',
    forbidden: ['fastify', '/presentation/', '/application/'],
  },
];

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const fullPath = path.join(directory, entry);
    if (statSync(fullPath).isDirectory()) {
      return sourceFiles(fullPath);
    }
    return fullPath.endsWith('.ts') ? [fullPath] : [];
  });
}

function importSources(source: string): string[] {
  return [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
}

describe('architecture', () => {
  it('keeps the module dependency rule', () => {
    const violations: string[] = [];
    for (const boundary of boundaries) {
      const directory = path.join(root, boundary.directory);
      for (const file of sourceFiles(directory)) {
        for (const specifier of importSources(readFileSync(file, 'utf8'))) {
          const forbidden = boundary.forbidden.find((token) => specifier.includes(token));
          if (forbidden) {
            violations.push(`${path.relative(root, file)} imports ${specifier} (${forbidden})`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('reads process environment only while parsing config', () => {
    const violations = sourceFiles(root).filter((file) => {
      if (file.endsWith(`${path.sep}config${path.sep}env.ts`)) {
        return false;
      }
      return readFileSync(file, 'utf8').includes('process.env');
    });
    expect(violations).toEqual([]);
  });
});
