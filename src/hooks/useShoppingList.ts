import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { deduplicateShoppingList } from '@/utils/shoppingListUtils';

interface ShoppingItem { id: number; item: string; amount?: string; checked: boolean; recipes?: string[] }
const EMPTY: ShoppingItem[] = [];
const FIELDS = 'id, items, updated_at, version' as const;
const CACHE_DURATION = 60_000, QUERY_TIMEOUT = 30_000, SAVE_DEBOUNCE = 1_000;
interface Revision { id: string; items: ShoppingItem[]; updated_at: string | null; version: number }
interface Scope {
  owner: string | undefined; life: object | null; base: Revision | null; items: ShoppingItem[];
  pending: ShoppingItem[] | null; timer: ReturnType<typeof setTimeout> | null;
  read: AbortController | null; write: AbortController | null; exclusive: boolean;
  refresh: boolean; updated: number; error: string | null;
}
const newScope = (owner?: string): Scope => ({ owner, life: null, base: null, items: [], pending: null, timer: null, read: null, write: null, exclusive: false, refresh: true, updated: 0, error: null });
export const shoppingRevision = (previous: string | null, now = Date.now()): string => {
  const last = previous ? Date.parse(previous) : NaN;
  return new Date(Math.max(now, Number.isFinite(last) ? last + 1 : now)).toISOString();
};
const conflict = () => new Error('shopping-list-conflict');
// Never coerce unreadable persisted data into an empty list that then gets saved.
export function decodeShoppingItems(value: unknown): ShoppingItem[] | null {
  if (!Array.isArray(value)) return null;
  const ids = new Set<number>(), result: ShoppingItem[] = [];
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') return null;
    const row = candidate as Record<string, unknown>;
    if (typeof row.id !== 'number' || !Number.isSafeInteger(row.id) || row.id < 0 || ids.has(row.id) || typeof row.item !== 'string' || !row.item.trim() || typeof row.checked !== 'boolean' || (row.amount !== undefined && typeof row.amount !== 'string') || (row.recipes !== undefined && (!Array.isArray(row.recipes) || !row.recipes.every(v => typeof v === 'string')))) return null;
    ids.add(row.id);
    result.push({ id: row.id, item: row.item, checked: row.checked, ...(typeof row.amount === 'string' ? { amount: row.amount } : {}), ...(Array.isArray(row.recipes) ? { recipes: [...row.recipes] as string[] } : {}) });
  }
  return result;
}
function decodeRevision(row: { id: string; items: unknown; updated_at: string | null; version: number }): Revision {
  const items = decodeShoppingItems(row.items);
  if (!items || !row.id || !Number.isSafeInteger(row.version) || row.version < 0 || (row.updated_at !== null && !Number.isFinite(Date.parse(row.updated_at)))) throw new Error('Unreadable shopping list');
  return { ...row, items: deduplicateShoppingList(items) };
}
const serialize = (items: ShoppingItem[]): Json => items.map(item => ({ id: item.id, item: item.item, checked: item.checked, ...(item.amount !== undefined ? { amount: item.amount } : {}), ...(item.recipes !== undefined ? { recipes: item.recipes } : {}) }));
const deadline = (controller: AbortController) => setTimeout(() => controller.abort(), QUERY_TIMEOUT);
const checkedItems = (items: unknown) => {
  const decoded = decodeShoppingItems(items);
  if (!decoded) throw new Error('Invalid shopping items');
  return deduplicateShoppingList(decoded);
};

export const useShoppingList = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const owner = user?.id;
  const scopeRef = useRef(newScope(owner));
  if (scopeRef.current.owner !== owner) scopeRef.current = newScope(owner);
  const scope = scopeRef.current;
  const [state, setState] = useState({ scope, items: EMPTY, loading: true, saving: false, error: null as string | null });
  const current = useCallback((life: object | null) => !!life && scopeRef.current === scope && scope.life === life, [scope]);
  const publish = useCallback((life: object | null) => {
    if (current(life)) setState({ scope, items: scope.items, loading: !!scope.read, saving: !!scope.write || !!scope.pending, error: scope.error });
  }, [current, scope]);
  const notReady = useCallback(() => toast({ title: 'Shopping list not ready', description: 'Wait for syncing or Force Sync before editing.', variant: 'destructive' }), [toast]);
  const fail = useCallback((life: object, error: unknown) => {
    if (!current(life)) return;
    scope.refresh = true; scope.pending = null;
    if (scope.timer) clearTimeout(scope.timer); scope.timer = null;
    if (scope.base) scope.items = scope.base.items;
    scope.error = error instanceof Error && error.message === 'shopping-list-conflict' ? 'conflict' : 'error';
    toast({ title: scope.error === 'conflict' ? 'Shopping list changed on another device' : 'Shopping changes could not be confirmed', description: 'Force Sync to load the latest list before reapplying your edits.', variant: 'destructive' });
    publish(life);
  }, [current, scope, toast, publish]);
  const readGuest = useCallback((life: object) => {
    try {
      const raw = localStorage.getItem('shoppingList');
      scope.items = checkedItems(raw === null ? [] : JSON.parse(raw));
      scope.refresh = false; scope.error = null;
    } catch { scope.refresh = true; scope.error = 'error'; toast({ title: 'Local shopping list could not be read', description: 'Existing data was preserved.', variant: 'destructive' }); }
    publish(life);
  }, [scope, toast, publish]);
  const fetchShoppingList = useCallback(async (force = false) => {
    const life = scope.life;
    if (!current(life) || !life || scope.read || scope.write || scope.pending) return;
    if (!owner) { readGuest(life); return; }
    if (!force && !scope.refresh && scope.base && Date.now() - scope.updated < CACHE_DURATION) return;
    const controller = new AbortController(); scope.read = controller;
    const timeout = deadline(controller); publish(life);
    try {
      const result = await supabase.from('shopping_lists').select(FIELDS).eq('user_id', owner).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).abortSignal(controller.signal);
      if (!current(life)) return;
      if (result.error || controller.signal.aborted || !result.data) throw result.error || new Error('Unconfirmed shopping list read');
      let row = result.data[0];
      if (!row) {
        const created = await supabase.from('shopping_lists').insert({ user_id: owner, items: [] }).select(FIELDS).abortSignal(controller.signal).single();
        if (!current(life)) return;
        if (controller.signal.aborted) throw new Error('Unconfirmed shopping list creation');
        // A second device may create the one allowed row after our initial read.
        // Only a definite unique violation is safe to recover from by reading it.
        if (created.error?.code === '23505') {
          const existing = await supabase.from('shopping_lists').select(FIELDS).eq('user_id', owner).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).abortSignal(controller.signal);
          if (!current(life)) return;
          if (existing.error || controller.signal.aborted || !existing.data?.[0]) throw existing.error || new Error('Unconfirmed shopping list creation');
          row = existing.data[0];
        } else {
          if (created.error || !created.data) throw created.error || new Error('Unconfirmed shopping list creation');
          row = created.data;
        }
      }
      scope.base = decodeRevision(row); scope.items = scope.base.items;
      scope.refresh = false; scope.error = null; scope.updated = Date.now();
    } catch (error) { fail(life, error); }
    finally { clearTimeout(timeout); if (current(life) && scope.read === controller) { scope.read = null; publish(life); } }
  }, [scope, owner, current, readGuest, publish, fail]);
  const commit = useCallback(async (life: object, controller: AbortController, base: Revision, items: ShoppingItem[]) => {
    if (!current(life) || controller.signal.aborted || !owner) throw conflict();
    const { data, error } = await supabase.from('shopping_lists').update({ items: serialize(items), updated_at: shoppingRevision(base.updated_at) }).eq('id', base.id).eq('user_id', owner).eq('version', base.version).select(FIELDS).abortSignal(controller.signal).maybeSingle();
    if (error) throw error;
    if (!current(life) || controller.signal.aborted || !data || data.id !== base.id || data.version <= base.version) throw conflict();
    return decodeRevision(data);
  }, [current, owner]);
  const flush = useCallback(async function flushPending() {
    const life = scope.life;
    if (!life || !current(life)) return;
    scope.timer = null;
    if (!scope.pending || scope.refresh || !scope.base) return;
    if (scope.write) { scope.timer = setTimeout(flushPending, SAVE_DEBOUNCE); return; }
    const controller = new AbortController(); scope.write = controller;
    const items = scope.pending; scope.pending = null;
    const timeout = deadline(controller); publish(life);
    try {
      const confirmed = await commit(life, controller, scope.base, items);
      if (!current(life)) return;
      scope.base = confirmed;
      scope.updated = Date.now(); scope.error = null;
      if (!scope.pending) scope.items = scope.base.items;
    } catch (error) { fail(life, error); }
    finally { clearTimeout(timeout); if (current(life) && scope.write === controller) { scope.write = null; publish(life); } }
  }, [scope, current, commit, fail, publish]);
  useEffect(() => {
    const life = {}; scope.life = life;
    scope.items = []; scope.base = null; scope.refresh = true; scope.error = null; scope.pending = null; scope.updated = 0;
    void fetchShoppingList(true);
    const channel = owner ? supabase.channel('shopping-list-changes-' + owner + '-' + crypto.randomUUID()).on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'shopping_lists', filter: 'user_id=eq.' + owner }, payload => {
      if (!current(life) || scope.refresh || scope.read || scope.write || scope.pending || !scope.base) return;
      const row = payload.new;
      if (row.id !== scope.base.id || typeof row.version !== 'number' || row.version <= scope.base.version) return;
      // Re-read under RLS rather than trusting an arbitrary realtime payload.
      void fetchShoppingList(true);
    }).subscribe() : null;
    return () => {
      scope.life = null; scope.read?.abort(); scope.write?.abort(); scope.read = null; scope.write = null;
      if (scope.timer) clearTimeout(scope.timer); scope.timer = null; scope.pending = null; scope.exclusive = false;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [scope, owner, current, fetchShoppingList]);
  const updateShoppingList = useCallback((updater: (prev: ShoppingItem[]) => ShoppingItem[]) => {
    const life = scope.life;
    if (!life || !current(life)) return;
    if (scope.read || scope.exclusive || scope.refresh || (owner && !scope.base)) { notReady(); return; }
    try {
      const items = checkedItems(updater(scope.items));
      if (!owner) { localStorage.setItem('shoppingList', JSON.stringify(items)); scope.items = items; publish(life); return; }
      scope.items = items; scope.pending = items;
      if (scope.timer) clearTimeout(scope.timer);
      scope.timer = setTimeout(flush, SAVE_DEBOUNCE); publish(life);
    } catch { toast({ title: 'Shopping list could not be saved', variant: 'destructive' }); }
  }, [scope, current, owner, notReady, toast, publish, flush]);
  const merge = useCallback((existing: ShoppingItem[], incoming: Omit<ShoppingItem, 'id' | 'checked'>[]) => {
    const max = existing.reduce((id, item) => Math.max(id, item.id), 0);
    return checkedItems([...existing, ...incoming.map((item, i) => ({ ...item, id: max + i + 1, checked: false }))]);
  }, []);
  const addItems = useCallback((items: Omit<ShoppingItem, 'id' | 'checked'>[]) => updateShoppingList(prev => merge(prev, items)), [merge, updateShoppingList]);
  const toggleItem = useCallback((id: number) => updateShoppingList(prev => prev.map(item => item.id === id ? { ...item, checked: !item.checked } : item)), [updateShoppingList]);
  const removeItem = useCallback((id: number) => updateShoppingList(prev => prev.filter(item => item.id !== id)), [updateShoppingList]);
  const clearCompleted = useCallback(() => updateShoppingList(prev => prev.filter(item => !item.checked)), [updateShoppingList]);
  const clearAll = useCallback(() => updateShoppingList(() => []), [updateShoppingList]);
  const setList = useCallback((items: ShoppingItem[]) => updateShoppingList(() => items), [updateShoppingList]);
  const exclusive = useCallback(async (transform: (items: ShoppingItem[]) => ShoppingItem[], fresh: boolean) => {
    const life = scope.life;
    if (!life || !current(life)) return false;
    if (!owner || !scope.base || scope.read || scope.write || scope.pending || scope.refresh) { notReady(); return false; }
    const controller = new AbortController(); scope.write = controller; scope.exclusive = true;
    const timeout = deadline(controller); publish(life);
    try {
      let base = scope.base;
      if (fresh) {
        const { data, error } = await supabase.from('shopping_lists').select(FIELDS).eq('id', base.id).eq('user_id', owner).abortSignal(controller.signal).single();
        if (!current(life)) return false;
        if (error || !data || controller.signal.aborted) throw error || conflict();
        base = decodeRevision(data);
      }
      const result = await commit(life, controller, base, checkedItems(transform(base.items)));
      if (!current(life)) return false;
      scope.base = result; scope.items = result.items; scope.updated = Date.now(); scope.error = null;
      return true;
    } catch (error) { fail(life, error); return false; }
    finally { clearTimeout(timeout); if (current(life) && scope.write === controller) { scope.write = null; scope.exclusive = false; publish(life); } }
  }, [scope, owner, current, notReady, publish, commit, fail]);
  const appendItems = useCallback(async (items: Omit<ShoppingItem, 'id' | 'checked'>[]) => {
    if (!items.length) return false;
    return exclusive(prev => merge(prev, items), true);
  }, [exclusive, merge]);
  const replaceList = useCallback(async (items: ShoppingItem[]) => { if (!owner) setList(items); else await exclusive(() => items, false); }, [owner, setList, exclusive]);
  const forceSync = useCallback(async () => { if (!current(scope.life)) return; if (scope.write || scope.pending) { notReady(); return; } await fetchShoppingList(true); }, [scope, current, notReady, fetchShoppingList]);
  return { shoppingList: state.scope === scope ? state.items : EMPTY, loading: state.scope !== scope || state.loading, saving: state.scope === scope && state.saving, syncError: state.scope === scope ? state.error : null, addItems, appendItems, toggleItem, removeItem, clearCompleted, clearAll, setList, replaceList, refetch: forceSync, forceSync };
};
