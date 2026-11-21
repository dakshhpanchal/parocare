/**
 * Platform permission entry for apps/admin.
 * apps/web must not import this module (enforced by ESLint).
 */
export {
  PlatformPermission,
  listPlatformPermissions,
} from './catalog.js';
export { hasPermission } from './check.js';
export { Can } from './components/can.js';
export { useCan, useCanAll, useCanAny } from './hooks/use-can.js';
