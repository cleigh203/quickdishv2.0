import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function load(path, deps) {
  const source = await readFile(new URL('../' + path, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(id => { assert.ok(Object.hasOwn(deps, id), 'Unknown import: ' + id); return deps[id]; }, module, module.exports);
  return module.exports;
}
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function harness() {
  const slots = [], effects = []; let i = 0;
  const react = {
    createContext: () => ({ Provider: 'Provider' }),
    useRef: value => slots[i++] ??= { current: value },
    useState(initial) { const n = i++; slots[n] ??= { value: typeof initial === 'function' ? initial() : initial }; return [slots[n].value, value => { slots[n].value = typeof value === 'function' ? value(slots[n].value) : value; }]; },
    useEffect(fn, deps) { const n = i++; if (!slots[n]?.deps || deps.some((v,j) => v !== slots[n].deps[j])) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: fn() }; }); },
  };
  return { react, render(fn) { i = 0; const result = fn(); while (effects.length) effects.shift()(); return result.props.value; }, unmount() { for (const slot of slots) slot?.cleanup?.(); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test('onboarding hides on auth routes, discards late A/B reads, and writes only the active user', async () => {
  const h = harness(), reads = [], writes = [], notices = [];
  let user = { id: 'A' }, pathname = '/', loading = false;
  const previousStorage = globalThis.localStorage;
  const localWrites = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: (...args) => localWrites.push(args) } });
  try {
    const { OnboardingProvider } = await load('src/contexts/OnboardingContext.tsx', {
      react: h.react, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
      '@/contexts/AuthContext': { useAuth: () => ({ user, loading }) }, 'react-router-dom': { useLocation: () => ({ pathname }) }, sonner: { toast: { error: m => notices.push(m) } },
      '@/integrations/supabase/client': { supabase: { from(table) {
        assert.equal(table, 'profiles'); let id, signal, update;
        return { select() { return this; }, update(value) { update = value; return this; }, eq(column, value) { assert.equal(column, 'id'); id = value; return this; }, abortSignal(value) { signal = value; return this; }, maybeSingle() { if (update) { writes.push({ id, update }); return Promise.resolve({ data: { id } }); } const d = deferred(); reads.push({ ...d, id, signal }); return d.promise; } };
      } } },
    });
    const render = () => h.render(() => OnboardingProvider({ children: null }));
    const oldA = render(); assert.equal(oldA.isOnboardingActive, false);
    user = { id: 'B' }; assert.equal(render().isOnboardingActive, false); assert.equal(reads[0].signal.aborted, true);
    reads[0].resolve({ data: { has_completed_onboarding: false } }); await tick();
    assert.equal(render().isOnboardingActive, false);
    reads[1].resolve({ data: { has_completed_onboarding: true } }); await tick(); assert.equal(render().hasSeenOnboarding, true);
    oldA.completeOnboarding(); assert.equal(writes.length, 0);
    user = { id: 'A' }; render();
    oldA.completeOnboarding(); assert.equal(writes.length, 0);
    reads[2].resolve({ data: { has_completed_onboarding: false } }); await tick();
    assert.equal(render().isOnboardingActive, true);
    pathname = '/auth'; assert.equal(render().isOnboardingActive, false);
    pathname = '/'; render(); reads[3].resolve({ data: { has_completed_onboarding: false } }); await tick();
    await render().skipOnboarding(); assert.equal(render().isOnboardingActive, false);
    assert.deepEqual(writes, [{ id: 'A', update: { has_completed_onboarding: true } }]); assert.deepEqual(localWrites, []);
    user = null; loading = true; assert.equal(render().isOnboardingActive, false);
    loading = false; render(); await tick(); assert.equal(render().isOnboardingActive, true);
    await render().completeOnboarding(); assert.deepEqual(localWrites, [['hasSeenOnboarding', 'true']]); assert.equal(writes.length, 1); assert.deepEqual(notices, []);
    h.unmount();
  } finally { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: previousStorage }); }
});
test('analytics records counts without sending search phrases, ingredient values, or raw errors', async () => {
  const events = [];
  const analytics = await load('src/utils/analytics.ts', { '@/integrations/supabase/client': { supabase: { auth: { getUser: async () => ({ data: { user: { id: 'A' } } }) }, from: name => { assert.equal(name, 'analytics_events'); return { insert: async row => events.push(row) }; } } } });
  await analytics.trackSearch('private search', 4);
  await analytics.trackAIGeneration(['private ingredient','another']);
  await analytics.trackChatError('private provider response','private context');
  assert.deepEqual(events.map(event => event.metadata), [{ query_length: 14, result_count: 4 }, { ingredient_count: 2 }, { has_context: true, has_error: true }]);
  assert.ok(events.every(event => event.user_id === 'A'));
});
