import { adminClient, fail, json, preflight, requireUser, reserveUsage } from './security.ts';
import { customerForUser, returnOrigin, stripeClient } from './billing.ts';

export async function handlePortal(req: Request) {
  const early = preflight(req);
  if (early) return early;
  try {
    const user = await requireUser(req);
    const origin = returnOrigin(req);
    const db = adminClient();
    await reserveUsage(db, user.id, 'billing');
    const stripe = stripeClient();
    const customer = await customerForUser(db, stripe, user);
    const session = await stripe.billingPortal.sessions.create({ customer: customer.id, return_url: origin + '/billing' });
    return json({ url: session.url });
  } catch (error) { return fail(error); }
}
