import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { adminClient, RequestError, requiredEnv } from './security.ts';

export function stripeClient() {
  const key = requiredEnv('STRIPE_SECRET_KEY');
  const version = Deno.env.get('STRIPE_API_VERSION');
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 15000,
    maxNetworkRetries: 1,
    ...(version ? { apiVersion: version as any } : {}),
  });
}
export function configuredPrice(): string {
  const price = requiredEnv('STRIPE_PREMIUM_PRICE_ID');
  if (!/^price_[A-Za-z0-9]+$/.test(price)) throw new RequestError(503, 'Billing configuration unavailable');
  return price;
}
export function returnOrigin(req: Request): string {
  const permitted = new Set(['https://quickdishco.com', 'https://www.quickdishco.com']);
  for (const candidate of (Deno.env.get('QUICKDISH_BILLING_RETURN_ORIGINS') ?? '').split(',')) {
    try {
      const url = new URL(candidate.trim());
      if (url.protocol === 'https:' && url.origin === candidate.trim() && !url.username && !url.password) permitted.add(url.origin);
    } catch { /* ignore malformed settings */ }
  }
  const requested = req.headers.get('Origin');
  if (!requested) return 'https://quickdishco.com';
  if (!permitted.has(requested)) throw new RequestError(403, 'Billing is not available from this address');
  return requested;
}
export function approvedSubscription(subscription: any, price: string): boolean {
  const items = subscription?.items?.data;
  return Array.isArray(items) && items.length === 1 && items[0].price?.id === price && items[0].quantity === 1;
}
export function periodEnd(subscription: any): string | null {
  const seconds = subscription?.items?.data?.[0]?.current_period_end ?? subscription?.current_period_end;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 253402300799) return null;
  return new Date(seconds * 1000).toISOString();
}
export async function approvedCheckoutPrice(stripe: Stripe, id: string) {
  const price = await stripe.prices.retrieve(id);
  if (!price.active || price.currency !== 'usd' || price.unit_amount !== 299 ||
      price.type !== 'recurring' || price.recurring?.interval !== 'month' ||
      price.recurring?.interval_count !== 1 || price.recurring?.usage_type !== 'licensed') {
    throw new RequestError(503, 'Premium pricing is not configured correctly');
  }
  return price;
}
/** Validate ownership with Stripe itself, not legacy profile data or an email match. */
export async function ownedCustomer(stripe: Stripe, id: string, userId: string) {
  const customer = await stripe.customers.retrieve(id);
  if (customer.deleted || customer.metadata?.supabase_uid !== userId) {
    throw new RequestError(409, 'Billing account needs support verification');
  }
  return customer as Stripe.Customer;
}
type DB = ReturnType<typeof adminClient>;
type AuthUser = { id: string; email?: string };
export async function customerForUser(db: DB, stripe: Stripe, user: AuthUser, create = false) {
  const { data: link, error: linkError } = await db.from('user_subscriptions')
    .select('stripe_customer_id, billing_verified_at').eq('user_id', user.id).maybeSingle();
  if (linkError) throw new RequestError(503, 'Billing account unavailable');
  const { data: legacy, error: legacyError } = await db.from('profiles')
    .select('stripe_customer_id, is_premium').eq('id', user.id).single();
  if (legacyError || !legacy) throw new RequestError(503, 'Billing account unavailable');
  if (link?.stripe_customer_id && legacy.stripe_customer_id && link.stripe_customer_id !== legacy.stripe_customer_id) {
    throw new RequestError(409, 'Billing account needs support verification');
  }
  const candidate = link?.stripe_customer_id || legacy.stripe_customer_id;
  if (candidate) return ownedCustomer(stripe, candidate, user.id);
  // Do not create a second billing account for an unreconciled paid profile.
  if (legacy.is_premium) throw new RequestError(409, 'Billing account needs support verification');
  if (!create) throw new RequestError(404, 'No billing account found');
  if (!user.email) throw new RequestError(400, 'A verified account email is required');
  return stripe.customers.create({ email: user.email, metadata: { supabase_uid: user.id } }, { idempotencyKey: 'quickdish-customer-' + user.id });
}
export async function currentBilling(stripe: Stripe, customerId: string, priceId: string) {
  const list = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
  if (list.has_more) throw new RequestError(409, 'Billing account needs support verification');
  if (!Array.isArray(list.data)) throw new RequestError(503, 'Billing subscriptions could not be verified');
  const subscriptions: Stripe.Subscription[] = list.data;
  const matching = subscriptions.filter(s => approvedSubscription(s, priceId))
    .sort((a, b) => b.created - a.created);
  const active = matching.filter(s => s.status === 'active' || s.status === 'trialing');
  if (active.length > 1) throw new RequestError(409, 'Billing account needs support verification');
  const sub = active[0] ?? matching.find(s => s.status === 'past_due') ?? matching.find(s => s.status === 'incomplete') ?? matching[0];
  const status = sub?.status === 'active' || sub?.status === 'trialing' || sub?.status === 'past_due' || sub?.status === 'incomplete' ? sub.status : 'canceled';
  const end = sub ? periodEnd(sub) : null;
  if ((status === 'active' || status === 'trialing') && !end) throw new RequestError(503, 'Billing period could not be verified');
  const product = sub?.items?.data?.[0]?.price?.product;
  return { subscription: sub?.id ?? null, product: typeof product === 'string' ? product : product?.id ?? null, status, end };
}
export async function syncBilling(db: DB, stripe: Stripe, customer: Stripe.Customer, userId: string, priceId: string) {
  if (customer.metadata?.supabase_uid !== userId) throw new RequestError(409, 'Billing account needs support verification');
  const observed = new Date().toISOString(); // capture BEFORE the Stripe read; older responses cannot override newer observations.
  const state = await currentBilling(stripe, customer.id, priceId);
  const { error } = await db.rpc('qd_apply_billing_state', {
    p_user: userId, p_customer: customer.id, p_subscription: state.subscription,
    p_product: state.product, p_status: state.status, p_end: state.end, p_observed: observed,
  });
  if (error) throw new RequestError(503, 'Billing state could not be saved');
  return state;
}
