/**
 * cds 8.9.7 checks an action's or function's parameter type and declared length before any handler runs
 * and refuses a value that is not of it with "Value <value> is not a valid <type>", the value also in the
 * error's args, and logs that error. For a parameter that carries a secret this would repeat the secret in
 * the answer and the log. The service's error handlers run synchronously when the request rolls back,
 * before the answer and the log line are written: such a refusal gets a fixed text here. They get the root
 * context, not the action's request: the error is recognised by the parameter definition it carries
 * (args[1]).
 */

const cds = require('@sap/cds');

/**
 * A parameter that carries a secret. `entity` for a bound action (its parameters are named within the
 * entity), else `service` (AdminService by default) for an unbound action or function. `param` is the
 * parameter's name, or a dotted path into a structured or array parameter (`keys.key`).
 */
export interface SecretParam { entity?: string; service?: string; action: string; param: string; message: string }

/** The definition a dotted path names: the parameter, then the elements of its structure or of its array items. */
function resolve(p: SecretParam): unknown {
  const [first, ...rest] = p.param.split('.');
  let def = cds.model?.definitions?.[`${p.service ?? 'AdminService'}.${p.action}`]?.params?.[first];
  for (const seg of rest) def = (def?.items ?? def)?.elements?.[seg];
  return def;
}

function matches(e: any, p: SecretParam): boolean {
  const def = e?.args?.[1];
  const leaf = p.param.split('.').pop();
  if (!def || e?.target !== leaf || def.name !== leaf) return false;
  // An element of a structured or array parameter has no way back to its operation: compared by identity.
  if (p.param.includes('.')) return def === resolve(p);
  const operation = def.parent;
  if (operation?.kind !== 'action' && operation?.kind !== 'function') return false;
  // A bound action is named within its entity (its parent); an unbound one by its service-qualified name.
  return p.entity
    ? operation.name === p.action && String(operation.parent?.name ?? '').startsWith(p.entity)
    : operation.name === `${p.service ?? 'AdminService'}.${p.action}`;
}

/**
 * An item of an array of structures that is no structure (`keys: ["sk-…"]` for `keys: array of { key }`):
 * cds refuses it with ASSERT_DATA_TYPE but names neither a target nor a type (args [value, undefined]),
 * so neither the parameter nor the operation can be read from the error. The operation is the request's
 * (the first segment of its URL); unknown (a $batch) counts as any. Such a refusal of an operation with a
 * listed array parameter gets that parameter's text.
 */
function arrayItemParam(e: any, params: SecretParam[], req: any): SecretParam | undefined {
  if (e?.message !== 'ASSERT_DATA_TYPE' || !Array.isArray(e.args) || e.args[1] !== undefined || e.target !== undefined) return undefined;
  const url = String(req?.http?.req?.url ?? req?.req?.url ?? '');
  const operation = /^\/(?:[A-Za-z]+\.)?([A-Za-z]+)(?=[(?]|$)/.exec(url)?.[1];
  return params.find((p) => p.param.includes('.') && (operation === undefined || operation === p.action));
}

/**
 * Replaces the text of every refusal of one of these parameters (also inside a multiple-error answer).
 * `req`, the request the error handler gets, recognises a refused array item (arrayItemParam).
 */
export function hideSecretParamErrors(err: any, params: SecretParam[], req?: any): void {
  for (const e of [err, ...(Array.isArray(err?.details) ? err.details : [])]) {
    const p = params.find((candidate) => matches(e, candidate)) ?? arrayItemParam(e, params, req);
    if (!p) continue;
    e.message = p.message;
    delete e.args;
  }
}
