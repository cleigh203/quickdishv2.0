// Offline tests: all Auth, database and payment clients are mocked. No network or live customer records.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
function loadModule(path, bindings, names) {
  const source = read(path).replace(/^import .*;?\r?\n/gm, '').replace(/\bexport\s+(?=(?:async\s+)?(?:function|const|class)\b)/g, '');
  return new Function(...Object.keys(bindings), stripTypeScriptTypes(source, { mode: 'transform' }) + '\nreturn {' + names.join(',') + '};')(...Object.values(bindings));
}
const user = { id: 'test-user', email: 'test@example.invalid', is_anonymous: false };
const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'test-publishable', SUPABASE_SERVICE_ROLE_KEY: 'test-server', STRIPE_PREMIUM_PRICE_ID: 'price_demo', QUICKDISH_BILLING_RETURN_ORIGINS: 'https://staging.example.invalid' };
function helpers({ actor = user, role = 'admin', reservation = { allowed:true, used:1, remaining:4 }, rpcError = null } = {}) {
  let calls = 0;
  const db = {
    auth: { getUser: async () => ({ data: { user: actor }, error: actor ? null : { message: 'Not signed in' } }) },
    from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: role ? {role} : null, error: null }) }) }) }) }),
    rpc: async () => { calls++; return { data: [reservation], error: rpcError }; },
  };
  const Deno = { env: { get: key => env[key] } };
  const security = loadModule('supabase/functions/_shared/security.ts', { createClient: () => db, Deno }, ['RequestError','preflight','readText','readJson','requireUser','requireAdmin','adminClient','reserveUsage','json','fail','requiredEnv','textField']);
  const billing = loadModule('supabase/functions/_shared/billing.ts', { Stripe: class {}, Deno, ...security }, ['configuredPrice','returnOrigin','approvedSubscription','periodEnd','approvedCheckoutPrice','ownedCustomer','currentBilling','syncBilling']);
  return { ...security, ...billing, db, calls: () => calls };
}
const req = (body, headers = {}) => new Request('https://example.invalid', { method: 'POST', headers, ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
const signed = () => req({}, {Authorization:'Bearer test-session'});
const status = expected => e => e.status === expected;
test('signed-in identity comes from Auth', async () => assert.equal((await helpers().requireUser(signed())).id, user.id));
test('signed-out request requires login', async () => assert.rejects(helpers().requireUser(req({})), status(401)));
test('expired session requires login', async () => assert.rejects(helpers({actor:null}).requireUser(signed()), status(401)));
test('non-permanent account requires login', async () => assert.rejects(helpers({actor:{...user,is_anonymous:true}}).requireUser(signed()), status(401)));
test('administrator operation uses verified role', async () => assert.equal((await helpers().requireAdmin(signed())).id, user.id));
test('normal account cannot execute administrative operation', async () => {const h=helpers({role:'user'}); await assert.rejects(h.requireAdmin(signed()),status(403)); assert.equal(h.calls(),0);});
test('usage reservation returns server usage', async () => {const h=helpers(); assert.deepEqual(await h.reserveUsage(h.db,user.id,'recipe'),{used:1,remaining:4});});
test('unavailable usage storage blocks paid service request', async () => {const h=helpers({rpcError:{message:'Unavailable'}}); await assert.rejects(h.reserveUsage(h.db,user.id,'recipe'),status(503));});
test('exhausted quota returns 429', async () => {const h=helpers({reservation:{allowed:false,used:5,remaining:0}}); await assert.rejects(h.reserveUsage(h.db,user.id,'recipe'),status(429));});
test('normal JSON request', async () => assert.deepEqual(await helpers().readJson(req({searchTerm:'rice'})),{searchTerm:'rice'}));
test('invalid request shape rejected', async () => assert.rejects(helpers().readJson(req([])),status(400)));
test('request size limits apply to streamed body', async () => assert.rejects(helpers().readJson(req({name:'x'.repeat(128)}),64),status(413)));
test('non-POST request rejected', () => assert.equal(helpers().preflight(new Request('https://example.invalid')).status,405));
test('preflight returns no-store response', () => {const r = helpers().preflight(new Request('https://example.invalid',{method:'OPTIONS'})); assert.equal(r.status,204); assert.equal(r.headers.get('cache-control'),'no-store');});
test('text field normalization', () => assert.equal(helpers().textField('  rice  ',30),'rice'));
test('unavailable service returns generic error', async () => assert.deepEqual(await helpers().fail(new Error('internal diagnostic')).json(),{error:'Service temporarily unavailable. Please try again.'}));
test('production return address approved', () => assert.equal(helpers().returnOrigin(req({}, {Origin:'https://quickdishco.com'})),'https://quickdishco.com'));
test('configured staging address approved', () => assert.equal(helpers().returnOrigin(req({}, {Origin:'https://staging.example.invalid'})),'https://staging.example.invalid'));
test('unconfigured return address rejected', () => assert.throws(()=>helpers().returnOrigin(req({}, {Origin:'https://example.invalid'})), status(403)));
test('price is configured server-side', () => assert.equal(helpers().configuredPrice(),'price_demo'));
const price = {id:'price_demo',active:true,currency:'usd',unit_amount:299,type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'},product:'test-product'};
const end = Math.floor(Date.now()/1000)+86400;
const subscription = {id:'test-subscription',created:100,status:'active',items:{data:[{price,quantity:1,current_period_end:end}]}};
const stripe = data => ({subscriptions:{list:async()=>({data,has_more:false})}});
test('configured advertised monthly price accepted', async () => assert.equal((await helpers().approvedCheckoutPrice({prices:{retrieve:async()=>price}},'price_demo')).id,'price_demo'));
test('nonmatching catalog configuration fails closed', async () => assert.rejects(helpers().approvedCheckoutPrice({prices:{retrieve:async()=>({...price,active:false})}},'price_demo'),status(503)));
test('approved subscription recognized', () => assert.equal(helpers().approvedSubscription(subscription,'price_demo'),true));
test('different product grants no entitlement', () => assert.equal(helpers().approvedSubscription(subscription,'price_other'),false));
test('active approved subscription resolves correctly', async () => {const state=await helpers().currentBilling(stripe([subscription]),'test-customer','price_demo'); assert.equal(state.status,'active'); assert.equal(state.end,new Date(end*1000).toISOString());});
test('past-due state remains distinct from active', async () => assert.equal((await helpers().currentBilling(stripe([{...subscription,status:'past_due'}]),'test-customer','price_demo')).status,'past_due'));
test('canceled subscription clears active state', async () => assert.equal((await helpers().currentBilling(stripe([{...subscription,status:'canceled'}]),'test-customer','price_demo')).status,'canceled'));
test('no approved subscription resolves to inactive', async () => assert.equal((await helpers().currentBilling(stripe([subscription]),'test-customer','price_other')).status,'canceled'));
test('incomplete billing period requires verification', async () => assert.rejects(helpers().currentBilling(stripe([{...subscription,items:{data:[{price,quantity:1}]}}]),'test-customer','price_demo'),status(503)));
test('owned Stripe customer recognized', async () => assert.equal((await helpers().ownedCustomer({customers:{retrieve:async()=>({id:'test-customer',metadata:{supabase_uid:user.id}})}},'test-customer',user.id)).id,'test-customer'));
test('unreconciled Stripe customer requires support', async () => assert.rejects(helpers().ownedCustomer({customers:{retrieve:async()=>({id:'test-customer',metadata:{}})}},'test-customer',user.id),status(409)));
test('billing write failure is not acknowledged as successful', async () => assert.rejects(helpers().syncBilling({rpc:async()=>({error:{message:'Unavailable'}})},stripe([subscription]),{id:'test-customer',metadata:{supabase_uid:user.id}},user.id,'price_demo'),status(503)));
test('billing state is persisted through server transaction', async () => {let state;await helpers().syncBilling({rpc:async(name,args)=>{state={name,args};return {error:null};}},stripe([subscription]),{id:'test-customer',metadata:{supabase_uid:user.id}},user.id,'price_demo');assert.equal(state.name,'qd_apply_billing_state');assert.equal(state.args.p_user,user.id);assert.equal(state.args.p_status,'active');});
const client = loadModule('src/utils/stripe.ts', {supabase:{}}, ['verifiedPremium']);
for(const [label, data, expected] of [
  ['verified active', {billing_verified_at:'2026-01-01',subscription_status:'active',subscription_end_date:'2030-01-01'}, true],
  ['unverified historical', {subscription_status:'active',subscription_end_date:'2030-01-01'}, false],
  ['expired', {billing_verified_at:'2026-01-01',subscription_status:'active',subscription_end_date:'2026-01-02'}, false],
  ['past due', {billing_verified_at:'2026-01-01',subscription_status:'past_due',subscription_end_date:'2030-01-01'}, false],
  ['no row',null,false],
]) test('client entitlement: '+label,()=>assert.equal(client.verifiedPremium(data,Date.parse('2026-12-01')),expected));
test('migration reserves usage atomically and limits client privileges',()=>{const sql=read('supabase/migrations/20261223000200_release_integrity.sql');assert.match(sql,/FOR UPDATE/);assert.match(sql,/REVOKE ALL ON FUNCTION public.qd_reserve_usage/);assert.match(sql,/REVOKE INSERT, UPDATE, DELETE ON public.user_subscriptions/);});
test('billing webhook verifies signature before applying state',()=>{const source=read('supabase/functions/stripe-webhook/index.ts');assert.ok(source.indexOf('constructEventAsync')<source.lastIndexOf('await syncBilling'));});
test('legacy premium toggle and payment link removed',()=>{assert.doesNotMatch(read('src/pages/Profile.tsx'),/\.update\(\{\s*is_premium/);assert.doesNotMatch(read('src/pages/Premium.tsx'),/buy\.stripe\.com/);assert.doesNotMatch(read('src/components/PricingPlans.tsx'),/buy\.stripe\.com/);});
