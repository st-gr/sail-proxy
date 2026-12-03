/**
 * ValidationService never repeats a credential it refuses. The gateway forwards a client's key at any
 * length, so a caller without a valid key could make cds answer and log a value it refuses for its type or
 * declared length. Each credential parameter (VALIDATION_SECRET_PARAMS) is refused with a fixed text; the
 * value appears neither in the answer nor in any log line. On cds.test() against in-memory SQLite.
 */
import path from 'path';
import { inspect } from 'util';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.env.requires.auth = { kind: 'mocked', users: { 'vs-admin@test.com': { id: 'vs-admin@test.com', roles: ['admin', 'user'] } } };

const { axios } = cds.test(path.resolve(__dirname, '../../..'));
import { VALIDATION_SECRET_PARAMS } from '../../../src/srv/secret-params';
import { getDefaultLogger } from '@libs/logger';

const V = '/odata/v4/validation';
const CANARY = 'sk-test-0000000000000000vsec';
const SHOWN = CANARY.slice(0, 10);
const NUMBER = 123456789012345;

/** Everything written through console.* while `run` is awaited (cds.log and the service logger both write there). */
async function logged(run: () => Promise<any>): Promise<{ r: any; log: string }> {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((m) => jest.spyOn(console, m).mockImplementation((...args: any[]) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10, maxStringLength: null, breakLength: Infinity }))).join(' '));
  }));
  try {
    return { r: await run(), log: lines.join('\n') };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}
const post = (action: string, body: Record<string, unknown>) => axios.post(`${V}/${action}`, body, { validateStatus: () => true });

/** A valid body of each action, the credential parameter to be replaced. */
const BODIES: Record<string, Record<string, unknown>> = {
  createValidationToken: { accessKeyId: 'AKIAEXAMPLE0000001', signature: 'sig', clientIp: '203.0.113.7', method: 'POST', endpoint: '/v1/messages', headers: '{}' },
  validateAwsCredentialsByToken: { token: 'tok', stringToSign: 'AWS4-HMAC-SHA256', signature: 'sig' },
  validateTokenBasedRequest: { token: 'tok' },
  createUnifiedValidationToken: { authType: 'api_key', identifier: 'sk-x', clientIp: '203.0.113.7', method: 'POST', endpoint: '/v1/messages', headers: '{}', signature: 'sig' },
  validateUnifiedAuthByToken: { token: 'tok' },
};
const MANDATORY = new Set(['createValidationToken.signature', 'validateAwsCredentialsByToken.token', 'validateAwsCredentialsByToken.signature',
  'validateTokenBasedRequest.token', 'createUnifiedValidationToken.identifier', 'validateUnifiedAuthByToken.token']);
const LENGTH: Record<string, number> = { signature: 200, headers: 2000, token: 2000, identifier: 255 };
const lengthOf = (action: string, param: string) => (action === 'validateTokenBasedRequest' ? 500 : LENGTH[param]);
const ACTION_PARAMS = VALIDATION_SECRET_PARAMS.filter((p) => p.action in BODIES);

const BAD: [string, (n: number) => unknown][] = [
  ['an over-long value', (n) => `${CANARY}${'x'.repeat(n)}`],
  ['a number', () => NUMBER],
  ['an object', () => ({ value: CANARY })],
  ['an array', () => [CANARY]],
  ['a boolean', () => true],
];

describe.each(ACTION_PARAMS.map((p) => [`${p.action}.${p.param}`, p] as const))('%s', (_name, p) => {
  it.each(BAD)('as %s: 400 with the fixed text, the value neither answered nor logged', async (_what, value) => {
    const { r, log } = await logged(() => post(p.action, { ...BODIES[p.action], [p.param]: value(lengthOf(p.action, p.param)) }));
    expect(log).toContain(p.action);
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe(p.message);
    for (const text of [JSON.stringify(r.data), log]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  });

  it('as null: refused as missing when it is required, never repeated', async () => {
    const { r, log } = await logged(() => post(p.action, { ...BODIES[p.action], [p.param]: null }));
    if (MANDATORY.has(`${p.action}.${p.param}`)) {
      expect(r.status).toBe(400);
      expect(r.data.error.message).toBe('Value is required');
    } else {
      expect(r.status).toBeLessThan(500);
    }
    expect(log).not.toContain(SHOWN);
  });
});

describe('AdminService\'s token actions', () => {
  const ADMIN = { auth: { username: 'vs-admin@test.com', password: 'x' }, validateStatus: () => true };
  it.each([
    ['createValidationToken', 'signature', 'The signature must be text.'],
    ['createValidationToken', 'headers', 'The headers must be text.'],
    ['validateTokenBasedRequest', 'token', 'The token must be text.'],
  ])('%s with %s as a number, an object, an array or a boolean: 400 with the fixed text, never repeated', async (action, param, message) => {
    for (const value of [NUMBER, { value: CANARY }, [CANARY], true]) {
      const body = action === 'createValidationToken' ? { accessKeyId: 'AKIAEXAMPLE0000001', signature: 's', clientIp: '203.0.113.7', method: 'POST', endpoint: '/x', [param]: value } : { [param]: value };
      const { r, log } = await logged(() => axios.post(`/odata/v4/admin/${action}`, body, ADMIN));
      expect({ value, status: r.status, message: r.data?.error?.message }).toEqual({ value, status: 400, message });
      for (const text of [JSON.stringify(r.data), log]) {
        expect(text).not.toContain(SHOWN);
        expect(text).not.toContain(String(NUMBER));
      }
    }
  });
});

describe('AdminService\'s other credential parameters', () => {
  const ADMIN = { auth: { username: 'vs-admin@test.com', password: 'x' }, validateStatus: () => true };
  const noValue = (r: any, log: string) => {
    for (const text of [JSON.stringify(r.data), log]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  };

  it.each([
    ['invalidateCache', 'credentialId', { authType: 'api_key', reason: 'manual' }, 'The credential must be text.'],
    ['setSiemCredential', 'value', { configurationId: 'b1c2d3e4-0000-4000-8000-000000000001', name: 'SPLUNK_TOKEN' }, 'The value must be text.'],
  ])('%s with %s as a number, an object, an array or a boolean: 400 with the fixed text, never repeated', async (action, param, rest, message) => {
    for (const value of [NUMBER, { value: CANARY }, [CANARY], true]) {
      const { r, log } = await logged(() => axios.post(`/odata/v4/admin/${action}`, { ...rest, [param]: value }, ADMIN));
      expect({ value, status: r.status, message: r.data?.error?.message }).toEqual({ value, status: 400, message });
      noValue(r, log);
    }
  });

  // A function: the key travels in the URL, which cds's own request line prints (left out, as above).
  it.each([
    ['an over-long value', `'${CANARY}${'k'.repeat(128)}'`],
    ['a number', String(NUMBER)],
    ['a boolean', 'true'],
  ])('getApiKeyByKey with the key as %s: 400 with the fixed text', async (_what, literal) => {
    const { r, log } = await logged(() => axios.get(`/odata/v4/admin/getApiKeyByKey(key=@k)?@k=${encodeURIComponent(literal)}`, ADMIN));
    expect(r.status).toBe(400);
    expect(r.data.error.message).toBe('The key must be text of at most 128 characters.');
    noValue(r, log.split('\n').filter((l) => !/\[odata\] - GET/.test(l)).join('\n'));
  });
});

// A configuration's SIEM sinks name webhook addresses, which may hold a token in the path or query or a user:pass@.
describe('configurations and webhook addresses', () => {
  const ADMIN = { auth: { username: 'vs-admin@test.com', password: 'x' }, validateStatus: () => true };
  const SINK = { siem: { sinks: [{ type: 'webhook', url: `https://jane:${CANARY}@siem.example.org/hook?token=${CANARY}` }] } };
  const noValue = (r: any, log: string) => {
    for (const text of [JSON.stringify(r.data), log]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  };

  it.each([
    ['createConfiguration', { name: 'with sink', description: 'x' }, 'The configuration must be text.'],
    ['validateConfiguration', {}, 'The configuration must be text.'],
  ])('%s with the configuration posted as a JSON object instead of text: 400 with the fixed text, never repeated', async (action, rest, message) => {
    for (const value of [SINK, [SINK], NUMBER, true]) {
      const { r, log } = await logged(() => axios.post(`/odata/v4/admin/${action}`, { ...rest, configData: value }, ADMIN));
      expect({ status: r.status, message: r.data?.error?.message }).toEqual({ status: 400, message });
      noValue(r, log);
    }
  });

  it('registerConfigWebhook with an over-long or wrongly typed callback address: 400 with the fixed text, never repeated', async () => {
    for (const callbackUrl of [`https://siem.example.org/hook?token=${CANARY}${'x'.repeat(500)}`, { url: CANARY }, NUMBER]) {
      const { r, log } = await logged(() => post('registerConfigWebhook', { serviceId: 'gateway', callbackUrl, environment: 'test' }));
      expect({ status: r.status, message: r.data?.error?.message }).toEqual({ status: 400, message: 'The callback address must be text of at most 500 characters.' });
      noValue(r, log);
    }
  });
});

describe('the debug lines of the two token actions', () => {
  it.each([
    ['createUnifiedValidationToken', { ...BODIES.createUnifiedValidationToken, identifier: CANARY, headers: JSON.stringify({ authorization: CANARY }) }],
    ['createValidationToken', { ...BODIES.createValidationToken, signature: CANARY, headers: JSON.stringify({ authorization: CANARY }) }],
  ])('%s logs the fields\' lengths, never their values', async (action, body) => {
    const debug = jest.spyOn(getDefaultLogger(), 'debug').mockImplementation(() => undefined as any);
    try {
      await post(action, body);
      const calls = debug.mock.calls.filter(([, message]) => message === `${action} called`);
      expect(calls).toHaveLength(1);
      expect(calls[0][2]).toMatchObject({ clientIp: 11, headers: JSON.stringify({ authorization: CANARY }).length });
      expect(JSON.stringify(debug.mock.calls)).not.toContain(SHOWN);
    } finally {
      debug.mockRestore();
    }
  });
});

// The batch's keys as plain strings instead of objects: cds's type check of the array's items carries no
// element definition (args [value, undefined]), so the hook recognises the error by its path in the array.
describe('validateApiKeysBatch with plain strings instead of objects', () => {
  it.each([
    ['one key', [CANARY]],
    ['two keys', [CANARY, `${CANARY}-second`]],
    ['a number', [NUMBER]],
  ])('%s: refused without repeating the value', async (_what, keys) => {
    const { r, log } = await logged(() => axios.get(`${V}/validateApiKeysBatch(keys=@k)?@k=${encodeURIComponent(JSON.stringify(keys))}`, { validateStatus: () => true }));
    expect(r.status).toBe(400);
    const messages = r.data.error.details ? r.data.error.details.map((d: any) => d.message) : [r.data.error.message];
    expect(messages).toEqual(keys.map(() => 'Each key must be text of at most 64 characters.'));
    const lines = log.split('\n').filter((l) => !/\[odata\] - GET/.test(l)).join('\n');
    for (const text of [JSON.stringify(r.data), lines]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  });

  it('inside a $batch: refused without repeating the value', async () => {
    const call = `validateApiKeysBatch(keys=@k)?@k=${encodeURIComponent(JSON.stringify([CANARY]))}`;
    const payload = ['--batch_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${call} HTTP/1.1`, 'Accept: application/json', '', '', '--batch_1--', ''].join('\r\n');
    const { r, log } = await logged(() => axios.post(`${V}/$batch`, payload, {
      headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1', Accept: 'multipart/mixed' }, transformResponse: (d: unknown) => d, validateStatus: () => true }));
    const answer = String(r.data);
    expect(answer).toMatch(/HTTP\/1\.1 400/);
    expect(answer).not.toContain(SHOWN);
    // cds's own request lines (here the sub-request's "[odata] - > READ …") print the URL, as for any GET of the function
    expect(log.split('\n').filter((l) => !/\[odata\] - (GET|> READ)/.test(l)).join('\n')).not.toContain(SHOWN);
  });
});

describe('two bad credential parameters at once', () => {
  it('createUnifiedValidationToken with an over-long identifier and headers: both fixed texts, neither value', async () => {
    const { r, log } = await logged(() => post('createUnifiedValidationToken', {
      ...BODIES.createUnifiedValidationToken, identifier: `${CANARY}${'x'.repeat(300)}`, headers: `${CANARY}${'h'.repeat(2100)}` }));
    expect(r.status).toBe(400);
    expect(r.data.error.details.map((d: any) => d.message).sort()).toEqual([
      'The headers must be text of at most 2000 characters.', 'The identifier must be text of at most 255 characters.']);
    expect(JSON.stringify(r.data)).not.toContain(SHOWN);
    expect(log).not.toContain(SHOWN);
  });
});

/**
 * The two functions take the key in the URL. cds's own request line ([odata] - GET …) prints the URL, as it
 * does for every call of them, so the URL line is left out of what is checked here; the refusal and its
 * error line carry no value. The gateway calls neither function (it uses the two unified actions).
 */
describe('the functions validateApiKey and validateApiKeysBatch', () => {
  const withoutRequestLine = (log: string) => log.split('\n').filter((l) => !/\[odata\] - GET/.test(l)).join('\n');
  const KEY = VALIDATION_SECRET_PARAMS.find((p) => p.action === 'validateApiKey')!;
  const BATCH = VALIDATION_SECRET_PARAMS.find((p) => p.action === 'validateApiKeysBatch')!;

  // A JSON object in a function's URL is not type-checked by cds 8.9.7: the handler answers it as no valid key.
  // A JSON array inside the batch's array does not parse as a URL: cds's URL parser refuses it, naming a position.
  const answeredInvalid = (r: any) => r.status === 200 && r.data.valid === false;
  const urlRefused = (r: any) => r.status === 400 && /^Parsing URL failed at position \d+/.test(r.data.error.message);

  it.each([
    ['an over-long value', `'${CANARY}${'k'.repeat(64)}'`, 'fixed'],
    ['a number', String(NUMBER), 'fixed'],
    ['an object', JSON.stringify({ value: CANARY }), 'invalid'],
    ['an array', JSON.stringify([CANARY]), 'fixed'],
    ['a boolean', 'true', 'fixed'],
  ])('validateApiKey with the key as %s: refused or answered as invalid, never repeated', async (_what, literal, outcome) => {
    const { r, log } = await logged(() => axios.get(`${V}/validateApiKey(key=@k)?@k=${encodeURIComponent(literal)}`, { validateStatus: () => true }));
    if (outcome === 'fixed') {
      expect(r.status).toBe(400);
      expect(r.data.error.message).toBe(KEY.message);
    } else {
      expect(answeredInvalid(r)).toBe(true);
    }
    for (const text of [JSON.stringify(r.data), withoutRequestLine(log)]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  });

  it.each([
    ['an over-long value', `${CANARY}${'k'.repeat(64)}`, 'fixed'],
    ['a number', NUMBER, 'fixed'],
    ['an object', { value: CANARY }, 'fixed'],
    ['an array', [CANARY], 'url'],
    ['a boolean', true, 'fixed'],
  ])('validateApiKeysBatch with a key as %s: refused, never repeated', async (_what, key, outcome) => {
    const keys = JSON.stringify([{ key, requestId: 'r-1' }]);
    const { r, log } = await logged(() => axios.get(`${V}/validateApiKeysBatch(keys=@k)?@k=${encodeURIComponent(keys)}`, { validateStatus: () => true }));
    if (outcome === 'fixed') {
      expect(r.status).toBe(400);
      expect(r.data.error.message).toBe(BATCH.message);
    } else {
      expect(urlRefused(r)).toBe(true);
    }
    for (const text of [JSON.stringify(r.data), withoutRequestLine(log)]) {
      expect(text).not.toContain(SHOWN);
      expect(text).not.toContain(String(NUMBER));
    }
  });
});
