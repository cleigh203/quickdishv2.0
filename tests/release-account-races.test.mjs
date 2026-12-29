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
