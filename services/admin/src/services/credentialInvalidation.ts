/**
 * The one invalidation path for everything that changes what a validation response says about a
 * user (spec §7.2 item 3): entitlement changes, deactivation, reactivation, constraint edits.
 * Per-credential bulkInvalidate for named users; invalidatePattern('unified-cache:*') for changes
 * that affect everyone — never clearCachePattern alone, which does not reach the gateway's
 * in-process cache. Also drops the admin's own in-memory validation cache.
 *
 * Both happen once the change is committed (afterCommit): a validation answered between the write
 * and the commit still reads the old state, and an invalidation that ran before the commit would
 * let that answer be cached again for a whole cache lifetime.
 */
import { getDefaultLogger } from '@libs/logger';
import { cacheInvalidationService } from './cacheInvalidationService';

const cds = require('@sap/cds');
const logger = getDefaultLogger();

/**
 * The admin validates credentials itself and caches the result for 5-10 minutes, so clearing
 * only the gateway's cache would leave a re-validation after an entitlement change answered
 * from a stale admin-side entry. The instance is the one that answers requests, whichever copy of
 * the module this reaches (srv/validation-service.ts, utils/processSingleton.ts). Never throws:
 * an invalidation is best effort.
 */
export function clearLocalValidationCache(keys: string[], accessKeyIds: string[], everyone = false): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const validationService = require('../srv/validation-service').instance;
    if (!validationService || typeof validationService.forgetCredentials !== 'function') {
      logger.warn('CredentialInvalidation', 'validation service instance not available for local cache invalidation');
      return;
    }
    validationService.forgetCredentials(keys, accessKeyIds, everyone);
  } catch (e) {
    logger.warn('CredentialInvalidation', `local validation cache invalidation failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Runs `work` once the current transaction has committed, and not at all when it is rolled back:
 * the 'succeeded' event of cds.context, which cds 8.9.7 emits after the commit and awaits before
 * the request answers. Without an open transaction (no request, a script, or already inside a
 * 'succeeded' listener) it runs at once. Never throws: a throwing 'succeeded' listener would turn
 * the committed request into an error answer.
 */
export async function afterCommit(work: () => Promise<void>, what: string): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      await work();
    } catch (e) {
      logger.warn('CredentialInvalidation', `${what} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const context = cds.context;
  const tx = context?.tx;
  if (tx && !tx._done && typeof context.on === 'function') {
    context.on('succeeded', run);
    return;
  }
  await run();
}

/** The credentials a change affects, by the values the caches are keyed with. */
export interface CredentialRefs {
  /** API key values (`ApiKeys.key`). */
  apiKeys?: Array<string | null | undefined>;
  /** AWS access key ids (`AwsCredentials.accessKeyId`). */
  accessKeyIds?: Array<string | null | undefined>;
}

/**
 * Forget the cached validations of these credentials - this admin's and every gateway's - once the
 * change that affects them is committed. For a change to named credentials: disable, revoke,
 * delete, a new key value, rotation, an expiry, an owner, rate limits.
 */
export async function invalidateCredentials(creds: CredentialRefs, reason: 'disabled' | 'deleted' | 'manual', requestId: string): Promise<void> {
  const keys = (creds.apiKeys ?? []).filter((k): k is string => typeof k === 'string' && k !== '');
  const ids = (creds.accessKeyIds ?? []).filter((k): k is string => typeof k === 'string' && k !== '');
  if (keys.length === 0 && ids.length === 0) return;
  await afterCommit(async () => {
    // The admin first: a gateway that has dropped its entry asks the admin again at once. The
    // publishes run in parallel, as bulkInvalidate's do; these keep their reason and request id,
    // which bulkInvalidate would turn into 'manual' and none.
    clearLocalValidationCache(keys, ids);
    await Promise.all([
      ...keys.map((key) => cacheInvalidationService.invalidateApiKey(key, reason, requestId)),
      ...ids.map((id) => cacheInvalidationService.invalidateAwsCredential(id, reason, requestId))
    ]);
  }, `cache invalidation (${requestId})`);
}

/**
 * The where-clause fragments for AWS credentials owned by any of these e-mails, by the identity the
 * validation uses (`credential.email || credential.userId`, srv/validation-service.ts): the e-mail,
 * else - on an older row without one - the userId. A row that has an e-mail is never matched by its
 * userId, which an administrator can set to another name. For `SELECT/UPDATE ….where(...awsOwnedBy(emails))`.
 */
export function awsOwnedBy(emails: string[]): unknown[] {
  return ['(email in', emails, 'or email is null and userId in', emails, ')'];
}

/**
 * Invalidate the gateway's cached validations for the users an entitlement or account change
 * affects. The credentials are read now, in the change's own transaction (deactivation flips rows
 * inactive BEFORE invalidating, so it asks for inactive rows too); the caches are cleared once the
 * change is committed. Returns `true` when the credentials could be read (including the 'everyone'
 * path), `false` (after a warn) when that threw — callers that need to tell an operator their change
 * may still be honoured by a stale cached validation (e.g. deactivation) capture this. After a failed
 * read the whole admin validation cache is cleared once the change is committed, as a safety net.
 */
export async function invalidateForEmails(db: any, emails: string[] | 'everyone', reason: string, opts: { includeInactive?: boolean } = {}): Promise<boolean> {
  try {
    if (emails === 'everyone') {
      await afterCommit(async () => {
        clearLocalValidationCache([], [], true);
        // invalidatePattern, not clearCachePattern: the latter only deletes the ValKey keys, and
        // every gateway process keeps the same validations in memory for an hour. The pattern
        // event is what reaches those in-process caches.
        await cacheInvalidationService.invalidatePattern('unified-cache:*', reason);
      }, `cache invalidation (${reason})`);
      return true;
    }
    if (emails.length === 0) return true;
    const { SELECT } = cds.ql;
    let keys: string[];
    let ids: string[];
    try {
      const keyQuery = SELECT.from('sap.llm.gateway.admin.ApiKeys').columns('key').where(opts.includeInactive ? { email: { in: emails } } : { email: { in: emails }, isActive: true });
      const credQuery = SELECT.from('sap.llm.gateway.admin.AwsCredentials').columns('accessKeyId').where(...awsOwnedBy(emails));
      if (!opts.includeInactive) credQuery.and({ isActive: true });
      keys = (await db.run(keyQuery)).map((k: any) => k.key).filter(Boolean);
      ids = (await db.run(credQuery)).map((c: any) => c.accessKeyId).filter(Boolean);
    } catch (e) {
      // Not knowing which credentials are affected is no reason to leave them valid: this admin's
      // whole validation cache goes once the change is committed. The caller still learns that the
      // targeted invalidation failed. The error's name only: its message may quote the statement.
      logger.warn('CredentialInvalidation', `cache invalidation (${reason}): the affected credentials could not be read (${e instanceof Error ? e.name : 'Error'}); the whole admin validation cache is cleared after the commit`);
      await afterCommit(async () => { clearLocalValidationCache([], [], true); }, `cache invalidation (${reason}, safety net)`);
      return false;
    }
    await afterCommit(async () => {
      clearLocalValidationCache(keys, ids);
      await cacheInvalidationService.bulkInvalidate([
        ...keys.map((key) => ({ credentialId: key, authType: 'api_key' as const, reason })),
        ...ids.map((id) => ({ credentialId: id, authType: 'aws_credential' as const, reason }))
      ]);
    }, `cache invalidation (${reason})`);
    return true;
  } catch (e) {
    logger.warn('CredentialInvalidation', `cache invalidation (${reason}) failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
