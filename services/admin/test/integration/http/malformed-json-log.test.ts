/**
 * A request body that is no valid JSON is refused with 400 INVALID_JSON by server.js's own JSON parser
 * (the cds start path). The log line names the path, the method and the body's length, never a part of
 * the body: a hand-built call with a broken body may carry a credential.
 */
import path from 'path';
import { inspect } from 'util';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: { 'mj-admin@test.com': { id: 'mj-admin@test.com', roles: ['admin', 'user'] } } };

const { axios } = cds.test(path.resolve(__dirname, '../../..'));

const CANARY = 'sk-test-0000000000000000mjsn';

async function logged<T>(run: () => Promise<T>): Promise<{ result: T; log: string }> {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) => jest.spyOn(console, m).mockImplementation((...args: any[]) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10, maxStringLength: null, breakLength: Infinity }))).join(' '));
  }));
  try {
    return { result: await run(), log: lines.join('\n') };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe('a malformed JSON body', () => {
  it.each([
    ['at its start', `${CANARY} {`],
    ['after a member name', `{"secret": ${CANARY}}`],
    ['near its end', `{"name": "Platform", "secret": "${CANARY}"`],
  ])('broken %s: 400 INVALID_JSON, the log names path, method and length but no part of the body', async (_where, body) => {
    const { result: r, log } = await logged<any>(() => axios.post('/odata/v4/admin/Teams', body, {
      auth: { username: 'mj-admin@test.com', password: 'x' }, headers: { 'Content-Type': 'application/json' },
      transformRequest: (d: unknown) => d, validateStatus: () => true,
    }));
    expect(r.status).toBe(400);
    expect(r.data.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(r.data)).not.toContain(CANARY.slice(0, 10));
    expect(log).toContain('Malformed JSON request');
    expect(log).toContain('/odata/v4/admin/Teams');
    expect(log).toContain(`"bodyLength":${Buffer.byteLength(body)}`);
    expect(log).not.toContain(CANARY.slice(0, 10));
  });
});
