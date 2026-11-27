# Parocare web

Frontend workspace for Parocare: the agency product and the Parocare admin portal.

This repository is a skeleton. It holds the monorepo layout, shared packages, permission catalog, and coding rules in [AGENTS.md](./AGENTS.md). Product screens are added later.

## Apps

| App | Package | Port | Audience |
| --- | --- | --- | --- |
| Agency product | `@parocare/web` | 3001 | Owners, admins, schedulers, caregivers |
| Admin portal | `@parocare/admin` | 3002 | Parocare operators |

## Packages

| Package | Role |
| --- | --- |
| `@parocare/ui` | Theme tokens, `globals.css`, `cn` |
| `@parocare/api` | Response envelope types and fetch client |
| `@parocare/auth` | Zustand session store |
| `@parocare/permissions` | `module.submodule.action` catalog, `useCan`, `<Can>` |

## Commands

```bash
npm install
npm run dev:web
npm run dev:admin
npm run typecheck
npm run lint
npm test
npm run build
```

Copy `.env.example` to `.env.local` inside an app when you need API URLs.

## Product requirements

Phase 1 PRD (client intent, designs, architecture, repo decisions): [docs/PRD-Phase-1.md](./docs/PRD-Phase-1.md).

## Consistency

Read [AGENTS.md](./AGENTS.md) before adding screens or permission strings. New feature work follows `src/features/<module>/<submodule>/` and reuses the shared packages above.
