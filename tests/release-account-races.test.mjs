// Offline tests against the actual compiled hooks and legacy Edge handlers.
// The hook harness isolates lifecycle/state logic; it does not replace browser integration tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
async function load(path, deps = {}) {
  const source = await read(path);
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(id => {
    if (Object.hasOwn(deps, id)) return deps[id];
    if (id === 'zod') return require('zod');
    throw new Error('Unexpected dependency: ' + id);
  }, module, module.exports);
  return module.exports;
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
function harness() {
  const slots = [], effects = [];
  let index = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useRef(initial) { const i = index++; return slots[i] ??= { current: initial }; },
    useState(initial) {
      const i = index++; if (!slots[i]) slots[i] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[i].value, value => { slots[i].value = typeof value === 'function' ? value(slots[i].value) : value; }];
    },
    useCallback(fn, deps) { const i = index++; if (!same(slots[i]?.deps, deps)) slots[i] = { fn, deps }; return slots[i].fn; },
    useEffect(fn, deps) {
      const i = index++;
      if (!same(slots[i]?.deps, deps)) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
    },
  };
  return { react, render(fn) { index = 0; const result = fn(); while (effects.length) effects.shift()(); return result; }, unmount() { for (const slot of slots) slot?.cleanup?.(); } };
}
const nutrition = await load('src/lib/nutritionSchema.ts');
const { decodeGeneratedRecipe } = await load('src/lib/generatedRecipeSchema.ts', { './nutritionSchema': nutrition });
const fixture = { recipe_id: 'custom-soup', name: 'Soup', servings: 2, ingredients: [{ item: 'onion', amount: 1, unit: '' }], instructions: ['Cook the onion.'], nutrition: { calories: -1 } };
test('stored recipes preserve numeric ingredient amounts and distinguish custom recipes', () => {
  const result = decodeGeneratedRecipe(fixture);
  assert.equal(result.ingredients[0].amount, '1');
  assert.equal(result.isAiGenerated, false);
  assert.equal(result.nutrition, undefined);
});
test('malformed or incomplete stored recipes cannot enter cooking mode', () => {
  for (const sample of [null, {}, { ...fixture, ingredients: [{ item: 7 }] }, { ...fixture, ingredients: [] }, { ...fixture, instructions: [''] }, { ...fixture, instructions: {} }, { ...fixture, servings: 0 }]) assert.equal(decodeGeneratedRecipe(sample), null);
});
for (const name of ['instacart-search', 'instacart-add-to-cart']) {
  test(name + ' rejects unverified retailer operations without a fake success', async () => {
    let handler;
    await load('supabase/functions/' + name + '/index.ts', { 'https://deno.land/std@0.168.0/http/server.ts': { serve: fn => { handler = fn; } } });
    const response = await handler(new Request('https://example.invalid', { method: 'POST', body: '{"itemId":"test","quantity":1,"userId":"someone"}' }));
    assert.equal(response.status, 501);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.success, undefined);
    assert.equal(body.details, undefined);
    assert.match(body.error, /shopping list link/);
    assert.equal((await handler(new Request('https://example.invalid', {method:'OPTIONS'}))).status, 200);
  });
}
const helpers = await load('src/utils/recipeHelpers.ts');
test('Instacart links are verified and account-scoped, including A to B to A', async () => {
  const h = harness(), pending = [], notices = [];
  let user = { id: 'A' };
  const toast = value => notices.push(value);
  const { useInstacart, validInstacartLink } = await load('src/hooks/useInstacart.ts', {
    react: h.react, '@/utils/recipeHelpers': helpers,
    '@/contexts/AuthContext': { useAuth: () => ({ user }) },
    '@/hooks/use-toast': { useToast: () => ({ toast }) },
    '@/integrations/supabase/client': { supabase: { functions: { invoke: () => { const d = deferred(); pending.push(d); return d.promise; } } } },
  });
  for (const url of ['http://instacart.com', 'https://instacart.com.evil.invalid', 'https://evil.invalid@instacart.com', 'https://instacart.com:444', 'javascript:alert(1)', null]) assert.equal(validInstacartLink(url), false);
  assert.equal(validInstacartLink('https://www.instacart.com/store/list'), true);
  const groceries = [{ item: 'onion', amount: '2' }];
  const first = h.render(useInstacart).createShoppingListLink(groceries);
  user = { id: 'B' }; h.render(useInstacart);
  user = { id: 'A' }; const current = h.render(useInstacart);
  pending[0].resolve({ data: { products_link_url: 'https://www.instacart.com/old' }, error: null });
  assert.equal(await first, null);
  const second = current.createShoppingListLink(groceries);
  assert.equal(pending.length, 2);
  pending[1].resolve({ data: { products_link_url: 'https://www.instacart.com/new' }, error: null });
  assert.equal(await second, 'https://www.instacart.com/new');
  assert.equal(await current.createShoppingListLink(groceries), 'https://www.instacart.com/new');
  user = { id: 'B' }; const other = h.render(useInstacart);
  assert.equal(await current.createShoppingListLink(groceries), null);
  const third = other.createShoppingListLink(groceries);
  h.unmount();
  pending[2].resolve({ error: new Error('late') });
  assert.equal(await third, null);
  assert.equal(notices.length, 0);
});
test('overlapping recipe rating requests cannot replace the current recipe or account', async () => {
  const h = harness(), pending = [];
  let user = { id: 'A' };
  const { useRecipeRating } = await load('src/hooks/useRecipeRating.ts', {
    react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) },
    '@/integrations/supabase/client': { supabase: { from: () => ({ select() { return this; }, eq() { return this; }, abortSignal(signal) { const d = deferred(); pending.push({ ...d, signal }); return d.promise; } }) } },
  });
  h.render(() => useRecipeRating('old'));
  h.render(() => useRecipeRating('new'));
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve({ data: [{ rating: 4 }, { rating: 5 }], error: null });
  await pending[1].promise;
  pending[0].resolve({ data: [{ rating: 1 }], error: null });
  await pending[0].promise;
  assert.equal(h.render(() => useRecipeRating('new')).averageRating, 4.5);
  user = { id: 'B' };
  const next = h.render(() => useRecipeRating('new'));
  assert.equal(next.averageRating, 0);
  assert.equal(next.isLoading, true);
  h.unmount();
  pending[2].resolve({ data: [{ rating: 1 }], error: null });
  await pending[2].promise;
  assert.equal(pending[2].signal.aborted, true);
});
test('auth fallback cannot supersede an auth event and listener stays synchronous', async () => {
  const source = await read('src/contexts/AuthContext.tsx');
  assert.match(source, /sawAuthEvent = true/);
  assert.match(source, /if \(!active \|\| sawAuthEvent\) return/);
  assert.doesNotMatch(source, /onAuthStateChange\(async/);
  assert.match(source, /if \(!active \|\| identityRef.current !== userId/);
});

test('error handler safely classifies null, primitive and structured thrown errors', async () => {
  const { handleSupabaseError } = await load('src/utils/errorHandling.ts');
  for (const value of [null, undefined, 42, false, { message: [] }, { status: '503' }]) assert.equal(handleSupabaseError(value).title, 'Error');
  assert.equal(handleSupabaseError({ status: 429 }).title, 'Too Many Requests');
  assert.equal(handleSupabaseError('Failed to fetch').title, 'Connection Error');
  assert.equal(handleSupabaseError({ code: '23505' }).title, 'Already Exists');
});
test('generated history paginates, rejects invalid rows and discards late account responses', async () => {
  const h = harness(), pending = [];
  let user = { id: 'A' };
  const { useGeneratedRecipes } = await load('src/hooks/useGeneratedRecipes.ts', {
    react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) },
    '@/lib/generatedRecipeSchema': { decodeGeneratedRecipe },
    '@/integrations/supabase/client': { supabase: { from: () => ({ select() { return this; }, eq(_key, value) { this.owner = value; return this; }, order() { return this; }, range(start, end) { this.bounds = [start, end]; return this; }, abortSignal(signal) { const d = deferred(); pending.push({ ...d, signal, owner: this.owner, bounds: this.bounds }); return d.promise; } }) } },
  });
  h.render(useGeneratedRecipes);
  assert.deepEqual(pending[0].bounds, [0, 199]);
  pending[0].resolve({ data: Array.from({ length: 200 }, (_, index) => ({ ...fixture, recipe_id: 'r-' + index })), error: null });
  await pending[0].promise;
  assert.deepEqual(pending[1].bounds, [200, 399]);
  pending[1].resolve({ data: [{ ...fixture, recipe_id: 'r-200' }, { malformed: true }], error: null });
  await pending[1].promise;
  assert.equal(h.render(useGeneratedRecipes).generatedRecipes.length, 201);
  const previous = h.render(useGeneratedRecipes);
  const late = previous.refetch();
  user = { id: 'B' }; const next = h.render(useGeneratedRecipes);
  assert.equal(next.generatedRecipes.length, 0);
  assert.equal(pending[2].signal.aborted, true);
  pending[2].resolve({ data: [fixture], error: null }); await late;
  pending[3].resolve({ data: [], error: null }); await pending[3].promise;
  assert.equal(h.render(useGeneratedRecipes).generatedRecipes.length, 0);
  previous.addGeneratedRecipe(decodeGeneratedRecipe(fixture));
  assert.equal(h.render(useGeneratedRecipes).generatedRecipes.length, 0);
  h.unmount();
});

// PostgREST's builders are lazy thenables: record requests only when awaited.
function databaseMock() {
  const pending = [];
  const supabase = {
    from(table) {
      const request = { table, action: 'select', filters: {}, values: null };
      const d = deferred(); let sent = false;
      return {
        select() { return this; }, order() { return this; }, range() { return this; }, limit() { return this; },
        eq(key, value) { request.filters[key] = value; return this; },
        insert(values) { request.action = 'insert'; request.values = values; return this; },
        update(values) { request.action = 'update'; request.values = values; return this; },
        delete() { request.action = 'delete'; return this; },
        abortSignal(signal) { request.signal = signal; return this; },
        single() { return this; }, maybeSingle() { return this; },
        then(resolve, reject) { if (!sent) { sent = true; pending.push({ ...request, ...d }); } return d.promise.then(resolve, reject); },
      };
    },
    rpc(name, values) { return this.from("rpc:" + name).update(values); },
    channel() { return { on() { return this; }, subscribe() { return this; } }; },
    removeChannel() { return Promise.resolve(); },
  };
  return { pending, supabase };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const savedRow = (recipe_id, times_cooked = 0) => ({ id: 'saved-' + recipe_id, recipe_id, notes: '', rating: null, times_cooked, saved_at: '2026-01-01T00:00:00Z' });
async function savedHarness() {
  const h = harness(), db = databaseMock(), notices = [];
  let user = { id: 'A', user_metadata: {} };
  const toast = value => notices.push(value);
  const { useSavedRecipes } = await load('src/hooks/useSavedRecipes.ts', {
    react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) },
    '@/hooks/use-toast': { useToast: () => ({ toast }) },
    '@/integrations/supabase/client': { supabase: db.supabase },
    '@/utils/errorHandling': await load('src/utils/errorHandling.ts'),
  });
  return { h, db, notices, render: () => h.render(useSavedRecipes), account: id => { user = id ? { id, user_metadata: {} } : null; } };
}
test('saved recipe updates cancel older reads and require a confirmed row', async () => {
  const { h, db, notices, render } = await savedHarness();
  try {
    const initial = render(); await tick();
    const update = initial.updateRecipeNotes('soup', 'new'); await tick();
    assert.equal(db.pending[0].signal.aborted, true);
    assert.equal(db.pending[1].action, 'update');
    db.pending[1].resolve({ data: null, error: null });
    assert.equal((await update).success, false); await tick();
    assert.equal(notices.some(n => n.variant === 'destructive'), true);
    db.pending[0].resolve({ data: [savedRow('stale')], error: null }); await tick();
    db.pending[2].resolve({ data: [savedRow('fresh')], error: null }); await tick();
    assert.deepEqual(render().savedRecipes.map(r => r.recipe_id), ['fresh']);
  } finally { h.unmount(); }
});
test('saved recipe writes and stale handlers cannot cross an A-B-A account switch', async () => {
  const { h, db, notices, render, account } = await savedHarness();
  try {
    const old = render(); await tick();
    db.pending[0].resolve({ data: [], error: null }); await tick();
    const save = old.saveRecipe('soup'); await tick();
    assert.equal(db.pending[1].filters.user_id ?? db.pending[1].values.user_id, 'A');
    account('B'); render(); await tick();
    account('A'); render(); await tick();
    assert.equal(db.pending[1].signal.aborted, true);
    db.pending[1].resolve({ data: savedRow('soup'), error: null });
    assert.equal((await save).success, false);
    const count = db.pending.length;
    assert.equal((await old.saveRecipe('old')).success, false); await tick();
    assert.equal(db.pending.length, count);
    db.pending[2].resolve({ data: [savedRow('B-private')], error: null });
    db.pending[3].resolve({ data: [savedRow('A-current')], error: null }); await tick();
    assert.deepEqual(render().savedRecipes.map(r => r.recipe_id), ['A-current']);
    assert.equal(notices.length, 0);
  } finally { h.unmount(); }
});
test('cook count retries only a definite revision conflict and uses a fresh count', async () => {
  const { h, db, render } = await savedHarness();
  try {
    const api = render(); await tick();
    db.pending[0].resolve({ data: [savedRow('soup', 2)], error: null }); await tick();
    const increment = api.incrementTimesCooked('soup'); await tick();
    db.pending[1].resolve({ data: savedRow('soup', 2), error: null }); await tick();
    assert.equal(db.pending[2].filters.times_cooked, 2);
    assert.equal(db.pending[2].values.times_cooked, 3);
    db.pending[2].resolve({ data: null, error: null }); await tick();
    db.pending[3].resolve({ data: savedRow('soup', 3), error: null }); await tick();
    assert.equal(db.pending[4].filters.times_cooked, 3);
    assert.equal(db.pending[4].values.times_cooked, 4);
    db.pending[4].resolve({ data: savedRow('soup', 4), error: null });
    assert.equal((await increment).success, true); await tick();
    db.pending[5].resolve({ data: [savedRow('soup', 4)], error: null }); await tick();
    const second = api.incrementTimesCooked('soup'); await tick();
    db.pending[6].resolve({ data: savedRow('soup', 4), error: null }); await tick();
    db.pending[7].resolve({ data: null, error: { message: 'Failed to fetch' } });
    assert.equal((await second).success, false); await tick();
    assert.equal(db.pending[8].action, 'select'); // Reconciliation, not another increment.
    db.pending[8].resolve({ data: [savedRow('soup', 5)], error: null }); await tick();
    assert.equal(db.pending.length, 9);
  } finally { h.unmount(); }
});
const groceryRow = (id, version = 1, items = [{ id: 1, item: 'onion', checked: false }]) => ({ id, version, items, updated_at: '2026-01-01T00:00:00Z' });
async function groceryHarness() {
  const h = harness(), db = databaseMock(), notices = [];
  let user = { id: 'A' };
  const toast = n => notices.push(n);
  const { useShoppingList, decodeShoppingItems } = await load('src/hooks/useShoppingList.ts', {
    react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) },
    '@/hooks/use-toast': { useToast: () => ({ toast }) }, '@/integrations/supabase/client': { supabase: db.supabase },
    '@/utils/shoppingListUtils': await load('src/utils/shoppingListUtils.ts', { '@/utils/recipeHelpers': helpers }),
  });
  return { h, db, notices, decodeShoppingItems, render: () => h.render(useShoppingList), account: id => { user = id ? { id } : null; } };
}
test('shopping list refuses malformed stored entries and duplicate IDs without overwriting them', async () => {
  const { h, db, render, decodeShoppingItems } = await groceryHarness();
  try {
    const row = groceryRow('list');
    for (const items of [null, {}, [null], [{ id: 1, item: 'onion', checked: 'false' }], [...row.items, ...row.items], [{ ...row.items[0], recipes: [1] }]]) assert.equal(decodeShoppingItems(items), null);
    render(); await tick();
    db.pending[0].resolve({ data: [groceryRow('list', 1, { malformed: true })], error: null }); await tick();
    assert.equal(render().syncError, 'error');
    render().addItems([{ item: 'milk' }]); await tick();
    assert.equal(db.pending.length, 1);
  } finally { h.unmount(); }
});
test('force sync preserves the last confirmed shopping list and rejects edits during refresh', async () => {
  const { h, db, render } = await groceryHarness();
  try {
    render(); await tick();
    db.pending[0].resolve({ data: [groceryRow('list')], error: null }); await tick();
    const api = render(); const refresh = api.forceSync(); await tick();
    api.clearAll(); await api.forceSync();
    assert.equal(db.pending.length, 2);
    assert.equal(render().shoppingList[0].item, 'onion');
    db.pending[1].resolve({ data: null, error: { message: 'Failed to fetch' } }); await refresh;
    assert.equal(render().syncError, 'error');
    assert.equal(render().shoppingList[0].item, 'onion');
  } finally { h.unmount(); }
});
test('shopping replacement and append require a confirmed version and never write after switching accounts', async () => {
  const { h, db, render, account } = await groceryHarness();
  try {
    render(); await tick();
    db.pending[0].resolve({ data: [groceryRow('list-A', 7)], error: null }); await tick();
    const old = render();
    const replace = old.replaceList([]); await tick();
    assert.equal(db.pending[1].filters.version, 7);
    db.pending[1].resolve({ data: null, error: null }); await replace;
    assert.equal(render().syncError, 'conflict');
    assert.equal(render().shoppingList.length, 1);
    const refresh = render().forceSync(); await tick();
    db.pending[2].resolve({ data: [groceryRow('list-A', 8)], error: null }); await refresh;
    const append = render().appendItems([{ item: 'milk' }]); await tick();
    account('B'); render(); await tick();
    account('A'); render(); await tick();
    assert.equal(db.pending[3].signal.aborted, true);
    db.pending[3].resolve({ data: groceryRow('list-A', 8), error: null });
    assert.equal(await append, false);
    const count = db.pending.length;
    old.clearAll(); assert.equal(await old.appendItems([{ item: 'bad' }]), false); await tick();
    assert.equal(db.pending.length, count);
    db.pending[4].resolve({ data: [groceryRow('list-B')], error: null });
    db.pending[5].resolve({ data: [groceryRow('list-A', 9, [{ id: 2, item: 'fresh', checked: false }])], error: null }); await tick();
    assert.equal(render().shoppingList[0].item, 'fresh');
  } finally { h.unmount(); }
});

test('first shopping-list creation reconciles a confirmed concurrent unique conflict', async () => {
  const { h, db, render } = await groceryHarness();
  try {
    render(); await tick(); db.pending[0].resolve({ data: [], error: null }); await tick();
    assert.equal(db.pending[1].action, 'insert');
    db.pending[1].resolve({ data: null, error: { code: '23505' } }); await tick();
    assert.equal(db.pending[2].action, 'select'); assert.equal(db.pending[2].filters.user_id,'A');
    db.pending[2].resolve({ data: [groceryRow('winning-list')], error: null }); await tick();
    assert.equal(render().shoppingList[0].item,'onion'); assert.equal(render().syncError,null);
    assert.equal(db.pending.length,3);
  } finally { h.unmount(); }
});
test('append preserves unrelated completed groceries and confirms the server version', async () => {
  const { h, db, render } = await groceryHarness();
  try {
    render(); await tick(); const initial = groceryRow('list', 1, [{ id: 1, item: 'onion', checked: true }]);
    db.pending[0].resolve({ data: [initial], error: null }); await tick();
    const add = render().appendItems([{ item: 'milk', amount: '1 cup' }]); await tick();
    db.pending[1].resolve({ data: initial, error: null }); await tick();
    const write = db.pending[2]; assert.equal(write.filters.version,1); assert.equal(write.filters.user_id,'A');
    assert.deepEqual(write.values.items.map(r => [r.item,r.checked]),[['onion',true],['milk',false]]);
    write.resolve({ data: groceryRow('list',2,write.values.items),error:null });
    assert.equal(await add,true); assert.equal(render().shoppingList.length,2);
  } finally { h.unmount(); }
});
test('meal completion invokes precisely one transactional RPC and never confirms a stale or zero-row response', async () => {
  const h=harness(), db=databaseMock(), notices=[]; let user={id:'A'};
  const { useMealPlan } = await load('src/hooks/useMealPlan.ts', {
    react:h.react,'@/contexts/AuthContext':{useAuth:()=>({user})},'@/integrations/supabase/client':{supabase:db.supabase},'@/hooks/use-toast':{toast:n=>notices.push(n)},'@/utils/errorHandling':await load('src/utils/errorHandling.ts'),
  });
  const row = (id,owner) => ({ id,user_id:owner,recipe_id:'soup',scheduled_date:'2026-12-29',meal_type:'dinner',created_at:'2026-12-29T00:00:00Z' });
  try {
    const old=h.render(useMealPlan); await tick(); db.pending[0].resolve({data:[row('plan','A')],error:null}); await tick();
    const fail=old.completeMealPlan('plan'); await tick(); assert.equal(db.pending[1].table,'rpc:complete_planned_meal');
    assert.deepEqual(db.pending[1].values,{p_meal_plan_id:'plan'});
    db.pending[1].resolve({data:false,error:null}); assert.equal(await fail,false); await tick();
    db.pending[2].resolve({data:[row('plan','A')],error:null}); await tick(); assert.equal(h.render(useMealPlan).mealPlans.length,1);
    const complete=old.completeMealPlan('plan'); await tick();
    user={id:'B'}; assert.deepEqual(h.render(useMealPlan).mealPlans,[]); await tick();
    user={id:'A'}; assert.deepEqual(h.render(useMealPlan).mealPlans,[]); await tick();
    assert.equal(db.pending[3].signal.aborted,true); db.pending[3].resolve({data:true,error:null}); assert.equal(await complete,false);
    const count=db.pending.length; assert.equal(await old.completeMealPlan('plan'),false); await tick(); assert.equal(db.pending.length,count);
    db.pending[4].resolve({data:[row('B-private','B')],error:null}); db.pending[5].resolve({data:[row('current','A')],error:null}); await tick();
    assert.equal(h.render(useMealPlan).mealPlans[0].id,'current'); assert.equal(notices.filter(n=>n.title==='Marked as cooked!').length,0);
  } finally { h.unmount(); }
});

test('pantry coalesces duplicate reads, clears stale requests and never returns another account cache', async () => {
  const h = harness(), db = databaseMock(); let user = { id: 'A' };
  const { usePantryItems } = await load('src/hooks/usePantryItems.ts', { react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) }, '@/integrations/supabase/client': { supabase: db.supabase } });
  try {
    const a = h.render(usePantryItems);
    const first = a.fetchPantryItems(), duplicate = a.fetchPantryItems(); await tick();
    assert.equal(db.pending.length, 1); assert.equal(db.pending[0].filters.id, 'A');
    db.pending[0].resolve({ data: { pantry_items: ['onion', '', null] }, error: null });
    assert.deepEqual((await first).map(x => x.name), ['onion']);
    assert.deepEqual((await duplicate).map(x => x.name), ['onion']);
    assert.deepEqual((await a.fetchPantryItems()).map(x => x.name), ['onion']);
    a.clearCache(); const late = a.fetchPantryItems(); await tick();
    user = { id: 'B' }; const b = h.render(usePantryItems);
    const bFetch = b.fetchPantryItems(); await tick();
    assert.equal(db.pending[1].signal.aborted, true);
    db.pending[1].resolve({ data: { pantry_items: ['private A'] }, error: null });
    assert.deepEqual(await late, []); assert.deepEqual(await a.fetchPantryItems(), []);
    db.pending[2].resolve({ data: { pantry_items: ['rice'] }, error: null });
    assert.deepEqual((await bFetch).map(x => x.name), ['rice']);
    user = { id: 'A' }; const again = h.render(usePantryItems);
    const now = again.fetchPantryItems(); await tick();
    assert.equal(db.pending.length, 4); assert.deepEqual(await a.fetchPantryItems(), []);
    db.pending[3].resolve({ data: { pantry_items: [] }, error: null }); assert.deepEqual(await now, []);
    again.clearCache(); const invalidated = again.fetchPantryItems(); await tick(); again.clearCache();
    db.pending[4].resolve({ data: { pantry_items: ['stale'] }, error: null }); assert.deepEqual(await invalidated, []);
  } finally { h.unmount(); }
});
test('role lookup fails closed, clears admin immediately on account change and rejects an A-B-A race', async () => {
  const h = harness(), db = databaseMock(); let user = { id: 'A' };
  const { useUserRole } = await load('src/hooks/useUserRole.ts', { react: h.react, '@/contexts/AuthContext': { useAuth: () => ({ user }) }, '@/integrations/supabase/client': { supabase: db.supabase } });
  try {
    assert.equal(h.render(useUserRole).isAdmin, false); await tick();
    db.pending[0].resolve({ data: [{ role: 'user' }, { role: 'admin' }], error: null }); await tick();
    assert.equal(h.render(useUserRole).isAdmin, true);
    user = { id: 'B' }; assert.equal(h.render(useUserRole).isAdmin, false); await tick();
    user = { id: 'A' }; assert.equal(h.render(useUserRole).isAdmin, false); await tick();
    assert.equal(db.pending[1].signal.aborted, true);
    db.pending[1].resolve({ data: [{ role: 'admin' }], error: null }); await tick();
    assert.equal(h.render(useUserRole).isAdmin, false);
    db.pending[2].resolve({ data: null, error: { message: 'denied' } }); await tick();
    assert.equal(h.render(useUserRole).role, null);
    user = null; assert.equal(h.render(useUserRole).role, null);
  } finally { h.unmount(); }
});
test('default pantry seeding is an atomic conditional update, never a refill of an empty pantry', async () => {
  const { initializeDefaultPantryItems, DEFAULT_PANTRY_ITEMS } = await load('src/utils/defaultPantryItems.ts');
  let rows = { A: { id: 'A', pantry_items: [], pantry_details: null }, B: { id: 'B', pantry_items: null, pantry_details: [{ name: 'rice', quantity: 0 }] }, C: { id: 'C', pantry_items: null, pantry_details: null } };
  const db = { from(table) { assert.equal(table, 'profiles'); const conditions = {}; let patch; return { update(values) { patch = values; return this; }, eq(key, value) { conditions[key] = value; return this; }, is(key, value) { conditions[key] = value; return this; }, select() { return this; }, async maybeSingle() { const row = rows[conditions.id]; if (!row || !Object.entries(conditions).every(([key,value]) => row[key] === value)) return { data: null, error: null }; Object.assign(row, patch); return { data: { id: row.id }, error: null }; } }; } };
  assert.equal(await initializeDefaultPantryItems('A', db), false); assert.deepEqual(rows.A.pantry_items, []);
  assert.equal(await initializeDefaultPantryItems('B', db), false); assert.equal(rows.B.pantry_items, null);
  assert.equal(await initializeDefaultPantryItems('C', db), true); assert.deepEqual(rows.C.pantry_items, DEFAULT_PANTRY_ITEMS);
  assert.equal(await initializeDefaultPantryItems('C', db), false);
});

const authSafety = await load('src/lib/authSafety.ts');
test('remember email purges legacy plaintext passwords and never reads or writes them', () => {
  const values = new Map([['quickdish_saved_email', 'user@example.invalid'], ['quickdish_saved_password', 'synthetic-old-password']]);
  const reads = [], writes = [];
  const storage = { getItem(key) { reads.push(key); return values.get(key) ?? null; }, setItem(key,value) { writes.push(key); values.set(key,value); }, removeItem(key) { values.delete(key); } };
  assert.equal(authSafety.rememberedEmail(storage), 'user@example.invalid');
  assert.deepEqual(reads, ['quickdish_saved_email']);
  assert.equal(values.has('quickdish_saved_password'), false);
  authSafety.rememberEmail(storage, 'second@example.invalid', true);
  assert.deepEqual(writes, ['quickdish_saved_email']);
  authSafety.rememberEmail(storage, 'second@example.invalid', false);
  assert.equal(values.size, 0);
  assert.equal(authSafety.rememberedEmail({getItem(){throw Error();},removeItem(){throw Error();}}), '');
});
test('verification links reject explicit errors, unsupported types, duplicates, and incomplete credentials', () => {
  for (const [search, hash] of [['?error=access_denied&code=fake',''],['?code=a&code=b',''], ['?token_hash=example&type=recovery',''],['?token_hash=example&type=bogus',''],['?token_hash=example',''],['','#access_token=example'],['?code=example','#access_token=a&refresh_token=b'],['?code=example','#error_description=expired']]) assert.equal(authSafety.parseVerificationLink(search,hash).kind,'invalid');
  assert.deepEqual(authSafety.parseVerificationLink('?token_hash=synthetic&type=signup',''), {kind:'otp',token_hash:'synthetic',type:'signup'});
  assert.equal(authSafety.parseVerificationLink('?code=synthetic','').kind,'code');
  assert.equal(authSafety.parseVerificationLink('','#access_token=synthetic&refresh_token=synthetic&type=signup').kind,'tokens');
  assert.equal(authSafety.parseVerificationLink('','').kind,'session');
});
test('catalog explicitly requests verified recipes and rejects unverified or malformed records', async () => {
  let condition, signal;
  const rows = [{ ...fixture, recipe_id: 'valid', verified: true, category: 'Dinner' }, { ...fixture, recipe_id: 'unverified', verified: false }, {...fixture, recipe_id:'malformed', verified:true, ingredients:[]}];
  const builder = { select(){return this;}, eq(...args){condition=args;return this;}, order(){return this;}, range(){return this;}, abortSignal(value){signal=value; return Promise.resolve({data:rows,error:null});} };
  const { fetchVerifiedCatalog, decodeCatalogRecipe } = await load('src/hooks/useAllRecipes.ts', {'@tanstack/react-query':{},'@/integrations/supabase/client':{supabase:{from:()=>builder}},'@/lib/generatedRecipeSchema':{decodeGeneratedRecipe},'@/utils/errorHandling':{retryOperation: fn=>fn()}});
  const recipes = await fetchVerifiedCatalog(new AbortController().signal);
  assert.deepEqual(condition,['verified',true]); assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(recipes.map(r=>r.id), ['valid']); assert.equal(recipes[0].isAiGenerated,false); assert.equal(recipes[0].isVerified,true);
  assert.equal(decodeCatalogRecipe({...fixture,verified:'true'}),null);
});
test('AI response validation, same-account reentry, duplicate clicks and unmount isolation', async () => {
  const h = harness(), pending = [], saved = [], notices = [], additions = [];
  let user = {id:'A'};
  const reply = { recipe:{id:'ai-example',name:'Soup',servings:2,ingredients:fixture.ingredients,instructions:fixture.instructions},generationsRemaining:0 };
  const { useAiRecipeGeneration, decodeAiResponse } = await load('src/hooks/useAiRecipeGeneration.ts', {
    react:h.react, '@/contexts/AuthContext':{useAuth:()=>({user})}, '@/hooks/use-toast':{useToast:()=>({toast:value=>{notices.push(value);return {dismiss(){}};}})}, '@/hooks/useGeneratedRecipes':{useGeneratedRecipes:()=>({addGeneratedRecipe:r=>additions.push(r)})}, '@tanstack/react-query':{useQueryClient:()=>({invalidateQueries(){}})}, '@/constants/limits':{AI_GENERATION_LIMITS:{FREE:1,PREMIUM:5},getAiGenerationLimit:()=>1}, '@/utils/stripe':{getVerifiedSubscription:async()=>({isPremium:false})}, '@/lib/generatedRecipeSchema':{decodeGeneratedRecipe}, '@/integrations/supabase/client':{supabase:{functions:{invoke(){const d=deferred();pending.push(d);return d.promise;}},from:()=>({insert(value){saved.push(value);return this;},select(){return this;},maybeSingle:async()=>({data:{id:'saved'},error:null})})}} });
  assert.equal(decodeAiResponse({recipe:{id:'ai-invalid'}}),null);
  assert.equal(decodeAiResponse({...reply,generationsRemaining:-1}).remaining,null);
  const firstHook=h.render(useAiRecipeGeneration), first=firstHook.generateRecipe('soup');
  assert.equal(await firstHook.generateRecipe('second click'),null); assert.equal(pending.length,1);
  user={id:'B'}; h.render(useAiRecipeGeneration); user={id:'A'}; const current=h.render(useAiRecipeGeneration);
  assert.equal(current.generationsRemaining,null); assert.equal(current.isGenerating,false);
  pending[0].resolve({data:reply,error:null}); assert.equal(await first,null); assert.equal(saved.length,0);
  const second=current.generateRecipe('soup'); pending[1].resolve({data:reply,error:null}); assert.equal((await second).id,'ai-example');
  assert.deepEqual(saved,[{user_id:'A',recipe_id:'ai-example'}]); assert.equal(additions.length,1);
  const third=h.render(useAiRecipeGeneration).generateRecipe('new'); h.unmount(); pending[2].resolve({data:reply,error:null}); assert.equal(await third,null); assert.equal(saved.length,1);
});

const avatarSafety = await load('src/lib/avatarSafety.ts');
test('avatar input requires bounded matching raster signatures and canonical owned paths', async () => {
  const owner='00000000-0000-0000-0000-000000000001', nonce='12345678-1234-1234-1234-123456789012';
  assert.equal(avatarSafety.avatarObjectPath(owner,nonce),owner+'/'+nonce+'.jpg');
  assert.throws(()=>avatarSafety.avatarObjectPath('../other',nonce));
  assert.throws(()=>avatarSafety.avatarObjectPath(owner,'payload.svg'));
  const jpeg = new Uint8Array([255,216,255,224,0,0]);
  assert.equal(await avatarSafety.validateAvatarSource(new Blob([jpeg],{type:'image/jpeg'})),'image/jpeg');
  assert.equal(await avatarSafety.validateAvatarSource(new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'})),'image/png');
  assert.equal(await avatarSafety.validateAvatarSource(new Blob(['RIFF0000WEBP'],{type:'image/webp'})),'image/webp');
  for (const value of [new Blob([], {type:'image/jpeg'}), new Blob(['<svg/>'],{type:'image/svg+xml'}), new Blob(['not an image'],{type:'image/jpeg'}), new Blob([jpeg],{type:'image/png'}), new Blob([new Uint8Array(avatarSafety.MAX_AVATAR_BYTES+1)],{type:'image/jpeg'})]) await assert.rejects(avatarSafety.validateAvatarSource(value));
});
test('avatar normalization removes source bytes and metadata and caps dimensions', async () => {
  const oldImage=globalThis.Image, oldDocument=globalThis.document; let rendered=false, exported=false, canvas;
  try {
    globalThis.Image=class { naturalWidth=1600; naturalHeight=800; async decode(){} };
    globalThis.document={createElement(type){assert.equal(type,'canvas');canvas={width:0,height:0,getContext:()=>({fillRect(){},drawImage(){rendered=true;}}),toBlob(cb,type,quality){assert.equal(type,'image/jpeg');assert.equal(quality,0.85);exported=true;cb(new Blob(['encoded'],{type}));}};return canvas;}};
    const result=await avatarSafety.sanitizeAvatar(new Blob([new Uint8Array([255,216,255]),'private metadata'],{type:'image/jpeg'}));
    assert.equal(await result.text(),'encoded');assert.equal(canvas.width,768);assert.equal(canvas.height,384);assert.equal(rendered&&exported,true);
    globalThis.Image=class {naturalWidth=10000;naturalHeight=10000;async decode(){}};
    await assert.rejects(avatarSafety.sanitizeAvatar(new Blob([new Uint8Array([255,216,255])],{type:'image/jpeg'})));
  } finally {globalThis.Image=oldImage;globalThis.document=oldDocument;}
});
test('avatar picker ignores superseded decoding and unmount results', async () => {
  const h=harness(), pending=[], notices=[];
  const {useAvatarSelection}=await load('src/hooks/useAvatarSelection.ts',{react:h.react,'@/lib/avatarSafety':{sanitizeAvatar(){const d=deferred();pending.push(d);return d.promise;}},'@/hooks/use-toast':{useToast:()=>({toast:value=>notices.push(value)})}});
  const initial=h.render(useAvatarSelection);const first=initial.selectAvatar({}), second=initial.selectAvatar({});
  const newer=new Blob(['new'],{type:'image/jpeg'});pending[1].resolve(newer);await second;
  pending[0].resolve(new Blob(['old'],{type:'image/jpeg'}));await first;
  const current=h.render(useAvatarSelection);assert.equal(current.avatarFile,newer);assert.equal(current.isPreparing,false);
  const third=current.selectAvatar({});h.unmount();pending[2].resolve(new Blob(['late']));await third;assert.equal(notices.length,0);
});
const recoverySafety=await load('src/lib/passwordRecovery.ts');
test('password recovery links reject errors, competing tokens and non-recovery types',()=>{
  for (const [search,hash] of [['?error=access_denied',''],['?token_hash=x&type=signup',''],['?token_hash=x',''],['?code=a&code=b',''],['?code=a','#token_hash=b'],['?code=a','#access_token=b&refresh_token=c&type=recovery'],['','#access_token=a&type=recovery'],['','#access_token=a&refresh_token=b&type=signup'],['?access_token=x&refresh_token=y','']]) assert.equal(recoverySafety.parseRecoveryLink(search,hash).kind,'invalid');
  assert.deepEqual(recoverySafety.parseRecoveryLink('?token_hash=synthetic&type=recovery',''),{kind:'otp',tokenHash:'synthetic'});
  assert.equal(recoverySafety.parseRecoveryLink('?code=synthetic','').kind,'code');assert.equal(recoverySafety.parseRecoveryLink('','#access_token=a&refresh_token=b&type=recovery').kind,'implicit');
});
test('recovery grants require SDK recovery event and exact session, expire, and cannot survive relogin',async()=>{
  let now=100; const tracker=recoverySafety.createRecoveryTracker(()=>now);
  const session=(id,sid,version=1)=>({user:{id},access_token:'fake.'+Buffer.from(JSON.stringify({session_id:sid,version})).toString('base64url')+'.synthetic'});
  const a=session('A','original'),refresh=session('A','original',2),relogin=session('A','new'),b=session('B','original');
  tracker.observe('SIGNED_IN',a,true);assert.equal(tracker.matches(a),false);
  tracker.observe('PASSWORD_RECOVERY',a,false);assert.equal(tracker.matches(a),false);
  const wait=tracker.waitFor(a,100);tracker.observe('PASSWORD_RECOVERY',a,true);assert.equal(await wait,true);
  tracker.observe('TOKEN_REFRESHED',refresh,true);assert.equal(tracker.matches(refresh),true);assert.equal(tracker.matches(b),false);
  tracker.observe('SIGNED_IN',relogin,true);assert.equal(tracker.matches(a),false);assert.equal(tracker.matches(relogin),false);
  tracker.observe('PASSWORD_RECOVERY',a,true);tracker.observe('SIGNED_IN',b,true);tracker.observe('SIGNED_IN',a,true);assert.equal(tracker.matches(a),false);
  tracker.observe('PASSWORD_RECOVERY',a,true);now+=15*60*1000;assert.equal(tracker.matches(a),false);
  tracker.observe('PASSWORD_RECOVERY',a,true);tracker.observe('SIGNED_OUT',null,true);assert.equal(tracker.matches(a),false);
});
test('web voice search has one active capture, full transcript, one completion and no late callbacks', async () => {
  const h=harness(), heard=[], complete=[], instances=[]; const oldWindow=globalThis.window;
  try {
    globalThis.window={SpeechRecognition:class{constructor(){instances.push(this);}start(){}abort(){this.aborted=true;}}};
    const {useVoiceSearch}=await load('src/hooks/useVoiceSearch.ts',{react:h.react,'@capacitor/core':{Capacitor:{isNativePlatform:()=>false}},'@/hooks/use-toast':{useToast:()=>({toast(){}})}});
    const render=()=>h.render(()=>useVoiceSearch(text=>heard.push(text),text=>complete.push(text)));
    render();await new Promise(setImmediate);const first=render();assert.equal(first.isSupported,true);
    await first.startListening();await first.startListening();assert.equal(instances.length,1);
    const capture=instances[0], late=capture.onresult;
    capture.onresult({results:[{0:{transcript:'tomato'},isFinal:true},{0:{transcript:'soup'},isFinal:false}]});
    capture.onend();assert.deepEqual(heard,['tomato soup']);assert.deepEqual(complete,['tomato soup']);assert.equal(capture.aborted,true);
    late({results:[{0:{transcript:'late'}}]});assert.equal(heard.length,1);
    const next=render();await next.startListening();const current=instances[1], later=current.onresult;h.unmount();later({results:[{0:{transcript:'after unmount'}}]});assert.equal(current.aborted,true);assert.equal(complete.length,1);assert.equal(heard.length,1);
  } finally {globalThis.window=oldWindow;}
});
test('native voice cancels pending permission and removes listeners without submitting after unmount', async()=>{
  const h=harness(), permissions=[], handles=[], heard=[], complete=[];let started=0,stopped=0;
  const native={available:async()=>({available:true}),requestPermissions(){const d=deferred();permissions.push(d);return d.promise;},addListener:async(event,callback)=>{const handle={event,callback,removed:false,async remove(){this.removed=true;}};handles.push(handle);return handle;},start:async()=>{started++;return {matches:[]};},stop:async()=>{stopped++;}};
  const {useVoiceSearch}=await load('src/hooks/useVoiceSearch.ts',{react:h.react,'@capacitor/core':{Capacitor:{isNativePlatform:()=>true}},'@capacitor-community/speech-recognition':{SpeechRecognition:native},'@/hooks/use-toast':{useToast:()=>({toast(){}})}});
  const render=()=>h.render(()=>useVoiceSearch(text=>heard.push(text),text=>complete.push(text)));
  render();await new Promise(setImmediate);let state=render();assert.equal(state.isSupported,true);
  const first=state.startListening();await state.startListening();await new Promise(setImmediate);assert.equal(permissions.length,1);
  state.stopListening();permissions[0].resolve({speechRecognition:'granted'});await first;await new Promise(setImmediate);assert.equal(started,0);assert.equal(handles.length,0);
  state=render();const second=state.startListening();await new Promise(setImmediate);permissions[1].resolve({speechRecognition:'granted'});await second;assert.equal(started,1);
  handles[0].callback({matches:['rice']});h.unmount();handles[0].callback({matches:['late']});await new Promise(setImmediate);assert.deepEqual(heard,['rice']);assert.deepEqual(complete,[]);assert.equal(stopped,1);assert.ok(handles.every(handle=>handle.removed));
});
