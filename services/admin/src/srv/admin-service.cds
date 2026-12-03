using { sap.llm.gateway.admin as admin } from '../db/schema';

/**
 * Admin Service for SAP LLM Gateway
 * Provides CRUD operations and management capabilities for API keys, AWS credentials, and configuration
 */
@(requires: 'authenticated-user')
service AdminService {

  // ========================================
  // API Key Management
  // ========================================
  
  @odata.draft.enabled
  @cds.redirection.target: true
  @(restrict: [
    // CRUD for users on their own rows
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'user', where: 'email = $user.id' },
    // CRUD for admins
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' },
    
    // Bound action authorization
    { grant: 'rotateApiKey', to: 'user', where: 'email = $user.id' },
    { grant: 'rotateApiKey', to: 'admin' },

    // Owner or admin (entity @restrict). Each value optional, integer >= 1; the validation actions
    // return what is stored, the gateway enforces it on the next request after cache invalidation.
    { grant: 'setRateLimits', to: 'user', where: 'email = $user.id' },
    { grant: 'setRateLimits', to: 'admin' }
  ])
  entity ApiKeys as projection on admin.ApiKeys {
    ID,
    ![key],
    maskedKey,
    name,
    email,
    isActive,
    lastUsed,
    usageCount,
    deletedAt,
    expiresAt,
    neverExpires,
    toolPolicy : redirected to ToolPolicyNames,   // Ruling R9b: name and mode only, no navigation
    team.ID as team_ID @readonly,   // Ruling R9: the team's ID only, no navigation
    lockedByUserDeactivation @readonly,
    isActiveFC,
    expiresAtFC,
    neverExpiresFC,
    requestsPerMinute,
    requestsPerHour,
    requestsPerDay,
    ownerRequestsPerMinuteText,
    effectiveTeamName,
    followsPrimaryTeam,
    createdAt,
    createdBy,
    modifiedAt,
    modifiedBy
  };

  // Put actions in a separate extend so the projection stays pure
  extend entity AdminService.ApiKeys with actions {
    // Authorization handled by @restrict on entity level
    action rotateApiKey() returns {
      success: Boolean;
      newMaskedKey: String;
      message: String;
    };

    // Owner or admin (entity @restrict). Each value optional, integer >= 1; the validation actions
    // return what is stored, the gateway enforces it on the next request after cache invalidation.
    // The parameter dialog opens with the credential's current limits: Fiori Elements resolves a
    // path-valued UI.ParameterDefaultValue against the bound row (the binding parameter is `in`).
    action setRateLimits(
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerMinute' } } requestsPerMinute : Integer,
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerHour' } }   requestsPerHour : Integer,
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerDay' } }    requestsPerDay : Integer
    ) returns { requestsPerMinute : Integer; requestsPerHour : Integer; requestsPerDay : Integer; };
  };

  
  @readonly
  @cds.redirection.target: false
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ActiveApiKeys as projection on admin.ActiveApiKeys { *, toolPolicy : redirected to ToolPolicyNames, team.ID as team_ID @readonly } excluding { team };
  
  entity RateLimits as projection on admin.RateLimits;
  entity RateLimitWindows as projection on admin.RateLimitWindows;
  entity ApiKeyPermissions as projection on admin.ApiKeyPermissions;
  
  @readonly
  // Teams (Ruling R9): only the team's ID, never the `team` navigation - CAP applies neither the Teams
  // read check nor @restrict to an expand, so the association would hand a user the full Teams row.
  entity ApiKeyUsage as projection on admin.ApiKeyUsage { *, team.ID as team_ID @readonly } excluding { team };
  
  @readonly 
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'apiKey.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ApiKeyUsageStats as projection on admin.ApiKeyUsageStats;

  // Per-currency sapCost totals - see the doc comment on ApiKeyUsageSapCostStats in the schema
  // for why this is a separate entity rather than folded into ApiKeyUsageStats above.
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'apiKey.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ApiKeyUsageSapCostStats as projection on admin.ApiKeyUsageSapCostStats;

  entity ApiKeyBlacklist as projection on admin.ApiKeyBlacklist;
  
  // ========================================
  // AWS Credentials Management  
  // ========================================
  
  @odata.draft.enabled
  @cds.redirection.target: true
  @(restrict: [
    // CRUD for users on their own rows (using email field)
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'user', where: 'email = $user.id' },
    // CRUD for admins
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' },
    
    // Bound action authorization — rotate stays owner-or-admin; enable/disable are admin-only
    // (lifecycle rule: only an administrator may change isActive, not even the owner)
    { grant: 'rotateAwsCredentials', to: 'user', where: 'email = $user.id' },
    { grant: 'rotateAwsCredentials', to: 'admin' },
    { grant: 'enableAwsCredentials', to: 'admin' },
    { grant: 'disableAwsCredentials', to: 'admin' },
    { grant: 'deleteAwsCredentials', to: 'user', where: 'email = $user.id' },
    { grant: 'deleteAwsCredentials', to: 'admin' },

    // Owner or admin (entity @restrict). Each value optional, integer >= 1; the validation actions
    // return what is stored, the gateway enforces it on the next request after cache invalidation.
    { grant: 'setRateLimits', to: 'user', where: 'email = $user.id' },
    { grant: 'setRateLimits', to: 'admin' }
  ])
  entity AwsCredentials as projection on admin.AwsCredentials {
    *,
    team.ID as team_ID @readonly   // Ruling R9: the team's ID only, no navigation
  } excluding { 
    secretHash,       // Never expose hashes
    salt,            // Never expose salt
    team
  };

  // Put actions in a separate extend so the projection stays pure
  extend entity AdminService.AwsCredentials with actions {
    // Authorization handled by @restrict on entity level
    action rotateAwsCredentials() returns {
      success: Boolean;
      newAccessKeyId: String;
      newSecretAccessKey: String;
      message: String;
    };
    
    action enableAwsCredentials() returns {
      success: Boolean;
      message: String;
    };
    
    action disableAwsCredentials() returns {
      success: Boolean;
      message: String;
    };
    
    action deleteAwsCredentials() returns {
      success: Boolean;
      message: String;
    };

    // Owner or admin (entity @restrict). Each value optional, integer >= 1; the validation actions
    // return what is stored, the gateway enforces it on the next request after cache invalidation.
    // The parameter dialog opens with the credential's current limits: Fiori Elements resolves a
    // path-valued UI.ParameterDefaultValue against the bound row (the binding parameter is `in`).
    action setRateLimits(
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerMinute' } } requestsPerMinute : Integer,
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerHour' } }   requestsPerHour : Integer,
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/requestsPerDay' } }    requestsPerDay : Integer
    ) returns { requestsPerMinute : Integer; requestsPerHour : Integer; requestsPerDay : Integer; };
  };
  
  // Computed fields are added by service handlers, not in projection
  
  // Capabilities for Fiori Elements
  annotate ApiKeys with @Capabilities.DeleteRestrictions.Deletable: true;
  
  annotate ApiKeys with @Capabilities.UpdateRestrictions: {
    Updatable: true,
    NonUpdatableProperties: [
      'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy', 'key', 'maskedKey'
    ]
  };

  annotate AwsCredentials with @Capabilities.DeleteRestrictions.Deletable: true;
  
  annotate AwsCredentials with @Capabilities.UpdateRestrictions: {
    Updatable: true,
    NonUpdatableProperties: [
      'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy', 'accessKeyId', 'secretAccessKey'
    ]
  };

  // lockedByUserDeactivation is lifecycle-owned (userLifecycleService); AwsCredentials has no
  // element list to annotate in place (a `* excluding` projection), so it's server-owned here.
  annotate AdminService.AwsCredentials with { lockedByUserDeactivation @readonly; };

  // These computed fields will be added in service handlers
  
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ActiveAwsCredentials as projection on admin.ActiveAwsCredentials {
    *, team.ID as team_ID @readonly
  } excluding { 
    secretAccessKey, secretHash, salt, team
  };
  
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ExpiredAwsCredentials as projection on admin.ExpiredAwsCredentials {
    *, team.ID as team_ID @readonly
  } excluding { 
    secretAccessKey, secretHash, salt, team
  };
  
  entity AwsCredentialIPRestrictions as projection on admin.AwsCredentialIPRestrictions;
  entity AwsCredentialPermissions as projection on admin.AwsCredentialPermissions;
  
  @readonly
  @cds.redirection.target
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'credential.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity AwsCredentialUsage as projection on admin.AwsCredentialUsage { *, team.ID as team_ID @readonly } excluding { team };
  
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'credential.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity AwsCredentialUsageStats as projection on admin.AwsCredentialUsageStats;
  
  @readonly
  @cds.redirection.target
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'credential.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity AwsCredentialSecurityEvents as projection on admin.AwsCredentialSecurityEvents;

  // Expose ApiKeySecurityEvents (previously missing)
  @readonly
  @cds.redirection.target
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'apiKey.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity ApiKeySecurityEvents as projection on admin.ApiKeySecurityEvents;
  
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'credential.email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity AwsCredentialSecuritySummary as projection on admin.AwsCredentialSecuritySummary;
  
  entity AwsCredentialRotations as projection on admin.AwsCredentialRotations;

  // The gateway's log (services/gatewayLogIngest.ts): read-only, admin only. A $search finds the
  // whole text as typed, literally and case-insensitively, in these three columns: a before-READ
  // handler replaces CAP's search (first word only) by srv/gateway-log-search.ts, which the export
  // (srv/admin-service-logs.ts) uses too. One read may return up to 2,000 rows (the Logs page's view).
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  @cds.search: { message, component, requestId }
  @cds.query.limit: { max: 2000 }
  entity GatewayLog as projection on admin.GatewayLogEntries;

  // Payload traces (services/payloadTraceIngest.ts): read-only, admin only. The sealed prompt is not
  // part of the projection; a trace that was not masked is read through openPayloadTrace or its
  // download, which write the audit event. A $search finds the whole text as typed, literally and
  // case-insensitively, in these columns (srv/payload-trace-search.ts replaces CAP's search).
  // promptSealed says whether a sealed prompt is stored: a raw-capture trace recorded while payload
  // capture was off carries the facts only, so the cockpit offers no "Show content" for it.
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  @cds.search: { prompt, answer, requestId, model, endpoint, keyName, userEmail }
  @cds.query.limit: { max: 2000 }
  entity PayloadTraces as projection on admin.PayloadTraces {
    *,
    case when sealedPrompt is null then false else true end as promptSealed : Boolean
  } excluding { sealedPrompt };

  // The raw traces without their sealed stages: names, sizes and cut marks per request. A stage is
  // read through openRawStage or the download (srv/admin-service-traces.ts), which audit it.
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity RawTraceIndex as projection on admin.RawTraces excluding { stages };

  // Raw capture sessions, running and past: who started each, why, for which keys and addresses,
  // and when and by whom it ended. Started and stopped through startRawCapture and stopRawCapture.
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity RawCaptureSessions as projection on admin.RawCaptureSessions;

  // ========================================
  // Security Notifications
  // ========================================

  // Unified security notifications
  @readonly
  @(restrict: [
    { grant: ['READ'], to: 'user', where: 'ownerEmail = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity SecurityNotifications as projection on admin.SecurityNotifications;

  // User notification state (users can only manage their own state)
  @(restrict: [
    { grant: ['READ', 'CREATE', 'UPDATE'], to: 'user', where: 'email = $user.id' },
    { grant: ['READ'], to: 'admin' }
  ])
  entity SecurityNotificationUserState as projection on admin.SecurityNotificationUserState;

  // User preferences - each user can only access their own preferences
  @odata.draft.enabled
  @cds.redirection.target: true
  @(restrict: [
    { grant: ['READ', 'CREATE', 'UPDATE'], to: 'user', where: 'email = $user.id' },
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }
  ])
  entity UserPreferences as projection on admin.UserPreferences {
    *
  } excluding { 
    // Exclude computed/managed fields from direct editing
    roles, isAdmin, isUser, canDeleteOld, canManageKeys, canManageAWS
  };

  // Convenience view for UI consumption
  @cds.redirection.target: true
  @(Capabilities.DeleteRestrictions: {
    Deletable: false
  })
  @(restrict: [
    { grant: ['READ'], to: 'user' },
    { grant: ['READ'], to: 'admin' },
    
    // Bound action permissions for notification management
    { grant: 'markNotificationSeen', to: 'user' },
    { grant: 'markNotificationSeen', to: 'admin' },
    { grant: 'markNotificationUnseen', to: 'user' },
    { grant: 'markNotificationUnseen', to: 'admin' },
    { grant: 'dismissNotification', to: 'user' },
    { grant: 'dismissNotification', to: 'admin' },
    { grant: 'snoozeNotification', to: 'user' },
    { grant: 'snoozeNotification', to: 'admin' },
    { grant: 'pinNotification', to: 'user' },
    { grant: 'pinNotification', to: 'admin' },
    { grant: 'unpinNotification', to: 'user' },
    { grant: 'unpinNotification', to: 'admin' },
    { grant: 'deleteSecurityNotification', to: 'admin' }
  ])
  @cds.search: { title, message, ownerEmail, eventType, clientIP, userAgent, endpoint, requestId }
  entity MySecurityNotifications as projection on admin.SecurityNotifications {
    ID,
    createdAt,
    type,
    sourceEntity,
    sourceID,
    ownerEmail,
    title,
    message,
    severity,
    eventType,
    eventDate, // Already a real DB field - sortable!
    icon,
    actionable,
    actionText,
    actionUrl,
    // Request context of the source event (read-only; rotation notifications carry none)
    clientIP,
    userAgent,
    endpoint,
    requestId,
    // User state fields - Using cast to ensure proper timestamp type in PostgreSQL
    // These will be populated by afterRead handler from SecurityNotificationUserState
    cast(null as Timestamp) as seenAt : Timestamp,
    cast(null as Timestamp) as dismissedAt : Timestamp, 
    cast(null as Timestamp) as snoozeUntil : Timestamp,
    // Pinned field - populated by afterRead handler, but must be non-virtual for sorting/grouping
    false as pinned : Boolean,
    // Action availability flags - true virtual elements (not persisted, not selected from DB)
    // These exist only in OData metadata and are populated in TypeScript afterRead handler
    virtual null as canPin : Boolean @Core.Computed,
    virtual null as canUnpin : Boolean @Core.Computed,
    virtual null as canMarkSeen : Boolean @Core.Computed,
    virtual null as canMarkUnseen : Boolean @Core.Computed,
    virtual null as canDelete : Boolean @Core.Computed,
    // Computed field for filtering: true if notification is snoozed
    virtual null as isSnoozed : Boolean @Core.Computed,
    // Computed field for filtering: true if notification is seen
    virtual null as isSeen : Boolean @Core.Computed
  };

  // Add bound actions to MySecurityNotifications entity with side effects
  extend entity AdminService.MySecurityNotifications with actions {
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/seenAt',
          'in/modifiedAt',
          'in/canMarkSeen',
          'in/canMarkUnseen'
        ]
      }
    )
    action markNotificationSeen() returns {
      success: Boolean;
      message: String;
    };
    
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/seenAt',
          'in/dismissedAt',
          'in/snoozeUntil',
          'in/modifiedAt',
          'in/canMarkSeen',
          'in/canMarkUnseen'
        ]
      }
    )
    action markNotificationUnseen() returns {
      success: Boolean;
      message: String;
    };
    
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/dismissedAt',
          'in/snoozeUntil',
          'in/seenAt',
          'in/modifiedAt'
        ]
      }
    )
    action dismissNotification() returns {
      success: Boolean;
      message: String;
    };
    
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/snoozeUntil',
          'in/dismissedAt',
          'in/seenAt',
          'in/modifiedAt'
        ]
      }
    )
    action snoozeNotification(snoozeUntil: Timestamp) returns {
      success: Boolean;
      message: String;
    };
    
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/pinned',
          'in/seenAt',
          'in/modifiedAt',
          'in/canPin',
          'in/canUnpin'
        ]
      }
    )
    action pinNotification() returns {
      success: Boolean;
      message: String;
    };
    
    @(
      cds.odata.bindingparameter.name: 'in',
      Common.SideEffects: {
        TargetProperties: [
          'in/pinned',
          'in/seenAt',
          'in/modifiedAt',
          'in/canPin',
          'in/canUnpin'
        ]
      }
    )
    action unpinNotification() returns {
      success: Boolean;
      message: String;
    };
    
    // No side effects: the entity is gone afterwards, so there is nothing to re-read; the
    // Object Page's controller extension (editFlow.onAfterActionExecution) navigates to the list.
    @(cds.odata.bindingparameter.name: 'in')
    action deleteSecurityNotification() returns {
      success: Boolean;
      message: String;
    };
  };
  
  // ========================================
  // API Configuration Management (Simplified for Production)
  // ========================================
  
  @cds.redirection.target
  @(
    restrict: [
      { grant: 'READ', to: 'any' },
      { grant: 'CREATE', to: 'admin' },
      { grant: 'UPDATE', to: 'admin' },
      { grant: 'DELETE', to: 'admin', where: 'isActive = false' }
    ]
  )
  @Fiori.UI.LineItem: [
    { Value: name, Label: '{i18n>common.name}' },
    { Value: version, Label: '{i18n>apiConfigurations.version}' },
    { Value: isActive, Label: '{i18n>common.status}' },
    { Value: deployedAt, Label: '{i18n>apiConfigurations.deployed}' },
    { Value: deployedBy, Label: '{i18n>apiConfigurations.deployedBy}' }
  ]
  @Fiori.UI.SelectionFields: [ isActive, deployedBy ]
  // excluding siemCredentials: that composition's target holds ciphertext/iv/salt/authTag -
  // see the doc comment on SiemCredentials (siem.cds) for why it must never reach OData, and
  // ApiConfigurations grants READ to 'any', so an un-excluded composition would expose it
  // to every authenticated user via $expand or direct navigation.
  entity ApiConfigurations as projection on admin.ApiConfigurations excluding { siemCredentials };
  
  // Add ETag support for optimistic concurrency control
  annotate ApiConfigurations with { modifiedAt @odata.etag };
  
  @readonly
  @(requires: 'admin')
  @Fiori.UI.LineItem: [
    { Value: name, Label: '{i18n>common.name}' },
    { Value: version, Label: '{i18n>apiConfigurations.version}' },
    { Value: deployedAt, Label: '{i18n>apiConfigurations.deployed}' },
    { Value: deployedBy, Label: '{i18n>apiConfigurations.deployedBy}' }
  ]
  // excluding siemCredentials - see the note on the ApiConfigurations projection above;
  // this view selects from ApiConfigurations with no column list, so it inherits the
  // composition too unless excluded here as well.
  entity ActiveConfiguration as projection on admin.ActiveConfiguration excluding { siemCredentials };
  
  @readonly
  @(requires: 'admin')
  @Fiori.UI.LineItem: [
    { Value: name, Label: '{i18n>common.name}' },
    { Value: version, Label: '{i18n>apiConfigurations.version}' },
    { Value: isActive, Label: '{i18n>common.status}' },
    { Value: createdAt, Label: '{i18n>common.created}' },
    { Value: deployedAt, Label: '{i18n>apiConfigurations.deployed}' }
  ]
  @Fiori.UI.SelectionFields: [ createdBy, deployedBy ]
  entity ConfigurationHistory as projection on admin.ConfigurationHistory;

  // ========================================
  // SAP Capacity-Unit Price Maintenance
  // ========================================
  //
  // Hand-maintained master data: the CU->currency price is published only through the
  // S-User-gated price list, never an API (price list: https://www.sap.com/products/
  // technology-platform/price-list/list.btpea.US.html). The per-model GenAI conversion
  // rates are NOT maintained here - they are sourced from ModelCosts (the /v2 discovery
  // data; see sapCapacityService._lookupRate). The price table is temporal - a
  // correction is made by INSERTing a new [dateFrom,dateTo] row - so CRUD is admin-only,
  // the same admin-only shape applied to every other writable entity in this file.

  @odata.draft.enabled: true
  @cds.redirection.target: true
  @(restrict: [
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }
  ])
  entity SapCapacityUnitPrice as projection on admin.SapCapacityUnitPrice;

  annotate SapCapacityUnitPrice with @Capabilities.DeleteRestrictions.Deletable: true;

  annotate SapCapacityUnitPrice with @Capabilities.UpdateRestrictions: {
    Updatable: true,
    NonUpdatableProperties: [
      'createdAt', 'createdBy', 'modifiedAt', 'modifiedBy'
    ]
  };

  // Read-only fixed-values code lists backing the Usage Type / Service Plan dropdowns
  // (SapCapacityUnitPrice @Common.ValueList targets). Admin-readable reference data.
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity SapUsageTypeCodes as projection on admin.SapUsageTypeCodes;

  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity SapServicePlanCodes as projection on admin.SapServicePlanCodes;

  // ========================================
  // SAP Invoice Reconciliation (Task 13)
  // ========================================
  //
  // Administrator-facing: sums the per-request SAP-native fields already recorded on
  // ApiKeyUsage (capacityUnits, sapCost per sapCostCurrency, genAiTokens, cache tokens) over a
  // billing period and, given the operator-entered SAP invoice line items for that same
  // period, backs out the implied calibration factors (impliedCuFactor,
  // impliedCacheReadFactor, impliedCacheWriteFactor). These are SUGGESTIONS only - read-only,
  // it never writes anything back. The operator sets sap_cache_*_token_billing_factor in
  // api_config.json themselves, after the SAP inquiry (spec Sec11.3). Hourly-provisioning line
  // items (Baseline CU, Infer-S Node Hour, Grounding, Observability) are tenant overhead with
  // no representation on ApiKeyUsage, so they never enter this comparison (spec Sec3.4).
  @(requires: 'admin')
  function reconcileInvoice(
    from: Timestamp,
    to: Timestamp,
    invoiceGenAiTokens: Decimal(20,4),
    invoiceCapacityUnits: Decimal(20,6),
    invoiceCacheReadInputTokens: Decimal(20,4),
    invoiceCacheWriteInputTokens: Decimal(20,4),
    tenant: String(100)   // optional: only that SAP tenant's (subaccount's) rows; null = all
  ) returns {
    capacityUnits: Decimal(20,6);
    sapCostByCurrency: array of {
      currency: String(3);
      amount: Decimal(20,6);
    };
    capturedGenAiTokens: Decimal(20,4);
    capturedCacheReadInputTokens: Decimal(20,4);
    capturedCacheWriteInputTokens: Decimal(20,4);
    impliedCuFactor: Decimal(20,6);
    impliedCacheReadFactor: Decimal(20,6);
    impliedCacheWriteFactor: Decimal(20,6);
  };

  // ========================================
  // Custom Types for Complex Returns
  // ========================================
  
  type ApiKeyUsageItem : {
    keyId: UUID;
    keyName: String;
    isServiceKey: Boolean;   // the admin service key: cockpit usage on behalf of users
    totalRequests: Integer;
    totalTokens: Integer;
    totalCost: Decimal;
    errorRate: Decimal;
  };
  
  type AwsCredentialUsageItem : {
    credentialId: UUID;
    userId: String;
    totalRequests: Integer;
    totalTokens: Integer;
    totalCost: Decimal;
    errorRate: Decimal;
  };
  
  type ProviderUsageItem : {
    provider: String;
    totalRequests: Integer;
    totalTokens: Integer;
    avgResponseTime: Integer;
    errorRate: Decimal;
  };
  
  type TeamUsageItem : {
    teamId: UUID; teamName: String; totalRequests: Integer; totalTokens: Integer; totalCost: Decimal; uniqueUsers: Integer; lastActivity: Timestamp;
  };

  // Connection (external provider) spend, one row per connection, provider and list-price currency;
  // the unpriced requests of a connection land under currency null.
  type ConnectionUsageItem : {
    connection: String;
    provider: String;
    currency: String(3);
    totalRequests: Integer;
    totalTokens: Integer;
    totalListCost: Decimal;
    unpricedRequests: Integer;
  };

  // SAP Capacity-Unit billing for the requested period. One row per credential (API key or AWS
  // credential) and currency: the token and capacity-unit figures are currency-neutral, the cost is
  // never summed across currencies; rows without a price yet have currency null. Connection
  // (external provider) rows carry no SAP figures and are left out.
  type SapBillingCredentialItem : {
    credentialType: String(13);   // 'apiKey' | 'awsCredential'
    credentialId: String(36);
    name: String;
    sapCostCurrency: String(3);
    totalRequests: Integer;
    totalImageInputTokens: Integer64; totalImageOutputTokens: Integer64;
    totalAudioInputTokens: Integer64; totalAudioOutputTokens: Integer64;
    totalGenAiTokens: Decimal(16,4); totalCapacityUnits: Decimal(16,6); totalSapCost: Decimal(14,6);
  };
  // Priced rows per team and currency over both usage tables; platform admins only (else empty).
  type SapBillingTeamItem : {
    teamId: UUID; teamName: String; sapCostCurrency: String(3);
    totalRequests: Integer; totalGenAiTokens: Decimal(16,4); totalCapacityUnits: Decimal(16,6); totalSapCost: Decimal(14,6);
  };

  type UsageStatisticsResult : {
    sapBilling: { credentials: array of SapBillingCredentialItem; teams: array of SapBillingTeamItem; };
    apiKeyUsage: array of ApiKeyUsageItem;
    awsCredentialUsage: array of AwsCredentialUsageItem;
    providerUsage: array of ProviderUsageItem;
    teamUsage: array of TeamUsageItem;
    connectionUsage: array of ConnectionUsageItem;
    connectionNames: array of String(31);   // connections with external usage in the period, whatever the connection filter
  };

  // ========================================
  // Custom Actions and Functions
  // ========================================
  
  // API Key Actions
  action createApiKey(
    name: String,
    email: String,
    permissions: array of String,
    rateLimits: {
      requestsPerMinute: Integer;
      requestsPerHour: Integer;
      requestsPerDay: Integer;
    },
    teamId: UUID
  ) returns {
    id: UUID;
    ![key]: String;
    maskedKey: String;
    name: String;
    email: String;
    isActive: Boolean;
    createdAt: Timestamp;
  };
  
  // Keep these actions for potential programmatic use, but remove from UI
  // Only an administrator may change the active state of an API key.
  @(requires: 'admin')
  action disableApiKey(keyId: UUID) returns {
    success: Boolean;
    message: String;
  };

  @(requires: 'admin')
  action enableApiKey(keyId: UUID) returns {
    success: Boolean;
    message: String;
  };
  
  action deleteApiKey(keyId: UUID) returns {
    success: Boolean;
    message: String;
  };
  
  
  @(requires: 'admin')
  action disableApiKeysByEmail(email: String) returns {
    success: Boolean;
    disabledCount: Integer;
    message: String;
  };

  action updateApiKeyValue(
    keyId: UUID,
    newKey: String
  ) returns {
    success: Boolean;
    message: String;
  };
  
  action validateApiKey(![key]: String) returns {
    isValid: Boolean;
    keyInfo: {
      id: UUID;
      name: String;
      email: String;
      isActive: Boolean;
      permissions: array of String;
    };
  };
  
  // AWS Credentials Actions
  action createAwsCredentials(
    userId: String,
    email: String,
    name: String,
    description: String,
    expiresAt: Timestamp,
    permissions: array of String,
    teamId: UUID
  ) returns {
    id: UUID; 
    accessKeyId: String;
    secretAccessKey: String;  // Only returned once!
    region: String;
    sapAiRegion: String;
    expiresAt: Timestamp;
  };
  
  
  
  // Gateway Validation Actions
  // Simple lookup endpoints for gateway service to validate credentials
  
  @(restrict: [
    { grant: ['EXECUTE'], to: 'gateway' },
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  function getApiKeyByKey(
    ![key]: String(128)
  ) returns {
    found: Boolean;
    keyInfo: {
      id: UUID;
      name: String;
      email: String;
      isActive: Boolean;
      permissions: array of String;
      lastUsed: Timestamp;
    };
  };

  @(restrict: [
    { grant: ['EXECUTE'], to: 'gateway' },
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  function getAwsCredentialByAccessKeyId(
    accessKeyId: String(20)
  ) returns {
    found: Boolean;
    credentialInfo: {
      id: UUID;
      userId: String;
      name: String;
      isActive: Boolean;
      permissions: array of String;
      region: String;
      expiresAt: Timestamp; 
      lastUsed: Timestamp;
      accessKeyId: String;
      secretAccessKey: String;
      secretHash: String;
    };
  };
  
  // Configuration Actions (Simplified Production-Ready)
  @(requires: 'admin')
  action createConfiguration(
    name: String,
    configData: String,  // JSON string
    description: String
  ) returns {
    success: Boolean;
    configId: UUID;
    version: String;
    checksum: String;
    errors: array of String;
    warnings: array of String;
  };
  
  @(requires: 'admin')
  action activateConfiguration(
    configId: UUID
  ) returns {
    success: Boolean;
    version: String;
    checksum: String;
    activatedAt: Timestamp;
    error: String;
  };
  
  @(requires: 'admin')
  action rollbackConfiguration(
    reason: String
  ) returns {
    success: Boolean;
    rolledBackFrom: String;
    rolledBackTo: String;
    reason: String;
    rolledBackAt: Timestamp;
    error: String;
  };
  
  @(requires: 'admin')
  action validateConfiguration(configData: String) returns {
    valid: Boolean;
    errors: array of String;
    warnings: array of String;
  };
  
  // The api_config.json the installation ships, for the cockpit's "Compare with defaults".
  // available is false when the file cannot be read; configData is then null.
  @(requires: 'admin')
  function getShippedConfiguration() returns {
    available: Boolean;
    configData: String;  // JSON configuration
  };

  // Gateway service endpoint - simplified
  @(restrict: [
    { grant: ['EXECUTE'], to: 'gateway' },
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  function getActiveConfiguration() returns {
    success: Boolean;
    data: {
      id: UUID;
      version: String;
      configData: String;  // JSON configuration
      checksum: String;
      deployedAt: Timestamp;
      deployedBy: String;
    };
    error: String;
  };
  
  @(requires: 'admin')
  action getConfigurationHistory(
    limit: Integer
  ) returns {
    success: Boolean;
    history: array of {
      id: UUID;
      name: String;
      version: String;
      isActive: Boolean;
      deployedAt: Timestamp;
      deployedBy: String;
      rollbackReason: String;
      createdAt: Timestamp;
      createdBy: String;
      checksum: String;
    };
    total: Integer;
    error: String;
  };
  
  @(requires: 'admin')
  action getConfigurationStatus() returns {
    success: Boolean;
    status: {
      timestamp: String;
      eventPublishing: Boolean;
      activeConfig: {
        hasActiveConfig: Boolean;
        version: String;
        deployedAt: Timestamp;
        checksum: String;
      };
    };
    error: String;
  };

  // Logging switches and levels outside the configuration versions (services/loggingSettings.ts,
  // srv/admin-service-logging-settings.ts): laid over the active configuration whenever it is handed
  // to the gateway; the configuration versions never change because of them. Null means "as the
  // configuration says"; entries that have run out are left out. The configuration* fields are the
  // active configuration's own values; environmentFixed is what the last gateway start reported
  // (environmentReported false: no gateway has reported yet). warning is set when the settings were
  // saved but the gateway could not be told now.
  type LoggingSettingsResult : {
    logStorageEnabled: Boolean;
    payloadCaptureEnabled: Boolean;
    defaultLevel: String(5);
    defaultLevelUntil: Timestamp;
    componentLevels: array of { component: String(80); level: String(5); until: Timestamp; };
    configurationLogStorageEnabled: Boolean;
    configurationPayloadCaptureEnabled: Boolean;
    // The admin's own seal key (@libs/trace-seal): strong, missing, too-short or publicly-known.
    traceKeyStatus: String;
    configurationDefaultLevel: String(5);
    configurationComponentLevels: array of { component: String(80); level: String(5); };
    // The lowest level the Logs page stores (observability.gateway_log.min_level, INFO when not set).
    configurationStoredLevel: String(5);
    environmentReported: Boolean;
    environmentReportedAt: Timestamp;
    environmentFixed: array of { variable: String(40); value: String(100); };
    // Whether the gateway writes payload files (PAYLOAD_LOGGING_ENABLED, else payload_logging_enabled).
    payloadFileLoggingEnabled: Boolean;
    warning: String;
  };

  @(requires: 'admin')
  function getLoggingSettings() returns LoggingSettingsResult;

  // The component names of the stored gateway log, each once, sorted without regard to case: the
  // Switches and levels tab suggests them for a component level (srv/admin-service-logging-settings.ts).
  @(requires: 'admin')
  function gatewayLogComponents() returns array of String(80);

  // Replaces the settings (no merge). componentLevels: JSON { "<component>": { "level": "DEBUG", "minutes": 30 } },
  // minutes optional. Levels ERROR, WARN, INFO, DEBUG, TRACE; minutes 1 to 1440.
  @(requires: 'admin')
  action setLoggingSettings(
    logStorageEnabled: Boolean,
    payloadCaptureEnabled: Boolean,
    defaultLevel: String,
    defaultLevelMinutes: Integer,
    componentLevels: LargeString
  ) returns LoggingSettingsResult;

  @(requires: 'admin')
  action resetLoggingSettings() returns LoggingSettingsResult;

  // Empties what is stored of the gateway's log (srv/admin-service-log-delete.ts). what: `log`, the
  // gateway log; `traces`, the payload traces and raw traces; `all`, all of them; any other value is
  // refused with 400 and deletes nothing. logEntries counts the log entries removed, traces the requests
  // removed (a raw-captured request counts once), deleted their sum; one audit event
  // `logging.stored.delete` is written per call that deleted.
  @(requires: 'admin')
  action deleteStoredLogs(what: String) returns { deleted: Integer; logEntries: Integer; traces: Integer; };

  // Opens one payload trace (srv/admin-service-traces.ts): a masked trace's prompt and answer as
  // stored; for a trace that was not masked its sealed prompt, opened, with the audit event
  // `payload.trace.open`. problem: `keys-differ` (sealed with another METADATA_ENCRYPTION_KEY) or
  // `malformed`; then prompt is null and the event's outcome is failure. 404 for an unknown ID.
  @(requires: 'admin')
  function openPayloadTrace(ID: String) returns {
    masked  : Boolean;
    prompt  : LargeString;
    answer  : LargeString;
    problem : String;
  };

  // Opens one stage of a raw trace, with the audit event `raw.trace.open` (actor, request id, stage
  // name; never the content). content is the stage's JSON text, its leading bytes when cut is true.
  // problem as for openPayloadTrace. 404 for an unknown ID or a stage the trace does not have.
  @(requires: 'admin')
  function openRawStage(ID: String, stage: String) returns {
    stage   : String;
    content : LargeString;
    cut     : Boolean;
    problem : String;
  };

  // Starts a raw capture session (srv/admin-service-raw-capture.ts): the requests of the API keys
  // (ApiKeys or AwsCredentials IDs) and of every credential the e-mail addresses own now are captured
  // raw for 15, 60 or 240 minutes (at most payload_capture.raw.max_duration_minutes); a credential
  // created later is not included. 400 without any key or address, for another duration, an empty
  // reason, an unknown key or an address that owns no credential; 503 when Valkey cannot be reached.
  // credentialCount is the number of credentials; keyWarning is set when METADATA_ENCRYPTION_KEY is
  // missing, short or publicly known. Audit event `raw.capture.start`.
  @(requires: 'admin')
  action startRawCapture(apiKeyIds: array of String, emails: array of String, minutes: Integer, reason: String) returns {
    ID              : String;
    endsAt          : Timestamp;
    credentialCount : Integer;
    keyWarning      : String;
  };

  // Stops a running session; 404 for an unknown ID, 409 when it has ended, 503 without Valkey.
  // Audit event `raw.capture.stop`.
  @(requires: 'admin')
  action stopRawCapture(ID: String);

  // The sessions running now, earliest end first (the cockpit's bar).
  @(requires: 'admin')
  function activeRawCapture() returns array of {
    ID           : String;
    endsAt       : Timestamp;
    startedBy    : String;
    keyCount     : Integer;
    addressCount : Integer;
  };

  @(requires: 'admin')
  action setSiemCredential(configurationId: UUID, name: String, value: String) returns {
    success : Boolean;
    error   : String;
  };

  @(requires: 'admin')
  action deleteSiemCredential(configurationId: UUID, name: String) returns {
    success : Boolean;
    error   : String;
  };

  // Metadata only - never the value, never the ciphertext.
  @(requires: 'admin')
  action listSiemCredentials(configurationId: UUID) returns array of {
    name       : String;
    updatedAt  : Timestamp;
    updatedBy  : String;
    maskedHint : String;
  };

  // Reports SiemCredentials rows nothing can reach any more - see credentialSweep.ts. Never
  // deletes, never returns a value or ciphertext.
  @(requires: 'admin')
  action findOrphanedSiemCredentials() returns array of {
    configurationId   : UUID;
    configurationName : String;
    name              : String;
    reason            : String;
    updatedAt         : Timestamp;
    updatedBy         : String;
  };

  // Deletes exactly the caller-specified (configurationIds[i], names[i]) pairs - an operator
  // confirms exactly what goes. Irreversible: a credential value can never be read back.
  @(requires: 'admin')
  action deleteOrphanedSiemCredentials(names: array of String, configurationIds: array of UUID) returns {
    success : Boolean;
    deleted : Integer;
    error   : String;
  };

  // Analytics and Reporting Functions
  // Changed from action to function since it's read-only (no side effects)
  function getUsageStatistics(
    startDate: Date,
    endDate: Date,
    granularity: String,  // hour, day, week, month
    teamId: UUID,         // optional: only that team's rows (platform admin or an admin of the team)
    tenant: String(100),  // optional: only that SAP tenant's rows (Connection rows stay); null = all
    connection: String(31) // optional: only that Connection's external rows (SAP rows stay); null = all
  ) returns UsageStatisticsResult;
  
  @(requires: 'admin')
  action getSecurityEvents(
    startDate: DateTime,
    endDate: DateTime,
    severity: String
  ) returns array of {
    eventType: String;
    severity: String;
    count: Integer;
    lastOccurrence: DateTime;
    affectedCredentials: Integer;
  };
  
  @(restrict: [
    { grant: ['EXECUTE'], to: 'gateway' },
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  action processUsageEvents(
    events: array of {
      requestId: String;
      timestamp: Integer;
      authType: String;
      credentialId: String;
      provider: String;
      model: String;
      inputTokens: Integer;
      outputTokens: Integer;
      responseTime: Integer;
      statusCode: Integer;
      endpoint: String;
      // Every optional field the gateway's UsageEvent carries: CAP rejects the whole call with
      // 400 for any member a struct does not declare.
      cacheCreationInputTokens: Integer;
      cacheReadInputTokens: Integer;
      imageInputTokens: Integer;
      imageOutputTokens: Integer;
      audioInputTokens: Integer;
      audioOutputTokens: Integer;
      usageEstimated: Boolean;
      onBehalfOf: String(255); // the cockpit user a service key acted for (Grounding); honoured for service keys only
      teamId: String;
      unit: String(6);         // tokens | cells | units
      userAgent: String;
      tools: array of {
        identity: String;
        facet: String;
        count: Integer;
        decision: String;
        reason: String;
      };
    }
  ) returns {
    processed: Integer;
    status: String;
  };
  
  // ========================================
  // Debug Actions
  // ========================================
  
  action whoami() returns {
    user: String;
    roles: array of String;
    attr: String;
    isAdmin: Boolean;
    isUser: Boolean;
    deployTarget: String;
    isTeamAdmin: Boolean;
  };

  // ========================================
  // Cache Invalidation Actions
  // ========================================
  
  @(restrict: [
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  action invalidateCache(
    credentialId: String,
    authType: String,  // 'api_key' or 'aws_credential'
    reason: String
  ) returns {
    success: Boolean;
    message: String;
    invalidated: Integer;
  };
  
  @(restrict: [
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  action clearCachePattern(
    pattern: String,
    reason: String
  ) returns {
    success: Boolean;
    message: String;
    cleared: Integer;
  };
  
  // ========================================
  // Token-Based Validation Actions
  // ========================================
  
  action createValidationToken(
    accessKeyId: String,
    signature: String,
    clientIp: String,
    method: String,
    endpoint: String,
    headers: String  // JSON string
  ) returns {
    token: String;
    expiresAt: Integer;
    requestId: String;
  };
  
  action validateTokenBasedRequest(
    token: String
  ) returns {
    valid: Boolean;
    credentialInfo: String;  // JSON string
    error: String;
  };
  
  // Cache and Health Actions
  action getCacheStats() returns {
    validationCache: {
      size: Integer;
      hitRate: Decimal;
      missRate: Decimal;
      evictions: Integer;
    };
    secretCache: {
      size: Integer;
      ttl: Integer;
    };
    uptime: Integer;
    memoryUsage: String;  // JSON string
  };
  
  action invalidateValidationCache() returns {
    cleared: Boolean;
    stats: String;  // JSON string
  };
  
  action health() returns {
    status: String;
    services: {
      database: String;
      cache: String;
      validation: String;
    };
    timestamp: String;
  };

  // Security Event Actions
  @(restrict: [
    { grant: ['EXECUTE'], to: 'gateway' },
    { grant: ['EXECUTE'], to: 'admin' }
  ])
  action logSecurityEvent(
    credentialId: String,
    authType: String,  // 'api_key' or 'aws_credentials'
    eventType: String, // 'failed_auth', 'suspicious_activity', etc.
    severity: String,  // 'low', 'medium', 'high', 'critical'
    description: String,
    clientIP: String,
    userAgent: String,
    endpoint: String,
    requestId: String,
    actionTaken: String
  ) returns {
    success: Boolean;
    message: String;
  };
  
  action getValidationMetrics() returns {
    totalValidations: Integer;
    successfulValidations: Integer;
    failedValidations: Integer;
    avgResponseTime: Integer;
    cacheHitRate: Decimal;
    topFailureReasons: array of {
      reason: String;
      count: Integer;
    };
    suspiciousActivity: array of {
      type: String;
      count: Integer;
      severity: String;
    };
  };

  // ========================================
  // Security Notification Management Actions
  // ========================================

  // Notification management actions
  action dismissNotification(notificationID: UUID) returns {
    success: Boolean;
    message: String;
  };

  action markNotificationSeen(notificationID: UUID) returns {
    success: Boolean;
    message: String;
  };

  action snoozeNotification(
    notificationID: UUID,
    snoozeUntil: Timestamp
  ) returns {
    success: Boolean;
    message: String;
  };

  action pinNotification(
    notificationID: UUID,
    pinned: Boolean
  ) returns {
    success: Boolean;
    message: String;
  };

  // Notification population action (development/admin use)
  @(requires: 'admin')
  action populateSecurityNotifications() returns {
    success: Boolean;
    message: String;
    notificationsCreated: Integer;
  };

  // Delete security notification (admin only, configurable minimum age)
  @(requires: 'admin')
  action deleteSecurityNotification(notificationID: UUID) returns {
    success: Boolean;
    message: String;
  };

  // ========================================
  // Bulk Actions for List Report
  // ========================================

  // Bulk action to mark multiple notifications as seen
  action bulkMarkNotificationsSeen(IDs: array of UUID) returns {
    success: Boolean;
    updated: Integer;
    message: String;
  };

  // Bulk action to delete multiple notifications (admin only, configurable minimum age)
  @(requires: 'admin')
  action bulkDeleteSecurityNotifications(IDs: array of UUID) returns {
    success: Boolean;
    updated: Integer;
    failed: Integer;
    message: String;
  };

  // User preferences management actions
  action getCurrentUserPreferences() returns {
    // User identity
    email: String;
    displayName: String;
    
    // Role-based capabilities
    isAdmin: Boolean;
    isUser: Boolean;
    canDeleteOld: Boolean;
    canManageKeys: Boolean;
    canManageAWS: Boolean;
    isTeamAdmin: Boolean;
    
    // UI preferences
    sidePanelCollapsed: Boolean;
    theme: String;
    density: String;
    tablePageSize: Integer;
    language: String;
    
    // App preferences
    defaultNotificationFilter: String;
    showDismissedNotifications: Boolean;
    autoMarkAsSeenOnView: Boolean;
    
    // Usage analytics preferences
    analyticsTimePeriod: String;
    analyticsCustomRange: String;
  };

  action updateUserPreference(
    key: String,
    value: String
  ) returns {
    success: Boolean;
    message: String;
  };

  // ========================================
  // Model Library and Entitlements & Quotas
  // ========================================
  //
  // LibraryModels is the snapshot of the gateway's /v1/models list (modelCostService.
  // upsertLibrarySnapshot). Reads are filtered per caller in admin-service-library.ts:
  // a user sees only the effective set of their assigned catalog (or the default minus its
  // exclusions); admins see everything. Catalogs form a two-level hierarchy (admin catalogs
  // and the default as parents, user catalogs as children); members are maintained through
  // the bound actions, never by deep insert (see modelEntitlementService.ts).

  @readonly
  @cds.search: { displayName, modelId, description, provider }
  entity LibraryModels as projection on admin.LibraryModels;

  @(restrict: [
    // A bound action is authorized against the entity's own @restrict with the action name as
    // the event, so every action has to be granted here as well - the @(requires: 'admin') on
    // excludeModels/includeModels is what still keeps plain users out of those two.
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE', 'addModels', 'removeModels', 'excludeModels', 'includeModels'], to: 'admin' },
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE', 'addModels', 'removeModels'], to: 'user' }   // rows and columns narrowed in before-handlers
  ])
  entity ModelCatalogs as projection on admin.ModelCatalogs;

  @readonly
  entity ModelCatalogMembers as projection on admin.ModelCatalogMembers;

  @readonly
  entity ModelCatalogExclusions as projection on admin.ModelCatalogExclusions;

  // Legacy: drained into Users.entitlementCatalog by the startup migration
  // (usersService.migrateCatalogAssignments); stays declared, empty, for one release.
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity ModelCatalogAssignments as projection on admin.ModelCatalogAssignments;

  @readonly
  entity ModelPrices as projection on admin.ModelCosts {
    ID, model, displayName, dateFrom, dateTo, inputCost, outputCost,
    cacheReadInputCost, cacheCreationInputCost, imageOutputCost, audioInputCost, audioOutputCost,
    provider, version, source, currency, createdAt, createdBy
  };

  type PruneResult { prunedFromChildren : Integer; }
  type ConfigContext {
    override         : LargeString;   // JSON of models.overrides.<modelId> or null
    providerSettings : LargeString;   // JSON of providers.<provider> or null
    cuFactor         : Decimal(10,5);
    cuFactorSource   : String(8);     // config | default
    productive       : Boolean;
  }
  type ManualPriceResult {
    ID : UUID; model : String(100); inputCost : Decimal(10,6); outputCost : Decimal(10,6);
    cacheReadInputCost : Decimal(10,6); cacheCreationInputCost : Decimal(10,6);
    imageOutputCost : Decimal(10,6);
    audioInputCost : Decimal(10,6); audioOutputCost : Decimal(10,6);
    source : String(8); dateFrom : Timestamp;
  }

  extend entity AdminService.LibraryModels with actions {
    @(requires: 'admin')
    action setPrice(inputCost : Decimal(10,6), outputCost : Decimal(10,6),
                    cacheReadInputCost : Decimal(10,6), cacheCreationInputCost : Decimal(10,6),
                    imageOutputCost : Decimal(10,6),
                    audioInputCost : Decimal(10,6), audioOutputCost : Decimal(10,6)) returns ManualPriceResult;
    @(requires: 'admin')
    action revertToSapPrice() returns ManualPriceResult;
    function configContext() returns ConfigContext;
    @(requires: 'admin')
    function fetchDeployments() returns array of {
      id : String; status : String; configurationId : String; configurationName : String;
      createdAt : String; deploymentUrl : String; modelVersion : String;
    };
    @(requires: 'admin')
    action deploy() returns { deploymentId : String; status : String; configurationId : String; reusedConfiguration : Boolean; };
  };

  extend entity AdminService.ModelCatalogs with actions {
    action addModels(modelIds : array of String) returns { added : Integer; prunedFromChildren : Integer; };
    action removeModels(modelIds : array of String) returns { removed : Integer; prunedFromChildren : Integer; };
    @(requires: 'admin')
    action excludeModels(modelIds : array of String, reason : String) returns { excluded : Integer; prunedFromChildren : Integer; };
    @(requires: 'admin')
    action includeModels(modelIds : array of String) returns { included : Integer; };
  };

  @(requires: 'admin')
  action refreshModelLibrary() returns { models : Integer; deployments : Integer; absent : Integer; };

  function myEntitlement() returns {
    catalog  : { ID : UUID; name : String; isDefault : Boolean; };
    modelIds : array of String;
    unrestricted : Boolean;
  };

  @(requires: 'admin')
  action assignCatalog(email : String, catalogId : UUID) returns PruneResult;
  @(requires: 'admin')
  action unassignCatalog(email : String) returns PruneResult;
  @(requires: 'admin')
  function libraryUsers() returns array of { email : String; displayName : String; status : String; catalogId : UUID; catalogName : String; };

  @(requires: 'admin')
  function deploymentStatus(deploymentId : String) returns { status : String; deploymentUrl : String; };

  // ========================================
  // Users & quotas (spec §4)
  // ========================================
  type QuotaLimits {
    requestsPerMinute : Integer; spendPerDay : Decimal(12,4); spendPerWeek : Decimal(12,4); spendPerMonth : Decimal(12,4);
    tokensPerDay : Integer64; tokensPerWeek : Integer64; tokensPerMonth : Integer64;
  }
  type QuotaLimitSources {
    requestsPerMinute : String(9); spendPerDay : String(9); spendPerWeek : String(9); spendPerMonth : String(9);
    tokensPerDay : String(9); tokensPerWeek : String(9); tokensPerMonth : String(9);
  }
  type QuotaWindowUsage { requests : Integer; tokens : Integer64; sapCost : Decimal(12,6); }
  type QuotaStatus {
    email : String(255); status : String(12); roles : array of String;
    limits : QuotaLimits; limitSource : QuotaLimitSources; quotaProfileName : String(100); sapCostCurrency : String(3);
    used : { minuteRequests : Decimal(10,2); day : QuotaWindowUsage; week : QuotaWindowUsage; month : QuotaWindowUsage; };
    remaining : { spendDay : Decimal(12,6); spendWeek : Decimal(12,6); spendMonth : Decimal(12,6);
                  tokensDay : Integer64; tokensWeek : Integer64; tokensMonth : Integer64; };
    resetsAt : { day : Timestamp; week : Timestamp; month : Timestamp; };
    quotaResetAt : Timestamp; lastSeenAt : Timestamp;
    toolPolicy : { name : String(100); mode : String(10); };
  }
  // The home screen's key-metric tiles (usageSummaryService): this calendar month, UTC. `sapCost` is
  // the total in `sapCostCurrency` only; other currencies with cost this month are named, not summed.
  type UsageSummary {
    scope : String(4);            // 'self' (the caller's own usage) or 'all' (every user; administrators)
    monthStart : Date;
    requests : Integer64; tokens : Integer64; users : Integer;
    sapCost : Decimal(14,6); externalCost : Decimal(14,6); sapCostCurrency : String(3); otherCurrencies : array of String(3);
  }
  type UserLifecycleResult {
    email : String(255); status : String(12);
    lockedApiKeys : Integer; lockedAwsCredentials : Integer; restoredApiKeys : Integer; restoredAwsCredentials : Integer;
    cacheInvalidated : Boolean;
  }
  type QuotaResetResult { email : String(255); ok : Boolean; message : String; quotaResetAt : Timestamp; }
  type CounterRebuildResult { email : String(255); ok : Boolean; buckets : Integer; message : String; }

  @odata.draft.enabled
  @cds.redirection.target: true
  @(Capabilities: { InsertRestrictions: { Insertable: false }, DeleteRestrictions: { Deletable: false } })
  @(restrict: [
    { grant: ['READ', 'UPDATE', 'deactivate', 'reactivate', 'resetQuota'], to: 'admin' }
  ])
  entity Users as projection on admin.Users {
    *,
    // usage figures and effective limits from userQuotaService.status (afterReadUsers), never persisted
    virtual null as usedRequestsMinute : Decimal(10,2) @Core.Computed,
    // the currency every spend figure and spend limit below is denominated in (the active SAP
    // capacity-unit price's currency); the users-app's @Measures.ISOCurrency on the used-spend
    // figures points here. The effective limits carry their own copy that is null when the limit
    // is null: Fiori Elements renders a unit beside an empty amount, and "USD" alone in a limit
    // column reads as a broken value rather than "unlimited".
    virtual null as sapCostCurrency : String(3) @Core.Computed,
    // The assigned quota profile's name (null when the user carries none). The association itself
    // is written ONLY by assignQuotaProfile/unassignQuotaProfile - the draft's read-only guard
    // refuses a PATCH of quotaProfile_ID (admin-service-users.ts).
    virtual null as quotaProfileName : String(100) @Core.Computed,
    // the value that applies when the constraint is empty, and where it comes from (spec §4.2)
    virtual null as requestsPerMinuteDefaultText : String(60) @Core.Computed,
    virtual null as spendPerDayDefaultText : String(60) @Core.Computed,
    virtual null as spendPerWeekDefaultText : String(60) @Core.Computed,
    virtual null as spendPerMonthDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerDayDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerWeekDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerMonthDefaultText : String(60) @Core.Computed,
    virtual null as effectiveSpendPerDayCurrency : String(3) @Core.Computed,
    virtual null as effectiveSpendPerWeekCurrency : String(3) @Core.Computed,
    virtual null as effectiveSpendPerMonthCurrency : String(3) @Core.Computed,
    virtual null as usedSpendDay : Decimal(12,6) @Core.Computed,
    virtual null as usedSpendWeek : Decimal(12,6) @Core.Computed,
    virtual null as usedSpendMonth : Decimal(12,6) @Core.Computed,
    virtual null as usedTokensDay : Integer64 @Core.Computed,
    virtual null as usedTokensWeek : Integer64 @Core.Computed,
    virtual null as usedTokensMonth : Integer64 @Core.Computed,
    virtual null as effectiveRequestsPerMinute : Integer @Core.Computed,
    virtual null as effectiveSpendPerDay : Decimal(12,4) @Core.Computed,
    virtual null as effectiveSpendPerWeek : Decimal(12,4) @Core.Computed,
    virtual null as effectiveSpendPerMonth : Decimal(12,4) @Core.Computed,
    virtual null as effectiveTokensPerDay : Integer64 @Core.Computed,
    virtual null as effectiveTokensPerWeek : Integer64 @Core.Computed,
    virtual null as effectiveTokensPerMonth : Integer64 @Core.Computed,
    virtual null as limitSourceRequestsPerMinute : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerDay : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerWeek : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerMonth : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerDay : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerWeek : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerMonth : String(9) @Core.Computed,
    virtual null as resetsAtDay : Timestamp @Core.Computed,
    virtual null as resetsAtWeek : Timestamp @Core.Computed,
    virtual null as resetsAtMonth : Timestamp @Core.Computed,
    virtual null as criticalitySpendDay : Integer @Core.Computed,
    virtual null as criticalitySpendWeek : Integer @Core.Computed,
    virtual null as criticalitySpendMonth : Integer @Core.Computed,
    virtual null as criticalityTokensDay : Integer @Core.Computed,
    virtual null as criticalityTokensWeek : Integer @Core.Computed,
    virtual null as criticalityTokensMonth : Integer @Core.Computed,
    virtual null as canDeactivate : Boolean @Core.Computed,
    virtual null as canReactivate : Boolean @Core.Computed,
    // Plan B (the Fiori app) criticality for the status field: 3 = active (positive), 1 = deactivated
    // (critical); set in afterReadUsers alongside canDeactivate/canReactivate.
    virtual null as statusCriticality : Integer @Core.Computed,
    apiKeys : Association to many ApiKeys on apiKeys.email = $self.email,
    awsCredentials : Association to many AwsCredentials on awsCredentials.email = $self.email
  } actions {
    action deactivate(reason : String(500)) returns UserLifecycleResult;
    action reactivate() returns UserLifecycleResult;
    action resetQuota() returns QuotaResetResult;
  };

  // A named set of the seven limits an administrator assigns per user (spec 2026-09-08 §2). Sits
  // between the user's own values and platform.quotas; the name is unique and trimmed, the window
  // order is enforced like a user's own constraints, and a profile that is still assigned cannot be
  // deleted (admin-service-quota-profiles.ts).
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }])
  entity QuotaProfiles as projection on admin.QuotaProfiles;

  @readonly
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity UserCredentials as projection on admin.UserCredentials;

  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity UserQuotaStatus {
    key email : String(255); status : String(12); lastSeenAt : Timestamp; quotaResetAt : Timestamp;
    requestsPerMinute : Integer; spendPerDay : Decimal(12,4); spendPerWeek : Decimal(12,4); spendPerMonth : Decimal(12,4);
    tokensPerDay : Integer64; tokensPerWeek : Integer64; tokensPerMonth : Integer64;
    sapCostCurrency : String(3); quotaProfileName : String(100);
    limitSourceRequestsPerMinute : String(9); limitSourceSpendPerDay : String(9); limitSourceSpendPerWeek : String(9); limitSourceSpendPerMonth : String(9);
    limitSourceTokensPerDay : String(9); limitSourceTokensPerWeek : String(9); limitSourceTokensPerMonth : String(9);
    usedRequestsMinute : Decimal(10,2); usedSpendDay : Decimal(12,6); usedSpendWeek : Decimal(12,6); usedSpendMonth : Decimal(12,6);
    usedTokensDay : Integer64; usedTokensWeek : Integer64; usedTokensMonth : Integer64;
    remainingSpendDay : Decimal(12,6); remainingSpendWeek : Decimal(12,6); remainingSpendMonth : Decimal(12,6);
    remainingTokensDay : Integer64; remainingTokensWeek : Integer64; remainingTokensMonth : Integer64;
    resetsAtDay : Timestamp; resetsAtWeek : Timestamp; resetsAtMonth : Timestamp;
  };

  @(requires: 'admin') action deactivateUser(email : String(255), reason : String(500)) returns UserLifecycleResult;
  @(requires: 'admin') action reactivateUser(email : String(255)) returns UserLifecycleResult;
  @(requires: 'admin') action resetUserQuotas(emails : array of String) returns array of QuotaResetResult;
  @(requires: 'admin') action rebuildUsageCounters(emails : array of String) returns array of CounterRebuildResult;
  @(requires: 'admin') action setUserConstraints(email : String(255), constraints : QuotaLimits) returns Users;
  // The ONLY write path for Users.quotaProfile_ID: both audit, republish the user's quota document
  // and invalidate their credential cache (spec 2026-09-08 §3).
  @(requires: 'admin') action assignQuotaProfile(email : String(255), profileId : UUID) returns Users;
  @(requires: 'admin') action unassignQuotaProfile(email : String(255)) returns Users;
  @(requires: 'admin') function quotaProfileUsers() returns array of {
    email : String(255); displayName : String(255); status : String(12); profileId : UUID; profileName : String(100);
  };
  @(requires: 'admin') function userQuotaStatus(email : String(255)) returns QuotaStatus;
  function myQuotaStatus() returns QuotaStatus;
  /** This month's usage: the caller's own, or every user's for an administrator (the home tiles). */
  function myUsageSummary() returns UsageSummary;

  type UsageUnit { model : String(200); unit : String(6); }
  /** The models whose usage is counted in cells (SAP-RPT) or units (rerank), not tokens - names
   *  models, not usage, so every signed-in caller may read it. */
  function usageUnits() returns array of UsageUnit;

  // ========================================
  // Teams (spec 2026-10-14 §7)
  // ========================================
  type TeamQuotaStatus {
    teamId : UUID; name : String(100);
    limits : QuotaLimits; limitSource : QuotaLimitSources; quotaProfileName : String(100); sapCostCurrency : String(3);
    used : { minuteRequests : Decimal(10,2); day : QuotaWindowUsage; week : QuotaWindowUsage; month : QuotaWindowUsage; };
    remaining : { spendDay : Decimal(12,6); spendWeek : Decimal(12,6); spendMonth : Decimal(12,6);
                  tokensDay : Integer64; tokensWeek : Integer64; tokensMonth : Integer64; };
    resetsAt : { day : Timestamp; week : Timestamp; month : Timestamp; };
    quotaResetAt : Timestamp;
  }
  type MyTeam { teamId : UUID; name : String(100); role : String(8); isPrimary : Boolean; pool : TeamQuotaStatus; }
  /** SAP billing by team: GenAI tokens, capacity units and SAP cost per team and currency over both usage tables (on-READ, admin-service-teams.ts). */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity TeamSapBillingStats {
    key teamId : UUID; key sapCostCurrency : String(3); teamName : String(100);
    sapTenant : String(100);   // filter only: the rows are summed over tenants unless a tenant is asked for
    totalRequests : Integer64; totalGenAiTokens : Decimal(16,4); totalCapacityUnits : Decimal(16,6); totalSapCost : Decimal(14,6);
  };
  type TeamMemberCandidate { email : String(255); displayName : String(255); status : String(12); }
  type TeamQuotaResetResult { teamId : UUID; ok : Boolean; message : String; quotaResetAt : Timestamp; }

  // Platform admins edit a team (draft) and create or delete one; a team admin reads the teams they
  // administer and runs the four member actions on them; everyone else reads nothing here
  // (admin-service-teams.ts filters the rows and re-checks every action).
  @odata.draft.enabled
  @cds.redirection.target: true
  @(Capabilities: { UpdateRestrictions: { Updatable: canEdit } })
  @(restrict: [
    { grant: ['READ', 'addMember', 'removeMember', 'setMemberRole', 'setPrimary'], to: 'authenticated-user' },
    { grant: ['CREATE', 'UPDATE', 'DELETE', 'resetQuota'], to: 'admin' }
  ])
  entity Teams as projection on admin.Teams {
    *,
    virtual null as canEdit : Boolean @Core.Computed,
    virtual null as canManageMembers : Boolean @Core.Computed,
    virtual null as canResetQuota : Boolean @Core.Computed,     // platform admin and a saved team (Reset Quota)
    virtual null as quotaProfileName : String(100) @Core.Computed,
    virtual null as memberQuotaProfileName : String(100) @Core.Computed,
    virtual null as sapCostCurrency : String(3) @Core.Computed,
    virtual null as usedRequestsMinute : Decimal(10,2) @Core.Computed,
    virtual null as requestsPerMinuteDefaultText : String(60) @Core.Computed,
    virtual null as spendPerDayDefaultText : String(60) @Core.Computed,
    virtual null as spendPerWeekDefaultText : String(60) @Core.Computed,
    virtual null as spendPerMonthDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerDayDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerWeekDefaultText : String(60) @Core.Computed,
    virtual null as tokensPerMonthDefaultText : String(60) @Core.Computed,
    virtual null as effectiveSpendPerDayCurrency : String(3) @Core.Computed,
    virtual null as effectiveSpendPerWeekCurrency : String(3) @Core.Computed,
    virtual null as effectiveSpendPerMonthCurrency : String(3) @Core.Computed,
    virtual null as usedSpendDay : Decimal(12,6) @Core.Computed,
    virtual null as usedSpendWeek : Decimal(12,6) @Core.Computed,
    virtual null as usedSpendMonth : Decimal(12,6) @Core.Computed,
    virtual null as usedTokensDay : Integer64 @Core.Computed,
    virtual null as usedTokensWeek : Integer64 @Core.Computed,
    virtual null as usedTokensMonth : Integer64 @Core.Computed,
    virtual null as effectiveRequestsPerMinute : Integer @Core.Computed,
    virtual null as effectiveSpendPerDay : Decimal(12,4) @Core.Computed,
    virtual null as effectiveSpendPerWeek : Decimal(12,4) @Core.Computed,
    virtual null as effectiveSpendPerMonth : Decimal(12,4) @Core.Computed,
    virtual null as effectiveTokensPerDay : Integer64 @Core.Computed,
    virtual null as effectiveTokensPerWeek : Integer64 @Core.Computed,
    virtual null as effectiveTokensPerMonth : Integer64 @Core.Computed,
    virtual null as limitSourceRequestsPerMinute : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerDay : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerWeek : String(9) @Core.Computed,
    virtual null as limitSourceSpendPerMonth : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerDay : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerWeek : String(9) @Core.Computed,
    virtual null as limitSourceTokensPerMonth : String(9) @Core.Computed,
    virtual null as resetsAtDay : Timestamp @Core.Computed,
    virtual null as resetsAtWeek : Timestamp @Core.Computed,
    virtual null as resetsAtMonth : Timestamp @Core.Computed,
    virtual null as criticalitySpendDay : Integer @Core.Computed,
    virtual null as criticalitySpendWeek : Integer @Core.Computed,
    virtual null as criticalitySpendMonth : Integer @Core.Computed,
    virtual null as criticalityTokensDay : Integer @Core.Computed,
    virtual null as criticalityTokensWeek : Integer @Core.Computed,
    virtual null as criticalityTokensMonth : Integer @Core.Computed
  } actions {
    action addMember(email : String(255), role : String(8)) returns Teams;
    action removeMember(email : String(255)) returns Teams;
    action setMemberRole(email : String(255), role : String(8)) returns Teams;
    action setPrimary(email : String(255)) returns Teams;
    action resetQuota() returns TeamQuotaResetResult;
  };

  /** What the caller may do on the Teams list; Fiori Elements reads it for Create and Delete (UI.CreateHidden/DeleteHidden). */
  @odata.singleton @cds.persistence.skip @readonly
  entity TeamPermissions { key ID : Integer; createHidden : Boolean; deleteHidden : Boolean; }

  // Membership changes go through the bound actions above; the composition is read here only.
  @readonly
  @(restrict: [{ grant: ['READ'], to: 'authenticated-user' }])
  entity TeamMembers as projection on admin.TeamMembers;

  /** The caller's memberships with each team's pool status (the avatar block). */
  function myTeams() returns array of MyTeam;
  @(requires: 'admin') function teamQuotaStatus(teamId : UUID) returns TeamQuotaStatus;
  /** Active users who are not yet members of the team, for the Add Member dialog (team admins may not read Users). */
  function teamMemberCandidates(teamId : UUID) returns array of TeamMemberCandidate;
  /** Binds a credential to one of its owner's teams; a null teamId lets it follow the primary again. Owner or admin. */
  action setApiKeyTeam(keyId : UUID, teamId : UUID) returns ApiKeys;
  action setAwsCredentialTeam(credentialId : UUID, teamId : UUID) returns AwsCredentials;
  type CredentialTeamChoice { teamId : UUID; name : String(100); isPrimary : Boolean; }
  /** The teams a credential owner may bind a credential to (the Change Team dialog). Owner or admin. */
  function credentialTeamChoices(email : String(255)) returns array of CredentialTeamChoice;
  @(requires: 'admin') action resetTeamQuotas(teamIds : array of UUID) returns array of TeamQuotaResetResult;
  /** Entitlements & Quotas writes one association of a saved team outside its draft: the catalog
   *  (null = the default catalog) or a profile slot ('pool' | 'member'; null = none). */
  @(requires: 'admin') action assignTeamCatalog(teamId : UUID, catalogId : UUID) returns Teams;
  @(requires: 'admin') action assignTeamQuotaProfile(teamId : UUID, profileId : UUID, slot : String(6)) returns Teams;

  // ========================================
  // Tool governance (spec 2026-09-16 §4/§5)
  // ========================================
  @(restrict: [
    { grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' },
    // Bound action authorization: an entity @restrict is a deny-by-default allow-list, so the
    // four assignment actions extended onto ToolPolicies below need their own grants here too.
    { grant: ['assignUser', 'unassignUser', 'assignApiKey', 'unassignApiKey'], to: 'admin' }
  ])
  @odata.draft.enabled
  entity ToolPolicies as projection on admin.ToolPolicies;
  // What a user-readable row (ApiKeys, ActiveApiKeys) shows of its tool policy (Ruling R9b): the name
  // and mode, no navigation. CAP applies neither @restrict nor the Teams read check to an expanded
  // target, so the full ToolPolicies projection would lead a user on to assignedTeams,
  // assignedUsersList/memberships/team and every other user of the policy. Direct reads stay admin-only;
  // `toolPolicy/name` through the expand is what the API Keys and Tool Policies apps display.
  @readonly
  @cds.redirection.target: false
  @(restrict: [{ grant: ['READ'], to: 'admin' }])
  entity ToolPolicyNames as projection on admin.ToolPolicies { ID, name, mode };
  // The draft root is the only write path that is meant to be used, but these two cannot be
  // @readonly: the Fiori list creates an entry inline by POSTing onto the DRAFT root's
  // `allows`/`denies` navigation, and lean-draft's onNew answers that with 405 as soon as the
  // active entity is @readonly (proven by test/integration/http/tool-policies-odata.test.ts).
  // Over HTTP nothing reaches these sets anyway — a write addressed at a draft-enabled entity
  // becomes a NEW/PATCH on its draft and is refused with "A draft-enabled entity can only be
  // modified via its root entity" — and admin-service-tool-policies.ts registers before
  // CREATE/UPDATE/DELETE handlers on both so a programmatic service-level write cannot bypass
  // the pattern validation or the credential-cache invalidation either.
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }])
  entity ToolPolicyAllows as projection on admin.ToolPolicyAllows;
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }])
  entity ToolPolicyDenies as projection on admin.ToolPolicyDenies;
  // Same reasoning as ToolPolicyAllows/ToolPolicyDenies above: writable so the inline creation on
  // the draft's navigation works, guarded by admin-service-tool-policies.ts against a direct write.
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }])
  entity ToolPolicySensitive as projection on admin.ToolPolicySensitive;
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE'], to: 'admin' }])
  entity ToolPolicyUntrusted as projection on admin.ToolPolicyUntrusted;
  @readonly
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ToolUsageDaily as projection on admin.ToolUsageDaily;

  /** Value help for ToolPolicies.mode, served by an on-READ handler. */
  @readonly
  @cds.persistence.skip
  entity ToolPolicyModes {
    key code : String(10);
    text     : String(40);
  }

  /** Value help for the inventory's facet filter, served by an on-READ handler. */
  @readonly
  @cds.persistence.skip
  entity ToolFacets {
    key code : String(10);
    text     : String(40);
  }

  /** Value help for the inventory's Requested By filter: the client programs actually recorded. */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ToolAgents {
    key agent : String(60);
    tools     : Integer;
    requests  : Integer;
    lastSeen  : Timestamp;
  }

  /**
   * Tool inventory (spec §8): aggregates of ToolUsageDaily over a day range, served by an on-READ
   * handler. `day` is a filter, not a column: the rows are per tool, not per day, and the filter's
   * range decides the period that is aggregated (default: the last 30 days).
   *
   * AllowedExpressions 'SingleRange' is what turns it into a date control in the filter bar. A Date
   * property without it gets the generic "Define Conditions" dialog, where the calendar is two
   * clicks deep; with it, Fiori Elements renders the date range picker AND the semantic operators
   * ("Last X Days", "This Month"), which is how the period is meant to be chosen.
   */
  @readonly
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  @cds.persistence.skip
  @(Capabilities.FilterRestrictions: { FilterExpressionRestrictions: [
      { Property: day, AllowedExpressions: 'SingleRange' }
  ] })
  entity ToolInventory {
    key identity : String(220);
    key facet    : String(10);
    users        : Integer;
    requests     : Integer;
    allowed      : Integer;
    monitored    : Integer;
    stripped     : Integer;
    rejected     : Integer;
    unlisted     : Integer;
    detected     : Integer;      // denied and used without being prevented (a nested MCP call)
    trustChained : Integer;      // denials caused by the trust chain
    lastSeen     : Timestamp;
    agents       : String(400);   // which client programs asked for it in the range, comma separated
    day          : Date;          // filter only; every row carries the last day of the aggregated range
  }

  /** Recorded tool identities, the value help behind a policy's allow and deny patterns. */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ToolIdentities {
    key identity : String(220);
    users        : Integer;
    requests     : Integer;
    lastSeen     : Timestamp;
  }

  extend entity AdminService.ToolPolicies with actions {
    @(requires: 'admin') action assignUser(email : String(255)) returns ToolPolicies;
    @(requires: 'admin') action unassignUser(email : String(255)) returns ToolPolicies;
    @(requires: 'admin') action assignApiKey(keyId : UUID) returns ToolPolicies;
    @(requires: 'admin') action unassignApiKey(keyId : UUID) returns ToolPolicies;
  };
  // The ONLY write paths for Users.toolPolicy_ID and ApiKeys.toolPolicy_ID: both invalidate the credential cache.
  @(requires: 'admin') action assignToolPolicy(email : String(255), policyId : UUID) returns Users;
  @(requires: 'admin') action unassignToolPolicy(email : String(255)) returns Users;
  @(requires: 'admin') action setApiKeyToolPolicy(keyId : UUID, policyId : UUID) returns ApiKeys;

  // ========================================
  // Connections (spec 2026-10-23 §4): external provider accounts, admin only. The credential is
  // written through actions and never read back; ConnectionCredentials has no projection here.
  // name and providerType are immutable and the status fields are set by the server
  // (admin-service-connections.ts).
  // ========================================
  // Bound actions are authorized against the entity's @restrict with the action name as the event.
  // The answer of a connection test: a reason code, the provider's status and error code at most, never its text.
  type ConnectionTestResult {
    ok     : Boolean;
    reason : String(40);
    status : Integer;
    code   : String(60);
  }

  // Edited through the Fiori draft; activation runs the CREATE/UPDATE rules. @odata.draft.bypass keeps
  // the direct API for scripts: POST with IsActiveEntity true, PATCH/DELETE on IsActiveEntity=true
  // (a plain POST creates a draft). models is an association here, not the schema's composition,
  // so ConnectionModels has no draft and is written through its own entity only.
  @odata.draft.enabled
  @odata.draft.bypass
  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE', 'setCredential', 'clearCredential', 'testConnection', 'fetchModels', 'addModel', 'activate', 'deactivate'], to: 'admin' }])
  entity ProviderConnections as projection on admin.ProviderConnections {
    *,
    @Core.Immutable name,
    @(Core.Immutable, Common.ValueListWithFixedValues, Common.ValueList: { CollectionPath: 'ConnectionProviderTypes', Parameters: [
      { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: providerType, ValueListProperty: 'code' },
      { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'text' }
    ] }) providerType,
    @readonly credentialHint,
    @readonly credentialUpdatedAt,
    @readonly lastTestAt,
    @readonly lastTestResult,
    @(Common.ValueListWithFixedValues, Common.ValueList: { CollectionPath: 'ConnectionApiModes', Parameters: [
      { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: apiMode, ValueListProperty: 'code' },
      { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'text' }
    ] }) apiMode,
    @(Common.ValueListWithFixedValues, Common.ValueList: { CollectionPath: 'ConnectionAuthModes', Parameters: [
      { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: authMode, ValueListProperty: 'code' },
      { $Type: 'Common.ValueListParameterIn', LocalDataProperty: providerType, ValueListProperty: 'providerType' },
      { $Type: 'Common.ValueListParameterDisplayOnly', ValueListProperty: 'text' }
    ] }) authMode,
    // sap-ai-core: the regions of the SAP CU prices; not fixed values, so a region can be set before its price exists.
    @(Common.ValueList: { CollectionPath: 'ConnectionPriceRegions', Parameters: [
      { $Type: 'Common.ValueListParameterInOut', LocalDataProperty: priceRegion, ValueListProperty: 'region' }
    ] }) priceRegion,
    models : Association to many ConnectionModels on models.connection = $self,
    // Filled after READ: the type's text (the value list's) and how many of its models the gateway serves.
    virtual null as providerTypeText : String(60) @Core.Computed,
    virtual null as publishedModels : Integer @Core.Computed
  } excluding { models } actions {
    // Write-only: the value is encrypted with CONNECTION_CREDENTIAL_KEY and only its masked hint is read back.
    // sessionToken: an AWS session token, for bedrock with access-key auth only.
    // sap-ai-core: secret is the service key JSON (400 service_key_invalid when it does not parse).
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/IsActiveEntity' } }
    // At most 8000 characters each, checked by the handler: a String(8000) parameter would make cds answer
    // and log an over-long value in full.
    action setCredential(secret : LargeString, sessionToken : LargeString) returns ProviderConnections;
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/IsActiveEntity' } }
    action clearCredential() returns ProviderConnections;
    // Through the gateway, which holds the decrypted credential; the result is kept in lastTestAt / lastTestResult.
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/IsActiveEntity' } }
    action testConnection() returns ConnectionTestResult;
    // The provider's model (Azure: deployment) names, for choosing upstream models; nothing is stored.
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/IsActiveEntity' } }
    action fetchModels() returns array of String(64);
    // Through ConnectionModels' own rules (computed model id, family default, clashes, audit, change marker).
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/IsActiveEntity' } }
    action addModel(upstreamModel : String(64), displayName : String(100), family : String(8)) returns ConnectionModels;
    // sap-ai-core only: the installation's one SAP target. activate needs a stored key and a passing
    // test and deactivates every other SAP AI Core connection; deactivate returns to the environment key.
    @Core.OperationAvailable: { $edmJson: { $And: [{ $Path: 'in/IsActiveEntity' }, { $Eq: [{ $Path: 'in/providerType' }, 'sap-ai-core'] }] } }
    action activate() returns ProviderConnections;
    @Core.OperationAvailable: { $edmJson: { $And: [{ $Path: 'in/IsActiveEntity' }, { $Eq: [{ $Path: 'in/providerType' }, 'sap-ai-core'] }] } }
    action deactivate() returns ProviderConnections;
  };

  /** SAP AI Core tenants (spec 2026-10-25 §6), written by setCredential; only the display name is edited here. */
  @(restrict: [{ grant: ['READ', 'UPDATE'], to: 'admin' }])
  entity SapTenants as projection on admin.SapTenants {
    *,
    @readonly zoneId,
    @readonly region,
    @readonly productive,
    @readonly priceRegion
  };

  /** Value help for ProviderConnections.providerType, served by an on-READ handler with _i18n texts. */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ConnectionProviderTypes {
    key code : String(16);
    text     : String(60);
  }

  /** Value help for ProviderConnections.apiMode (azure-openai), like ConnectionProviderTypes. */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ConnectionApiModes {
    key code : String(12);
    text     : String(60);
  }

  /** Value help for ProviderConnections.authMode: the modes of each provider type (the value list filters by it). */
  @readonly
  @cds.persistence.skip
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ConnectionAuthModes {
    key code     : String(24);
    providerType : String(16);
    text         : String(60);
  }

  /** Value help for ProviderConnections.priceRegion: the distinct regions of SapCapacityUnitPrice. */
  @readonly
  @cds.persistence.skip
  @Capabilities.SearchRestrictions.Searchable: false
  @(restrict: [{ grant: 'READ', to: 'admin' }])
  entity ConnectionPriceRegions {
    key region : String(50) @Common.Label: '{i18n>common.region}';
  }

  @(restrict: [{ grant: ['READ', 'CREATE', 'UPDATE', 'DELETE', 'setListPrice', 'publish', 'unpublish', 'remove'], to: 'admin' }])
  entity ConnectionModels as projection on admin.ConnectionModels {
    *,
    @readonly modelId,
    @readonly isPublished,
    // The list price in force now (per 1K tokens, in priceCurrency); null when the model has none.
    virtual null as inputCost : Decimal(10,6) @Core.Computed,
    virtual null as outputCost : Decimal(10,6) @Core.Computed,
    virtual null as cacheReadCost : Decimal(10,6) @Core.Computed,
    virtual null as cacheCreationCost : Decimal(10,6) @Core.Computed,
    virtual null as priceCurrency : String(3) @Core.Computed,
    // What the price dialog proposes: the current price if any, else the LiteLLM suggestion (USD installations only).
    virtual null as suggestedInputCost : Decimal(10,6) @Core.Computed,
    virtual null as suggestedOutputCost : Decimal(10,6) @Core.Computed,
    virtual null as suggestedCacheReadCost : Decimal(10,6) @Core.Computed,
    virtual null as suggestedCacheCreationCost : Decimal(10,6) @Core.Computed,
    virtual null as isPriced : Boolean @Core.Computed
  } actions {
    // Per 1K tokens; currency defaults to the installation billing currency (the SAP capacity-unit price row's).
    // The dialog opens with the model's current price, else the suggestion.
    action setListPrice(
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/suggestedInputCost' } }         inputCost : Decimal(10,6),
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/suggestedOutputCost' } }        outputCost : Decimal(10,6),
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/suggestedCacheReadCost' } }     cacheReadCost : Decimal(10,6),
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/suggestedCacheCreationCost' } } cacheCreationCost : Decimal(10,6),
      @UI.ParameterDefaultValue: { $edmJson: { $Path: 'in/priceCurrency' } }              currency : String(3)
    ) returns ConnectionModels;
    // Refused (409 model_unpriced) without an active list price: no price, no inference.
    @Core.OperationAvailable: { $edmJson: { $And: [{ $Path: 'in/isPriced' }, { $Not: { $Path: 'in/isPublished' } }] } }
    action publish() returns ConnectionModels;
    @Core.OperationAvailable: { $edmJson: { $Path: 'in/isPublished' } }
    action unpublish() returns ConnectionModels;
    // Deletes the model through the same rules as a direct DELETE and closes its open list price.
    action remove();
  };
}

// ========================================
// Operation Availability Annotations
// ========================================

// Control button visibility based on current state
// Virtual fields are true virtual elements populated in TypeScript afterRead handler
annotate AdminService.MySecurityNotifications with actions {
  pinNotification          @Core.OperationAvailable : canPin;
  unpinNotification        @Core.OperationAvailable : canUnpin;
  markNotificationSeen     @Core.OperationAvailable : canMarkSeen;
  markNotificationUnseen   @Core.OperationAvailable : canMarkUnseen;
  deleteSecurityNotification @Core.OperationAvailable : canDelete;
};

// Clean projection without any virtual fields - all UI logic handled in TypeScript