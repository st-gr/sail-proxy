/**
 * The action and function parameters of AdminService and ValidationService that carry a credential: an
 * API key value, a validation token, a signature, a request's headers. cds refuses a value of the wrong
 * type, or longer than declared, before any handler runs and would repeat it in the answer and the log;
 * each service's error handler gives such a refusal the fixed text below (utils/secretParamErrors.ts).
 * The declared lengths stay as they are. Connections' setCredential has its own list
 * (admin-service-connections.ts). test/unit/srv/secret-params-classified.test.ts requires every text
 * parameter to be in a list or named as no secret there.
 */
import { SecretParam } from '../utils/secretParamErrors';

/** AdminService's unbound actions. */
export const ADMIN_SECRET_PARAMS: SecretParam[] = [
  { action: 'updateApiKeyValue', param: 'newKey', message: 'The new key must be text.' },
  { action: 'validateApiKey', param: 'key', message: 'The key must be text.' },
  { action: 'createValidationToken', param: 'signature', message: 'The signature must be text.' },
  { action: 'createValidationToken', param: 'headers', message: 'The headers must be text.' },
  { action: 'validateTokenBasedRequest', param: 'token', message: 'The token must be text.' },
  { action: 'getApiKeyByKey', param: 'key', message: 'The key must be text of at most 128 characters.' },
  // An API key's cache entry is named by the key itself
  { action: 'invalidateCache', param: 'credentialId', message: 'The credential must be text.' },
  { action: 'setSiemCredential', param: 'value', message: 'The value must be text.' },
  // A configuration names SIEM sink addresses, which may carry a token in the path or query, or a user:pass@
  { action: 'createConfiguration', param: 'configData', message: 'The configuration must be text.' },
  { action: 'validateConfiguration', param: 'configData', message: 'The configuration must be text.' },
];

/**
 * ValidationService. The gateway forwards a client's key at any length, so a caller without a valid key
 * could otherwise make the admin repeat what it sent.
 */
export const VALIDATION_SECRET_PARAMS: SecretParam[] = [
  { service: 'ValidationService', action: 'validateApiKey', param: 'key', message: 'The key must be text of at most 64 characters.' },
  { service: 'ValidationService', action: 'validateApiKeysBatch', param: 'keys.key', message: 'Each key must be text of at most 64 characters.' },
  { service: 'ValidationService', action: 'createValidationToken', param: 'signature', message: 'The signature must be text of at most 200 characters.' },
  { service: 'ValidationService', action: 'createValidationToken', param: 'headers', message: 'The headers must be text of at most 2000 characters.' },
  { service: 'ValidationService', action: 'validateAwsCredentialsByToken', param: 'token', message: 'The token must be text of at most 2000 characters.' },
  { service: 'ValidationService', action: 'validateAwsCredentialsByToken', param: 'signature', message: 'The signature must be text of at most 200 characters.' },
  { service: 'ValidationService', action: 'validateTokenBasedRequest', param: 'token', message: 'The token must be text of at most 500 characters.' },
  { service: 'ValidationService', action: 'createUnifiedValidationToken', param: 'identifier', message: 'The identifier must be text of at most 255 characters.' },
  { service: 'ValidationService', action: 'createUnifiedValidationToken', param: 'headers', message: 'The headers must be text of at most 2000 characters.' },
  { service: 'ValidationService', action: 'createUnifiedValidationToken', param: 'signature', message: 'The signature must be text of at most 200 characters.' },
  { service: 'ValidationService', action: 'validateUnifiedAuthByToken', param: 'token', message: 'The token must be text of at most 2000 characters.' },
  // A webhook address may carry a token in the path or query, or a user:pass@
  { service: 'ValidationService', action: 'registerConfigWebhook', param: 'callbackUrl', message: 'The callback address must be text of at most 500 characters.' },
];
