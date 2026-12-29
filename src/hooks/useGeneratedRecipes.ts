import { useState, useEffect, useRef, useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { Recipe } from '@/types/recipe';
import { useAuth } from '@/contexts/AuthContext';
import { decodeGeneratedRecipe } from '@/lib/generatedRecipeSchema';

const EMPTY_GENERATED_RECIPES: Recipe[] = [];
export const useGeneratedRecipes = () => {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const scopeRef = useRef({ owner: userId, additions: new Map<string, Recipe>() });
  if (scopeRef.current.owner !== userId) scopeRef.current = { owner: userId, additions: new Map() };
  const scope = scopeRef.current;
  const [state, setState] = useState<{ scope: typeof scope; recipes: Recipe[]; loading: boolean }>({ scope, recipes: [], loading: Boolean(userId) });
  const requestRef = useRef<AbortController | null>(null);
  const active = useRef(false);
  const current = useCallback(() => active.current && scopeRef.current === scope, [scope]);
  const addGeneratedRecipe = useCallback((recipe: Recipe) => {
    if (!userId || !current()) return;
    scope.additions.set(recipe.id, recipe);
    setState(prev => ({ scope, loading: false, recipes: [recipe, ...(prev.scope === scope ? prev.recipes.filter(r => r.id !== recipe.id) : [])] }));
  }, [current, scope, userId]);
  const fetchGeneratedRecipes = useCallback(async () => {
    if (!current()) return;
    requestRef.current?.abort();
    if (!userId) { setState({ scope, recipes: [], loading: false }); return; }
    const controller = new AbortController();
    requestRef.current = controller;
    setState(prev => ({ scope, recipes: prev.scope === scope ? prev.recipes : [], loading: true }));
    const isCurrent = () => current() && requestRef.current === controller && !controller.signal.aborted;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const rows: Recipe[] = [];
      const pageSize = 200;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('generated_recipes').select('*').eq('user_id', userId)
          .order('created_at', { ascending: false }).order('id', { ascending: true }).range(offset, offset + pageSize - 1).abortSignal(controller.signal);
        if (!isCurrent()) return;
        if (error) throw error;
        const page = data ?? [];
        rows.push(...page.map(decodeGeneratedRecipe).filter((r): r is Recipe => r !== null));
        if (page.length < pageSize) break;
      }
      if (isCurrent()) {
        const loadedIds = new Set(rows.map(recipe => recipe.id));
        const added = [...scope.additions.values()].filter(recipe => !loadedIds.has(recipe.id));
        scope.additions.clear();
        setState({ scope, recipes: [...added, ...rows], loading: false });
      }
    } catch {
      // Preserve previously loaded data for this account, never data from another account.
    } finally {
      clearTimeout(timeout);
      if (current() && requestRef.current === controller) setState(prev => prev.scope === scope ? { ...prev, loading: false } : { scope, recipes: [], loading: false });
    }
  }, [current, scope, userId]);
  useEffect(() => {
    active.current = true;
    void fetchGeneratedRecipes();
    return () => { active.current = false; requestRef.current?.abort(); };
  }, [fetchGeneratedRecipes]);
  return { generatedRecipes: state.scope === scope ? state.recipes : EMPTY_GENERATED_RECIPES, isLoading: state.scope !== scope || state.loading, refetch: fetchGeneratedRecipes, addGeneratedRecipe };
};
