// Module scope: a plain script would share top-level names with other test files under ts-jest.
export {};

/**
 * The container image loads some admin modules twice, from two paths: CAP serves
 * dist/srv/validation-service.js (a copy), while dist/services/*.js are symlinks that Node resolves
 * to dist/services/admin/src/services/, whose `../srv/…` requires reach the nested tsc output
 * (docker/admin.Dockerfile, services/admin/package.docker.json). Node keeps one module record per
 * path, so a module-level `new X()` gave each copy its own instance: clearLocalValidationCache
 * cleared a cache nobody answered from, and the security notifications went to a stream nobody
 * listened to. jest.isolateModules gives a second module record of the same file, which is what
 * the second path gives in the image.
 */
const served = require('../../../src/srv/validation-service');
const stream = require('../../../src/srv/notification-stream');

const KEY = 'sk-test-0000-module-copies-key';
const ACCESS_KEY_ID = 'AKIATEST-MODCOPIES01';

/** Loads `path` in a fresh module registry: a second module record, as the image's second path gives. */
function secondCopy(path: string): any {
  let mod: any;
  jest.isolateModules(() => { mod = require(path); });
  return mod;
}

describe('a module loaded through a second path shares the instance that answers requests', () => {
  afterEach(() => {
    served.instance.cache.apiKeys.clear();
    served.instance.cache.awsCredentials.clear();
  });

  it('the second copy is a separate module record, as in the image', () => {
    const copy = secondCopy('../../../src/srv/validation-service');
    expect(copy).not.toBe(served);
  });

  it('clearLocalValidationCache from a second copy clears the cached validations the served instance answers from', () => {
    served.instance.cache.apiKeys.set(`unified_apikey:${KEY}`, { result: { valid: true }, timestamp: Date.now() });
    served.instance.cache.apiKeys.set(`apikey:${KEY}`, { result: { valid: true }, timestamp: Date.now() });
    served.instance.cache.awsCredentials.set(`unified_aws:${ACCESS_KEY_ID}`, { result: { valid: true }, timestamp: Date.now() });

    let copyInstance: any;
    jest.isolateModules(() => {
      require('../../../src/services/credentialInvalidation').clearLocalValidationCache([KEY], [ACCESS_KEY_ID]);
      copyInstance = require('../../../src/srv/validation-service').instance;
    });

    expect(served.instance.cache.apiKeys.has(`unified_apikey:${KEY}`)).toBe(false);
    expect(served.instance.cache.apiKeys.has(`apikey:${KEY}`)).toBe(false);
    expect(served.instance.cache.awsCredentials.has(`unified_aws:${ACCESS_KEY_ID}`)).toBe(false);
    expect(copyInstance).toBe(served.instance);
  });

  it('an SSE client connected through one copy receives an event sent through the other', () => {
    const copy = secondCopy('../../../src/srv/notification-stream');
    expect(copy).not.toBe(stream);

    const req: any = { user: { id: 'jane.roe@example.org' }, on: jest.fn() };
    const res: any = { setHeader: jest.fn(), flushHeaders: jest.fn(), write: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    stream.notificationStreamService.handleConnection(req, res);
    res.write.mockClear();

    copy.notificationStreamService.notifyAll('new-security-event', { id: 'n-1' });

    expect(res.write).toHaveBeenCalledWith('event: new-security-event\n');
    expect(res.write).toHaveBeenCalledWith('data: {"id":"n-1"}\n\n');
    expect(copy.notificationStreamService).toBe(stream.notificationStreamService);

    // Close the test client, so no other test sees it.
    const close = req.on.mock.calls.find((c: any[]) => c[0] === 'close')[1];
    close();
  });
});
