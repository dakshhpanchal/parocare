# One image per Next.js app: build with --build-arg APP=web|admin|site.
# NEXT_PUBLIC_* values are compiled into the browser code, so they are build arguments.

FROM node:22-alpine AS deps
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/
COPY apps/admin/package.json apps/admin/
COPY apps/site/package.json apps/site/
COPY packages/api/package.json packages/api/
COPY packages/auth/package.json packages/auth/
COPY packages/permissions/package.json packages/permissions/
COPY packages/ui/package.json packages/ui/
RUN npm ci --ignore-scripts

FROM deps AS build
ARG APP
ARG NEXT_PUBLIC_API_BASE_URL
ARG NEXT_PUBLIC_ADMIN_API_BASE_URL
ARG NEXT_PUBLIC_AGENCY_APP_URL
ARG NEXT_PUBLIC_ADMIN_APP_URL
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL \
    NEXT_PUBLIC_ADMIN_API_BASE_URL=$NEXT_PUBLIC_ADMIN_API_BASE_URL \
    NEXT_PUBLIC_AGENCY_APP_URL=$NEXT_PUBLIC_AGENCY_APP_URL \
    NEXT_PUBLIC_ADMIN_APP_URL=$NEXT_PUBLIC_ADMIN_APP_URL
COPY . .
RUN test -n "$APP" && npm run build -w @parocare/$APP

FROM node:22-alpine AS runtime
ARG APP
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 APP=$APP
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/$APP/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/$APP/.next/static ./apps/$APP/.next/static
USER node
EXPOSE 3000
CMD ["sh", "-c", "exec node apps/$APP/server.js"]
