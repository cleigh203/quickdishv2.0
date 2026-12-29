# QuickDish staging release checklist

Do not promote the security branch or deploy its backend to production until all staging checks have passed.

1. Provision an isolated Supabase staging database and test users. Verify effective database grants and existing migration order/schema, then apply the pantry and release-integrity migrations. Deploy the changed functions together, including shared helpers. Verify ordinary profile editing, role-controlled administration, and account isolation.
2. Configure the staging functions with Stripe test-mode keys, its test webhook endpoint signing secret, and a recurring monthly USD 2.99 test price in STRIPE_PREMIUM_PRICE_ID. Configure QUICKDISH_BILLING_RETURN_ORIGINS with the exact HTTPS staging origin. Keep all secrets in the deployment secret store, not Git or frontend configuration. Confirm the correct Vercel project and environment.
3. Run the automated checks, dependency audit, and Edge Function typecheck. Resolve failures before promotion. Validate reservation atomicity with a staging database and synthetic accounts. Verify sign-in, AI creation, saved recipe history, Chef Quinn, Instacart, profile preferences, and logout.
4. Test the payment lifecycle using Stripe test mode: checkout, webhook delivery/retry, existing subscription handling, billing portal, scheduled cancellation, and expiration. Confirm premium state follows verified payment status and that the UI reflects the advertised price and service limits.
5. Before any production cutover, privately reconcile existing legitimate Stripe customers and subscriptions using trusted account ownership evidence and the approved product/price. Existing unverified billing accounts require review; do not infer ownership from email or client-provided metadata. Review historical logging retention and credential exposure with the account owner and rotate any confirmed exposed credentials. Retire any outdated public payment links only after the replacement checkout is verified.
6. Verify the support-assisted account-deletion process (including ongoing billing, auth account removal, and data retention requirements); do not represent partial row deletion as account deletion.
7. Re-run frontend, database, billing, and security checks, obtain release approval, and retain the prior deployment for rollback. Test on the protected Vercel preview before assigning production domains.

Local offline checks: node --test tests/release-security.test.mjs. These tests do not substitute for database or provider integration checks.
