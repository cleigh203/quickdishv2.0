import { supabase } from "@/integrations/supabase/client";

function stripeRedirect(raw: unknown, host: string) {
  if (typeof raw !== 'string') throw new Error('Billing link unavailable');
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.hostname !== host || url.username || url.password || url.port) throw new Error('Invalid billing link');
  window.location.assign(url.href);
}

export async function checkout(_legacyPrice?: string | number) {
  const { data, error } = await supabase.functions.invoke('create-checkout', { body: { plan: 'premium_monthly' } });
  if (error || !data?.url) throw new Error('Unable to open billing. Please try again or contact support.');
  stripeRedirect(data.url, 'checkout.stripe.com');
}
export async function manageBilling() {
  const { data, error } = await supabase.functions.invoke('customer-portal', { body: {} });
  if (error || !data?.url) throw new Error('Unable to open billing. Please try again or contact support.');
  stripeRedirect(data.url, 'billing.stripe.com');
}

export const verifiedPremium = (subscription: { billing_verified_at?: string | null; subscription_status?: string | null; subscription_end_date?: string | null } | null | undefined, now = Date.now()): boolean =>
  Boolean(subscription?.billing_verified_at && ['active','trialing'].includes(subscription.subscription_status ?? '') &&
    subscription.subscription_end_date && Date.parse(subscription.subscription_end_date) > now);

export async function getVerifiedSubscription(owner: string) {
  const { data, error } = await supabase.from('user_subscriptions')
    .select('billing_verified_at, subscription_status, subscription_end_date')
    .eq('user_id', owner).maybeSingle();
  if (error) throw new Error('Subscription status unavailable');
  return { isPremium: verifiedPremium(data), status: data ? (data.billing_verified_at ? data.subscription_status : 'pending verification') : 'free', end: data?.subscription_end_date ?? null };
}
