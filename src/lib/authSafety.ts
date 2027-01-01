// Do not persist credentials in app storage. The browser/password manager handles autofill.
const EMAIL_KEY = 'quickdish_saved_email';
const LEGACY_PASSWORD_KEY = 'quickdish_saved_password';
export function purgeLegacyPassword(storage: Pick<Storage, 'removeItem'>) {
  try { storage.removeItem(LEGACY_PASSWORD_KEY); } catch { /* Storage may be disabled. */ }
}
export function rememberedEmail(storage: Pick<Storage, 'getItem' | 'removeItem'>): string {
  purgeLegacyPassword(storage);
  try { return storage.getItem(EMAIL_KEY) ?? ''; } catch { return ''; }
}
export function rememberEmail(storage: Pick<Storage, 'setItem' | 'removeItem'>, email: string, remember: boolean) {
  purgeLegacyPassword(storage);
  try { if (remember) storage.setItem(EMAIL_KEY, email); else storage.removeItem(EMAIL_KEY); } catch { /* Optional preference. */ }
}
const emailTypes = ['signup', 'invite', 'magiclink', 'email_change', 'email'] as const;
type ConfirmationType = typeof emailTypes[number];
export type VerificationLink = { kind: 'invalid' } | { kind: 'session' } | {kind:'code'; code:string} | {kind:'otp'; token_hash:string; type: ConfirmationType} | {kind:'tokens'; access_token:string; refresh_token:string};
export function parseVerificationLink(search: string, hash: string): VerificationLink {
  const query = new URLSearchParams(search), fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const fields = ['error', 'error_code', 'error_description', 'code', 'token_hash', 'type', 'access_token', 'refresh_token'];
  for (const field of fields) if (query.getAll(field).length + fragment.getAll(field).length > 1) return { kind: 'invalid' };
  if (['error', 'error_code', 'error_description'].some(field => query.has(field) || fragment.has(field))) return { kind: 'invalid' };
  if (query.has('access_token') || query.has('refresh_token') || fragment.has('code') || fragment.has('token_hash')) return { kind: 'invalid' };
  const type = query.get('type') ?? fragment.get('type');
  if (type && !emailTypes.some(value => value === type)) return { kind: 'invalid' };
  const code = query.get('code'), token = query.get('token_hash'), access = fragment.get('access_token'), refresh = fragment.get('refresh_token');
  if (Number(query.has('code')) + Number(query.has('token_hash')) + Number(fragment.has('access_token') || fragment.has('refresh_token')) > 1) return { kind: 'invalid' };
  if (code) return { kind: 'code', code };
  if (token && emailTypes.some(value => value === type)) return { kind: 'otp', token_hash: token, type: type as ConfirmationType };
  if (access && refresh) return { kind: 'tokens', access_token: access, refresh_token: refresh };
  if (fields.some(field => query.has(field) || fragment.has(field))) return { kind: 'invalid' };
  return { kind: 'session' };
}
