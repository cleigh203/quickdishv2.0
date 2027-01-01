import type { AuthChangeEvent, Session } from '@supabase/supabase-js';

type RecoverySession = Pick<Session, 'user' | 'access_token'>;
type RecoveryLink = {kind:'invalid'|'session'|'code'|'implicit'} | {kind:'otp';tokenHash:string};
// The SDK owns token exchanges. This parser rejects ambiguous/rejected links before any app-driven exchange.
export function parseRecoveryLink(search: string, hash: string): RecoveryLink {
  const query = new URLSearchParams(search), fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const fields = ['error','error_code','error_description','code','token_hash','type','access_token','refresh_token'];
  for (const field of fields) if (query.getAll(field).length + fragment.getAll(field).length > 1) return {kind:'invalid'};
  if (['error','error_code','error_description'].some(field => query.has(field) || fragment.has(field))) return {kind:'invalid'};
  if (query.has('access_token') || query.has('refresh_token') || fragment.has('code') || fragment.has('token_hash')) return { kind: 'invalid' };
  const type = query.get('type') ?? fragment.get('type');
  if (type && type !== 'recovery') return {kind:'invalid'};
  const code = query.get('code'), tokenHash = query.get('token_hash'), access = fragment.get('access_token'), refresh = fragment.get('refresh_token');
  if (Number(query.has('code')) + Number(query.has('token_hash')) + Number(fragment.has('access_token') || fragment.has('refresh_token')) > 1) return {kind:'invalid'};
  if (code) return {kind:'code'};
  if (tokenHash && type === 'recovery') return {kind:'otp',tokenHash};
  if (access && refresh && type === 'recovery') return {kind:'implicit'};
  if (fields.some(field => query.has(field) || fragment.has(field))) return {kind:'invalid'};
  return {kind:'session'};
}
// Correlate SDK-established sessions across token refresh, never authorize based on claims alone.
function sessionKey(session: RecoverySession): string {
  try {
    const part = session.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    const claims: unknown = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
    if (claims && typeof claims === 'object' && 'session_id' in claims && typeof claims.session_id === 'string' && claims.session_id) return 'session:' + claims.session_id;
  } catch { /* An unknown token format fails closed on rotation. */ }
  return 'token:' + session.access_token;
}
export function createRecoveryTracker(now = Date.now) {
  let grant: { owner:string; key:string; expires:number } | null = null;
  const subscribers = new Set<() => void>();
  const notify = () => { for (const callback of subscribers) callback(); };
  const matches = (session: RecoverySession | null) => Boolean(session && grant && grant.expires > now() && grant.owner === session.user.id && grant.key === sessionKey(session));
  const clear = () => { if (grant) { grant = null; notify(); } };
  return {
    matches, clear,
    observe(event: AuthChangeEvent, session: RecoverySession | null, atRecoveryRoute: boolean) {
      if (event === 'PASSWORD_RECOVERY' && atRecoveryRoute && session) {
        grant = {owner:session.user.id,key:sessionKey(session),expires:now()+15*60*1000}; notify(); return;
      }
      if (event === 'SIGNED_OUT' || !matches(session)) clear();
    },
    waitFor(session: RecoverySession, timeoutMs = 2000): Promise<boolean> {
      if (matches(session)) return Promise.resolve(true);
      return new Promise(resolve => {
        const finish = (value: boolean) => { clearTimeout(timer); subscribers.delete(check); resolve(value); };
        const check = () => { if (matches(session)) finish(true); };
        const timer = setTimeout(() => finish(false), timeoutMs);
        subscribers.add(check); check();
      });
    },
  };
}
