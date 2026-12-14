export function requireProtocol(ok:unknown): asserts ok {
  if (!ok) throw new Error("codex_protocol");
}
export function object(value:unknown):Record<string,unknown> {
  requireProtocol(value && typeof value==="object" && !Array.isArray(value));
  return value as Record<string,unknown>;
}
export function identifier(value:unknown):string {
  requireProtocol(typeof value==="string" && /^[\w.-]{1,128}$/.test(value));
  return value;
}
