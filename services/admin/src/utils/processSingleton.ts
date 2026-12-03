/**
 * One instance per process for a module-level singleton, whichever copy of its module asks first.
 *
 * The container image loads some admin modules from two paths: CAP serves the copies in dist/srv,
 * while dist/services/*.js are symlinks that Node resolves to dist/services/admin/src/services, whose
 * `../srv/…` requires reach the nested compiler output (docker/admin.Dockerfile). Node keeps one
 * module record per path, so a plain `new X()` at module level gives each path its own instance and
 * its own state - a cache cleared in one copy kept answering from the other. A singleton created
 * through this helper is kept on the process's global object under `Symbol.for(name)`, so every copy
 * of its module gets the same object, and `create` runs once.
 */
export function processSingleton<T>(name: string, create: () => T): T {
  const registry = globalThis as unknown as Record<symbol, T | undefined>;
  const key = Symbol.for(`sail-proxy.admin.${name}`);
  if (registry[key] === undefined) registry[key] = create();
  return registry[key] as T;
}
