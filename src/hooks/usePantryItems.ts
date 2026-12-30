import { useState, useCallback, useRef, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import type { PantryItem } from '@/types/pantry';

const CACHE_DURATION = 5 * 60 * 1000;
type Cache = { items: PantryItem[]; timestamp: number };
type Request = { controller: AbortController; promise: Promise<PantryItem[]> };
const newScope = (owner: string | null) => ({ owner, lifecycle: null as object | null, cache: null as Cache | null, request: null as Request | null });

export const usePantryItems = () => {
  const { user } = useAuth();
  const owner = user?.id ?? null;
  const ref = useRef(newScope(owner));
  if (ref.current.owner !== owner) ref.current = newScope(owner);
  const scope = ref.current;
  const [state, setState] = useState({ scope, loading: false });
  const current = useCallback((lifecycle: object | null) => Boolean(lifecycle && ref.current === scope && scope.lifecycle === lifecycle), [scope]);
  useEffect(() => {
    const lifecycle = {};
    scope.lifecycle = lifecycle;
    return () => { scope.lifecycle = null; scope.request?.controller.abort(); scope.request = null; scope.cache = null; };
  }, [scope]);
  const fetchPantryItems = useCallback(async (): Promise<PantryItem[]> => {
    const lifecycle = scope.lifecycle;
    if (!scope.owner || !current(lifecycle)) return [];
    if (scope.request) return scope.request.promise;
    if (scope.cache && Date.now() - scope.cache.timestamp < CACHE_DURATION) return scope.cache.items;
    const controller = new AbortController();
    const request: Request = { controller, promise: Promise.resolve([]) };
    scope.request = request;
    setState({ scope, loading: true });
    const isCurrent = () => current(lifecycle) && scope.request === request;
    const timer = setTimeout(() => controller.abort(), 5000);
    request.promise = (async () => {
      try {
        const { data, error } = await supabase.from('profiles').select('pantry_items').eq('id', scope.owner).abortSignal(controller.signal).maybeSingle();
        if (!isCurrent()) return [];
        if (error || controller.signal.aborted || !data) return scope.cache?.items ?? [];
        const names = Array.isArray(data.pantry_items) ? data.pantry_items.filter((name): name is string => typeof name === 'string' && Boolean(name.trim())) : [];
        const items: PantryItem[] = names.map((name, i) => ({ id: 'pantry-' + i, name, quantity: 1, unit: 'unit', category: 'other', addedDate: new Date().toISOString() }));
        scope.cache = { items, timestamp: Date.now() };
        return items;
      } catch { return isCurrent() ? scope.cache?.items ?? [] : []; }
      finally {
        clearTimeout(timer);
        if (isCurrent()) { scope.request = null; setState({ scope, loading: false }); }
      }
    })();
    return request.promise;
  }, [scope, current]);
  const clearCache = useCallback(() => {
    if (!current(scope.lifecycle)) return;
    scope.cache = null;
    scope.request?.controller.abort(); scope.request = null;
    setState({ scope, loading: false });
  }, [scope, current]);
  return { fetchPantryItems, clearCache, loading: state.scope === scope && state.loading };
};
