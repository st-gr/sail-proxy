/**
 * The suites that talk to a real Valkey connect to whatever listens on the default port, which on a
 * developer's machine can be a running stack. They must never write or delete a key the product uses,
 * publish on a channel the product listens on, or flush the database.
 *
 * The suites are found, not listed: every test file under services/gateway/test and services/admin/test
 * that imports the Valkey client (iovalkey, ioredis) or the distributed cache adapter, except those that
 * replace the client with jest.mock (they never connect), plus the suites that reach Valkey through the
 * product's own caches without importing either (INDIRECT). Each must not contain:
 * - a FLUSH command;
 * - a product channel or key prefix as a literal (`cache-invalidation`, `unified-cache:`, `model-list:`,
 *   `sap-llm-gateway:`);
 * - a constant imported from `src` that names a key, a prefix or a channel;
 * - a cache adapter constructed without an explicit `keyPrefix` under `test:`;
 * - a write through a product cache (which uses the product prefix), except in ALLOWED_PRODUCT_CACHE_WRITERS.
 * NEVER_CONNECT names the suites that import the adapter but never connect.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, it, expect } from '@jest/globals';

const REPO = path.resolve(__dirname, '../../..');
const ROOTS = ['services/gateway/test', 'services/admin/test'];

/** Suites that reach a real Valkey through the product's caches, without importing the client or the adapter. */
const INDIRECT = [
  'services/gateway/test/valkeyErrorListeners.test.ts',
  'services/gateway/test/integration/unifiedValidationCache.test.ts',
];

/**
 * The one suite allowed to write through a product cache: with VALKEY_URL set it writes, under the product
 * prefix, only entries keyed by hashes of test credentials, for at most 60 seconds, and deletes nothing.
 */
const ALLOWED_PRODUCT_CACHE_WRITERS = ['services/gateway/test/integration/unifiedValidationCache.test.ts'];

/**
 * Suites that import the adapter or the invalidation service but never connect: they assign fake clients
 * (and name the host `unused`) to assert the product's own key format and channel, so they must use them.
 */
const NEVER_CONNECT = ['services/gateway/test/unified-cache-credential-binding.test.ts'];

const IMPORTS_VALKEY = /from\s+['"](iovalkey|ioredis)['"]|require\(\s*['"](iovalkey|ioredis)['"]\s*\)|ValkeyDistributedCacheAdapter|valkeyDistributedCacheAdapter/;
const MOCKS_CLIENT = /jest\.mock\(\s*['"](iovalkey|ioredis)['"]/;

function testFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'fixtures' || entry.name === 'node_modules' ? [] : testFiles(full);
    return /\.test\.(ts|js)$/.test(entry.name) ? [full] : [];
  });
}

const rel = (full: string) => path.relative(REPO, full).split(path.sep).join('/');
const self = rel(__filename);

const SUITES = [...new Set([
  ...ROOTS.flatMap((root) => testFiles(path.join(REPO, root)))
    .map(rel)
    .filter((file) => file !== self && !NEVER_CONNECT.includes(file))
    .filter((file) => { const source = fs.readFileSync(path.join(REPO, file), 'utf8'); return IMPORTS_VALKEY.test(source) && !MOCKS_CLIENT.test(source); }),
  ...INDIRECT,
])].sort();

/** The text of each `new ValkeyDistributedCacheAdapter( … )` call, parentheses matched. */
function adapterCalls(source: string): string[] {
  const calls: string[] = [];
  let at = source.indexOf('new ValkeyDistributedCacheAdapter(');
  while (at !== -1) {
    let depth = 0;
    let end = at + 'new ValkeyDistributedCacheAdapter'.length;
    for (; end < source.length; end++) {
      if (source[end] === '(') depth++;
      if (source[end] === ')' && --depth === 0) break;
    }
    calls.push(source.slice(at, end + 1));
    at = source.indexOf('new ValkeyDistributedCacheAdapter(', end);
  }
  return calls;
}

/** Whether a keyPrefix in this call names a test prefix: a 'test:' literal, or a constant the file sets to one. */
function testPrefixed(call: string, source: string): boolean {
  const value = /keyPrefix:\s*([^,}\s]+)/.exec(call)?.[1];
  if (!value) return false;
  if (/^['"`]test:/.test(value)) return true;
  return new RegExp(`\\b${value}\\s*=\\s*['"\`]test:`).test(source);
}

/** Constants imported from src whose names say they name a key, a prefix or a channel. */
function srcKeyConstants(source: string): string[] {
  const names: string[] = [];
  for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:\.\.\/)+src\/[^'"]+['"]/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()!.trim();
      if (/^[A-Z][A-Z0-9_]*(KEY|PREFIX|CHANNEL)[A-Z0-9_]*$/.test(name)) names.push(name);
    }
  }
  return names;
}

function hazards(file: string): string[] {
  const source = fs.readFileSync(path.join(REPO, file), 'utf8');
  const found: string[] = [];
  if (/\bflush(all|db)\b/i.test(source)) found.push('a FLUSH command');
  const literal = /['"`](cache-invalidation|unified-cache:|model-list:|sap-llm-gateway:)/.exec(source);
  if (literal) found.push(`the product literal ${literal[1]}`);
  for (const name of srcKeyConstants(source)) found.push(`the product constant ${name}`);
  for (const call of adapterCalls(source)) if (!testPrefixed(call, source)) found.push('a cache adapter without a test keyPrefix');
  if (!ALLOWED_PRODUCT_CACHE_WRITERS.includes(file) && /\.setUnifiedToken\(/.test(source) && /redis:\/\/|enableDistributed:\s*true/.test(source)) {
    found.push('a write through a product cache');
  }
  return found;
}

describe('the Valkey suites keep to test-only keys and channels', () => {
  it('finds the suites that talk to Valkey, at least the known ones', () => {
    for (const known of [
      'services/gateway/test/valkey-model-storage.integration.test.ts',
      'services/gateway/test/integration/valkeyDistributedCacheAdapter.test.ts',
      'services/admin/test/valkey-model-retrieval.integration.test.ts',
      'services/admin/test/integration/valkey-publish-hang.test.ts',
      ...INDIRECT,
    ]) expect(SUITES).toContain(known);
  });

  it.each(SUITES)('%s', (suite) => {
    expect({ suite, found: hazards(suite) }).toEqual({ suite, found: [] });
  });
});
