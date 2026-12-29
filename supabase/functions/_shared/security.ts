import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.2';

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
export class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}
export function fail(error: unknown) {
  if (error instanceof RequestError) return json({ error: error.message }, error.status);
  console.error('QuickDish request failed');
  return json({ error: 'Service temporarily unavailable. Please try again.' }, 503);
}
export function preflight(req: Request) {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405);
  return null;
}
export function requiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new RequestError(503, 'Service temporarily unavailable');
  return value;
}
export function adminClient() {
  return createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export async function requireUser(req: Request) {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get('Authorization') ?? '')?.[1];
  if (!token) throw new RequestError(401, 'Sign in required');
  const client = createClient(requiredEnv('SUPABASE_URL'), requiredEnv('SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user || data.user.is_anonymous) throw new RequestError(401, 'Sign in required');
  return data.user;
}
export async function requireAdmin(req: Request) {
  const user = await requireUser(req);
  const db = adminClient();
  const { data, error } = await db.from('user_roles').select('role').eq('user_id', user.id).eq('role', 'admin').maybeSingle();
  if (error) throw new RequestError(503, 'Authorization temporarily unavailable');
  if (data?.role !== 'admin') throw new RequestError(403, 'Administrator access required');
  await reserveUsage(db, user.id, 'admin');
  return user;
}
/** Bound the bytes actually received, including requests without a content length. */
export async function readText(req: Request, maxBytes = 64 * 1024): Promise<string> {
  const advertised = req.headers.get('content-length');
  if (advertised && Number(advertised) > maxBytes) throw new RequestError(413, 'Request is too large');
  if (!req.body) return '';
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, value = '';
  try {
    while (true) {
      const { done, value: bytes } = await reader.read();
      if (done) break;
      size += bytes.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw new RequestError(413, 'Request is too large'); }
      value += decoder.decode(bytes, { stream: true });
    }
    return value + decoder.decode();
  } finally { reader.releaseLock(); }
}
export async function readJson(req: Request, maxBytes = 64 * 1024): Promise<Record<string, any>> {
  const raw = await readText(req, maxBytes);
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new RequestError(400, 'Invalid request body'); }
}
export function textField(value: unknown, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new RequestError(400, 'Invalid request field');
  return value.trim();
}
export async function reserveUsage(db: ReturnType<typeof adminClient>, userId: string, kind: 'recipe' | 'chat' | 'grocery' | 'admin' | 'billing') {
  const { data, error } = await db.rpc('qd_reserve_usage', { p_user: userId, p_kind: kind });
  if (error || !Array.isArray(data) || data.length !== 1) throw new RequestError(503, 'Usage check unavailable. Please try again.');
  const entry = data[0];
  if (entry.allowed !== true) throw new RequestError(429, 'Usage limit reached. Please try again later.');
  return { used: Number(entry.used), remaining: Number(entry.remaining) };
}
