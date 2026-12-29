# QuickDish staging release checklist

Do not promote the security branch or deploy its backend to production until all staging checks have passed.

1. Provision an isolated Supabase staging database and test users. Verify effective database grants and existing migration order/schema, then apply the pantry and release-integrity migrations. Deploy the changed functions together, including shared helpers. Verify ordinary profile editing, role-controlled administration, and account isolation.
2. Configure the staging functions with Stripe test-mode keys, its test webhook endpoint signing secret, and a recurring monthly USD 2.99 test price in STRIPE_PREMIUM_PRICE_ID. Configure QUICKDISH_BILLING_RETURN_ORIGINS with the exact HTTPS staging origin. Keep all secrets in the deployment secret store, not Git or frontend configuration. Confirm the correct Vercel project and environment.
3. Run the automated checks, dependency audit, and Edge Function typecheck. Resolve failures before promotion. Validate reservation atomicity with a staging database and synthetic accounts. Verify sign-in, AI creation, saved recipe history, Chef Quinn, Instacart, profile preferences, and logout.
4. Test the payment lifecycle using Stripe test mode: checkout, webhook delivery/retry, existing subscription handling, billing portal, scheduled cancellation, and expiration. Confirm premium state follows verified payment status and that the UI reflects the advertised price and service limits.
5. Before any production cutover, privately reconcile existing legitimate Stripe customers and subscriptions using trusted account ownership evidence and the approved product/price. Existing unverified billing accounts require review; do not infer ownership from email or client-provided metadata. Review historical logging retention and credential exposure with the account owner and rotate any confirmed exposed credentials. Retire any outdated public payment links only after the replacement checkout is verified.
6. Verify the support-assisted account-deletion process (including ongoing billing, auth account removal, and data retention requirements); do not represent partial row deletion as account deletion.
7. Re-run frontend, database, billing, and security checks, obtain release approval, and retain the prior deployment for rollback. Test on the protected Vercel preview before assigning production domains.

Local checks: npm ci --ignore-scripts; npm audit --omit=dev --audit-level=low; npm audit --audit-level=low; npm run typecheck; node --test tests/*.test.mjs; npm run build; npm run build:native; npx --no-install cap sync android. These tests do not substitute for database or provider integration checks.

Native validation: compile an Android debug APK with the Android SDK and JDK 21 for the generated Capacitor 7 Android configuration. Test the Google barcode scanner on a physical device with and without the scanner module and camera permission; also test manual input, denied microphone access, voice recognition stopping, and user sign-out during scanning. The JS native bundle alone is not an APK or device test.

Dependency notes: keep the scoped postcss-selector-parser override at a patched 6.x version until typography upgrades its pin. The Capacitor CLI tar override uses a patched 8.x release; Node 22.12+ is required (CI uses 24). Remove the override once Capacitor itself ships a patched dependency. The unused optional Capacitor Assets tool is removed; checked-in native assets remain intact.

Archived legacy recipe snapshots are outside the TypeScript build but remain available for review. The active Supabase catalog was not modified. Malformed historical ingredient-embedded nutrition data was removed instead of presenting unreliable estimates. The incomplete coconut-bacon instructions are preserved in the archive rather than served as a complete recipe.

Bulk generation validation: verify representative categories, ingredient shapes, time bounds, missing nutrition, empty generation results, and real admin authorization against staging only. Generated entries remain unverified until content review; food safety guidance uses the federal minimum-temperature chart (https://www.foodsafety.gov/food-safety-charts/safe-minimum-internal-temperatures).

## December 29, 2026 checkpoint (not approved for production)

- Strict clean dependency install succeeded, with zero npm audit findings in production and full dependency trees.
- Application and Node/Vite TypeScript checks, web build, native JavaScript bundle and Android Capacitor sync passed.
- All 59 offline regression tests passed; all 24 Edge Function entry points passed Deno type checking.
- ESLint remains open: 171 explicit-any errors, 37 hook dependency warnings, 28 Fast Refresh export warnings. No lint rule was disabled. Review high-risk account/auth/billing and data-isolation hooks first, then remaining types and warnings. Fix the ineffective dynamic import of RecipeDetail or document the intentional chunking tradeoff.
- Outstanding: real browser end-to-end tests with isolated synthetic accounts, Supabase staging RLS/migration and data integrity tests, Stripe test-mode lifecycle checks, live AI and integration checks against isolated test services, physical Android camera/microphone tests and APK compilation, final release review. Native bundle and sync are not hardware or APK validation.
- No production deployment, merge to main, or live data/payment changes were made in this checkpoint.

## Environment and source-history blocker

The public repository tracked .env and .env.local.bak. Those files are now removed from this branch's Git index and all .env.* variants except the sanitized example are ignored. Local working copies are not deleted. Removal from a new commit does NOT remove earlier Git history or copies on other branches. Before releasing, review previously committed config privately; rotate any private credentials or signing secrets that were ever committed, check the relevant provider audit logs and coordinate history cleanup only if necessary. Public Supabase project URLs and publishable/anon keys are not secret credentials, but all RLS and grants must still enforce authorization. Configure environment-specific values in staging/production secret stores, not Git. The outdated Bun lockfile is removed so the verified npm lockfile is the single install source.


## Second December 29 checkpoint — account races and legacy retailer safeguards

- Local validation: 68/68 offline tests; application and Node/Vite typechecks; both npm audits report zero vulnerabilities; web and native JS builds with synthetic public configuration; Android Capacitor sync; all 24 Edge Function entry points pass Deno type checking. No live services, real account records, or payment operations were used in these tests.
- GitHub's prior clean-runner Edge job failed because Node types were absent. Its workflow now installs the pinned Node 24/npm lockfile dependencies before running Deno check. Confirm both remote jobs pass on the new commit; local success does not establish remote CI success.
- Auth initialization now ignores getSession results superseded by an auth event. Sentry context and premium status are guarded. Generated history and favorites reject late cross-account responses; paginated history validates database record shape, skips malformed records and omits invalid nutrition. Incomplete unresolved favorite placeholders cannot enter cooking mode. No stored records were deleted.
- Old direct Instacart search/cart endpoints were unused by the active shopping flow and unverified; the cart endpoint falsely returned success and the search endpoint returned raw provider data. Both now return 501 without contacting a retailer. The existing shopping-list handoff remains in place, validates HTTPS retailer URLs and discards stale cross-account results. Re-enable direct search/cart only after a supported provider integration and genuine staging tests. No guarantee of live provider availability is implied.
- ESLint remains a release blocker: 152 explicit-any errors (down from 171), 31 exhaustive-deps warnings (down from 37), 28 Fast Refresh export warnings (unchanged). No rules were suppressed. Remaining saved-recipe and shopping-list concurrency/typing issues, other hooks, and existing incomplete end-to-end staging checks remain open.
- Prior environment/history, RLS, payment, Android hardware and protected-preview blockers still apply. Offline hook tests use a simulated lifecycle with synthetic responses; they do not exercise React/browser rendering or a live database. No production deploy or main merge is authorized by this checkpoint.
