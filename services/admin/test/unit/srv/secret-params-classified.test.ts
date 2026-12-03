/**
 * The secret-parameter lists are allow-lists: a parameter added to an action later would silently not be
 * covered. This walks the compiled model of AdminService and ValidationService - every action and function
 * parameter, bound and unbound, also the elements of structured and array parameters - and requires each
 * one of type String or LargeString to be either in a secret list (whose refusals get a fixed text) or in
 * NOT_SECRET below. A new text parameter fails here until someone classifies it.
 */
import path from 'path';

process.env.CDS_TYPESCRIPT = 'true';
const cds = require('@sap/cds');
cds.env.requires.db = { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } };
cds.test(path.resolve(__dirname, '../../..'));

import { ADMIN_SECRET_PARAMS, VALIDATION_SECRET_PARAMS } from '../../../src/srv/secret-params';
import { CONNECTION_SECRET_PARAMS } from '../../../src/srv/admin-service-connections';
import type { SecretParam } from '../../../src/utils/secretParamErrors';

const TEXT = new Set(['cds.String', 'cds.LargeString']);

/** Every text parameter of the two services, as `<operation>.<param>[.<element>…]`; bound ones under their entity. */
function textParams(model: any): string[] {
  const found: string[] = [];
  const visit = (where: string, def: any, depth = 0): void => {
    if (!def || depth > 6) return;
    const t = def.items ?? def;
    const named = typeof t.type === 'string' && !t.type.startsWith('cds.') ? model.definitions[t.type] : undefined;
    const elements = t.elements ?? named?.elements;
    if (elements) {
      for (const [name, el] of Object.entries<any>(elements)) visit(`${where}.${name}`, el, depth + 1);
      return;
    }
    if (TEXT.has(t.type) || (named && TEXT.has(named.type))) found.push(where);
  };
  const operation = (where: string, op: any) => { for (const [name, p] of Object.entries<any>(op.params ?? {})) visit(`${where}.${name}`, p); };
  for (const [name, def] of Object.entries<any>(model.definitions)) {
    if (!/^(AdminService|ValidationService)\./.test(name)) continue;
    if (def.kind === 'action' || def.kind === 'function') operation(name, def);
    // A draft entity's actions are the active entity's: the drafts answer them with a refusal of their own.
    if (def.kind === 'entity' && def.actions && !name.endsWith('.drafts')) {
      for (const [a, op] of Object.entries<any>(def.actions)) operation(`${name}.${a}`, op);
    }
  }
  return found.sort();
}

const pathOf = (p: SecretParam): string => `${p.entity ?? p.service ?? 'AdminService'}.${p.action}.${p.param}`;

/** Covered by a handler of its own rather than a list: none on this branch. */
const COVERED_ELSEWHERE: string[] = [];

/** Text parameters that carry no credential. */
const NOT_SECRET: string[] = [
  'AdminService.ApiKeys.draftPrepare.SideEffectsQualifier',
  'AdminService.AwsCredentialIPRestrictions.draftPrepare.SideEffectsQualifier',
  'AdminService.AwsCredentialPermissions.draftPrepare.SideEffectsQualifier',
  'AdminService.AwsCredentialSecurityEvents.draftPrepare.SideEffectsQualifier',
  'AdminService.AwsCredentialUsage.draftPrepare.SideEffectsQualifier',
  'AdminService.AwsCredentials.draftPrepare.SideEffectsQualifier',
  'AdminService.ConnectionModels.setListPrice.currency',
  'AdminService.ModelCatalogs.addModels.modelIds',
  'AdminService.ModelCatalogs.excludeModels.modelIds',
  'AdminService.ModelCatalogs.excludeModels.reason',
  'AdminService.ModelCatalogs.includeModels.modelIds',
  'AdminService.ModelCatalogs.removeModels.modelIds',
  'AdminService.ProviderConnections.addModel.displayName',
  'AdminService.ProviderConnections.addModel.family',
  'AdminService.ProviderConnections.addModel.upstreamModel',
  'AdminService.ProviderConnections.draftPrepare.SideEffectsQualifier',
  'AdminService.SapCapacityUnitPrice.draftPrepare.SideEffectsQualifier',
  'AdminService.TeamMembers.draftPrepare.SideEffectsQualifier',
  'AdminService.Teams.addMember.email',
  'AdminService.Teams.addMember.role',
  'AdminService.Teams.draftPrepare.SideEffectsQualifier',
  'AdminService.Teams.removeMember.email',
  'AdminService.Teams.setMemberRole.email',
  'AdminService.Teams.setMemberRole.role',
  'AdminService.Teams.setPrimary.email',
  'AdminService.ToolPolicies.assignUser.email',
  'AdminService.ToolPolicies.draftPrepare.SideEffectsQualifier',
  'AdminService.ToolPolicies.unassignUser.email',
  'AdminService.ToolPolicyAllows.draftPrepare.SideEffectsQualifier',
  'AdminService.ToolPolicyDenies.draftPrepare.SideEffectsQualifier',
  'AdminService.ToolPolicySensitive.draftPrepare.SideEffectsQualifier',
  'AdminService.ToolPolicyUntrusted.draftPrepare.SideEffectsQualifier',
  'AdminService.UserPreferences.draftPrepare.SideEffectsQualifier',
  'AdminService.Users.deactivate.reason',
  'AdminService.Users.draftPrepare.SideEffectsQualifier',
  'AdminService.assignCatalog.email',
  'AdminService.assignQuotaProfile.email',
  'AdminService.assignTeamQuotaProfile.slot',
  'AdminService.assignToolPolicy.email',
  'AdminService.clearCachePattern.pattern',
  'AdminService.clearCachePattern.reason',
  'AdminService.createApiKey.email',
  'AdminService.createApiKey.name',
  'AdminService.createApiKey.permissions',
  'AdminService.createAwsCredentials.description',
  'AdminService.createAwsCredentials.email',
  'AdminService.createAwsCredentials.name',
  'AdminService.createAwsCredentials.permissions',
  'AdminService.createAwsCredentials.userId',
  'AdminService.createConfiguration.description',
  'AdminService.createConfiguration.name',
  'AdminService.createValidationToken.accessKeyId',
  'AdminService.createValidationToken.clientIp',
  'AdminService.createValidationToken.endpoint',
  'AdminService.createValidationToken.method',
  'AdminService.credentialTeamChoices.email',
  'AdminService.deactivateUser.email',
  'AdminService.deactivateUser.reason',
  'AdminService.deleteOrphanedSiemCredentials.names',
  'AdminService.deleteSiemCredential.name',
  'AdminService.deleteStoredLogs.what',
  'AdminService.deploymentStatus.deploymentId',
  'AdminService.disableApiKeysByEmail.email',
  'AdminService.getAwsCredentialByAccessKeyId.accessKeyId',
  'AdminService.getSecurityEvents.severity',
  'AdminService.getUsageStatistics.connection',
  'AdminService.getUsageStatistics.granularity',
  'AdminService.getUsageStatistics.tenant',
  'AdminService.invalidateCache.authType',
  'AdminService.invalidateCache.reason',
  'AdminService.logSecurityEvent.actionTaken',
  'AdminService.logSecurityEvent.authType',
  'AdminService.logSecurityEvent.clientIP',
  'AdminService.logSecurityEvent.credentialId',
  'AdminService.logSecurityEvent.description',
  'AdminService.logSecurityEvent.endpoint',
  'AdminService.logSecurityEvent.eventType',
  'AdminService.logSecurityEvent.requestId',
  'AdminService.logSecurityEvent.severity',
  'AdminService.logSecurityEvent.userAgent',
  'AdminService.openPayloadTrace.ID',
  'AdminService.openRawStage.ID',
  'AdminService.openRawStage.stage',
  'AdminService.processUsageEvents.events.authType',
  'AdminService.processUsageEvents.events.credentialId',
  'AdminService.processUsageEvents.events.endpoint',
  'AdminService.processUsageEvents.events.model',
  'AdminService.processUsageEvents.events.onBehalfOf',
  'AdminService.processUsageEvents.events.provider',
  'AdminService.processUsageEvents.events.requestId',
  'AdminService.processUsageEvents.events.teamId',
  'AdminService.processUsageEvents.events.tools.decision',
  'AdminService.processUsageEvents.events.tools.facet',
  'AdminService.processUsageEvents.events.tools.identity',
  'AdminService.processUsageEvents.events.tools.reason',
  'AdminService.processUsageEvents.events.unit',
  'AdminService.processUsageEvents.events.userAgent',
  'AdminService.reactivateUser.email',
  'AdminService.rebuildUsageCounters.emails',
  'AdminService.reconcileInvoice.tenant',
  'AdminService.resetUserQuotas.emails',
  'AdminService.rollbackConfiguration.reason',
  'AdminService.setLoggingSettings.componentLevels',
  'AdminService.setLoggingSettings.defaultLevel',
  'AdminService.setSiemCredential.name',
  'AdminService.setUserConstraints.email',
  'AdminService.startRawCapture.apiKeyIds',
  'AdminService.startRawCapture.emails',
  'AdminService.startRawCapture.reason',
  'AdminService.stopRawCapture.ID',
  'AdminService.unassignCatalog.email',
  'AdminService.unassignQuotaProfile.email',
  'AdminService.unassignToolPolicy.email',
  'AdminService.updateUserPreference.key',
  'AdminService.updateUserPreference.value',
  'AdminService.userQuotaStatus.email',
  'ValidationService.checkConfigUpdate.checksum',
  'ValidationService.checkIpRestriction.clientIp',
  'ValidationService.checkRateLimit.endpoint',
  'ValidationService.createUnifiedValidationToken.authType',
  'ValidationService.createUnifiedValidationToken.clientIp',
  'ValidationService.createUnifiedValidationToken.endpoint',
  'ValidationService.createUnifiedValidationToken.method',
  'ValidationService.createUnifiedValidationToken.signingScopes.date',
  'ValidationService.createUnifiedValidationToken.signingScopes.region',
  'ValidationService.createUnifiedValidationToken.signingScopes.service',
  'ValidationService.createUnifiedValidationToken.userAgent',
  'ValidationService.createValidationToken.accessKeyId',
  'ValidationService.createValidationToken.clientIp',
  'ValidationService.createValidationToken.endpoint',
  'ValidationService.createValidationToken.method',
  'ValidationService.getPluginPackage.id',
  'ValidationService.getPluginPackage.version',
  'ValidationService.getValidationMetrics.timeRange',
  'ValidationService.invalidateCache.type',
  'ValidationService.processUsageEvents.events.authType',
  'ValidationService.processUsageEvents.events.credentialId',
  'ValidationService.processUsageEvents.events.endpoint',
  'ValidationService.processUsageEvents.events.model',
  'ValidationService.processUsageEvents.events.onBehalfOf',
  'ValidationService.processUsageEvents.events.provider',
  'ValidationService.processUsageEvents.events.requestId',
  'ValidationService.processUsageEvents.events.teamId',
  'ValidationService.processUsageEvents.events.tools.decision',
  'ValidationService.processUsageEvents.events.tools.facet',
  'ValidationService.processUsageEvents.events.tools.identity',
  'ValidationService.processUsageEvents.events.tools.reason',
  'ValidationService.processUsageEvents.events.unit',
  'ValidationService.processUsageEvents.events.userAgent',
  'ValidationService.registerConfigWebhook.environment',
  'ValidationService.registerConfigWebhook.serviceId',
  'ValidationService.unregisterConfigWebhook.serviceId',
  'ValidationService.unregisterConfigWebhook.subscriberId',
  'ValidationService.validateApiKey.clientIp',
  'ValidationService.validateApiKey.userAgent',
  'ValidationService.validateApiKeysBatch.keys.requestId',
  'ValidationService.validateAwsCredentialsByToken.stringToSign',
  'ValidationService.warmupCache.type',
];

describe('every text parameter of AdminService and ValidationService is classified', () => {
  it('is either a secret parameter or named as no secret', () => {
    const secret = [...ADMIN_SECRET_PARAMS, ...VALIDATION_SECRET_PARAMS, ...CONNECTION_SECRET_PARAMS].map(pathOf);
    const found = textParams(cds.model);
    const classified = new Set([...secret, ...COVERED_ELSEWHERE, ...NOT_SECRET]);
    if (process.env.PRINT_TEXT_PARAMS) process.stderr.write(`TEXTPARAMS\n${found.filter((f) => !classified.has(f)).map((f) => `  '${f}',`).join('\n')}\n`);
    expect(found.filter((f) => !classified.has(f))).toEqual([]);
    // A list entry that names no parameter is a typo or a removed parameter.
    expect([...classified].filter((c) => !found.includes(c))).toEqual([]);
    expect(secret.filter((s) => NOT_SECRET.includes(s))).toEqual([]);
  });
});
