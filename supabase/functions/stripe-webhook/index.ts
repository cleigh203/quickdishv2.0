import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0?target=deno";
import { adminClient, fail, json, readText, RequestError, requiredEnv } from '../_shared/security.ts';
import { configuredPrice, stripeClient, syncBilling } from '../_shared/billing.ts';

serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405);
  try {
    const stripe = stripeClient();
    const signature = req.headers.get('stripe-signature');
    if (!signature) return json({ error: 'Invalid signature' }, 400);
    const secret = requiredEnv('STRIPE_WEBHOOK_SECRET');
    const body = await readText(req, 512 * 1024);
    let event: Stripe.Event;
    try {
      event = await stripe.webhooks.constructEventAsync(body, signature, secret, undefined, Stripe.createSubtleCryptoProvider());
    } catch { return json({ error: 'Invalid signature' }, 400); }
    const key = requiredEnv('STRIPE_SECRET_KEY');
    if (event.livemode !== /^(?:sk|rk)_live_/.test(key)) return json({ error: 'Incorrect billing environment' }, 400);
    const events = ['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','checkout.session.completed'];
    if (!events.includes(event.type)) return json({ received: true });
    const object = event.data.object as Stripe.Subscription | Stripe.Checkout.Session;
    if (event.type === 'checkout.session.completed' && (object as Stripe.Checkout.Session).mode !== 'subscription') return json({ received: true });
    const customerId = typeof object.customer === 'string' ? object.customer : object.customer?.id;
    if (!customerId) return json({ received: true });
    const customer = await stripe.customers.retrieve(customerId);
    if (customer.deleted) return json({ received: true });
    const uid = customer.metadata?.supabase_uid;
    if (!uid || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uid)) {
      // Existing payment-link customers require secure owner reconciliation before release.
      console.warn('QuickDish billing account requires reconciliation');
      return json({ error: 'Billing verification required' }, 503);
    }
    // Read live subscription state instead of trusting historical event payload state.
    // Duplicate delivery recomputes the same state; a failed write returns non-2xx for retry.
    await syncBilling(adminClient(), stripe, customer, uid, configuredPrice());
    return json({ received: true });
  } catch (error) { return fail(error); }
});
