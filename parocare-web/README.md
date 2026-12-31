# Parocare web

Frontend workspace for Parocare: the agency product, the Parocare admin portal and the public website.

It holds the app shell, shared components and packages, the permission catalog, and the coding rules in [AGENTS.md](./AGENTS.md). Product screens are added subphase by subphase.

Sign in to the agency app with an account created by `npm run provision` in `parocare-backend`. Sign in to the admin portal at `/login` with a platform operator account; its `/dev/preview` page checks API status and returns 404 in production.

## Apps

| App | Package | Port | Audience |
| --- | --- | --- | --- |
| Agency product | `@parocare/web` | 3001 | Owners, admins, schedulers, caregivers |
| Admin portal | `@parocare/admin` | 3002 | Parocare operators |
| Public website | `@parocare/site` | 3003 | Agencies considering Parocare |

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
npm run dev:site
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e   # starts the API and both apps; needs the database running
npm run api:types  # after the backend's openapi.json changes
```

Copy `.env.example` to `.env.local` inside an app when you need API URLs.

The public website's copy follows the Phase 1 founder requirements and needs founder review before launch. Demo requests sent from it are listed in the admin portal under **Demo requests**. Add the site's origin to the backend's `CORS_ORIGINS`.

## Security headers

The agency app and the admin portal send the same headers. `proxy.ts` sets the content security policy with a new nonce for each page, so pages are rendered per request. `next.config.ts` sets the fixed ones.

| Exception | Why |
| --- | --- |
| Inline styles are allowed | Toasts and dialogs add their own style tags, which carry no nonce |
| `eval` is allowed in development | React's development build uses it for error messages |
| No `Cross-Origin-Opener-Policy` | The admin portal and the support window it opens send each other messages |
| No `upgrade-insecure-requests` | Production builds also run on `http://localhost` |
| `Strict-Transport-Security` is not set here | The HTTPS server sets it; see `deploy/Caddyfile` |

The browser may call only the app itself and its API address. To use another origin, or the camera, microphone or location, change `packages/api/src/content-security-policy.ts` or `next.config.ts`.

## Product requirements

Phase 1 PRD (client intent, designs, architecture, repo decisions): [docs/PRD-Phase-1.md](./docs/PRD-Phase-1.md).

## Consistency

Read [AGENTS.md](./AGENTS.md) before adding screens or permission strings. New feature work follows `src/features/<module>/<submodule>/` and reuses the shared packages above.
