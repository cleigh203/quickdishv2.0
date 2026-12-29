import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { errorDetails, handleSupabaseError } from '@/utils/errorHandling';

type SavedRecipe = Pick<Database['public']['Tables']['saved_recipes']['Row'], 'id' | 'recipe_id' | 'notes' | 'rating' | 'times_cooked' | 'saved_at'>;
type RecipePatch = Pick<Database['public']['Tables']['saved_recipes']['Update'], 'notes' | 'rating'>;
const FIELDS = 'id, recipe_id, notes, rating, times_cooked, saved_at';
const EMPTY: SavedRecipe[] = [];
const createScope = (owner: string | null) => ({
  owner, lifecycle: null as object | null, rows: [] as SavedRecipe[],
  read: null as AbortController | null,
  writes: new Map<string, AbortController>(),
  timer: null as ReturnType<typeof setTimeout> | null,
});
type Scope = ReturnType<typeof createScope>;
type Snapshot = { scope: Scope; recipes: SavedRecipe[]; loading: boolean; error: string | null };
type MutationResult = { success: boolean; message?: string };
type MutationContext = { owner: string; signal: AbortSignal; assertCurrent: () => void };
const accountChanged = (): MutationResult => ({ success: false, message: 'Account changed' });

export const useSavedRecipes = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const userId = user?.id ?? null;
  const displayName = user?.email?.split('@')[0] || null;
  const scopeRef = useRef(createScope(userId));
  if (scopeRef.current.owner !== userId) scopeRef.current = createScope(userId);
  const scope = scopeRef.current;
  const [state, setState] = useState<Snapshot>({ scope, recipes: EMPTY, loading: Boolean(userId), error: null });
  const current = useCallback((lifecycle: object | null) => Boolean(lifecycle && scope.lifecycle === lifecycle && scopeRef.current === scope), [scope]);

  const fetchSavedRecipes = useCallback(async () => {
    const lifecycle = scope.lifecycle;
    if (!scope.owner || !current(lifecycle) || scope.writes.size) return;
    scope.read?.abort();
    const controller = new AbortController();
    scope.read = controller;
    const stillCurrent = () => current(lifecycle) && scope.read === controller;
    const timer = setTimeout(() => controller.abort(), 10000);
    setState(prev => ({ scope, recipes: scope.rows, loading: prev.scope !== scope || prev.loading, error: null }));
    try {
      const rows = new Map<string, SavedRecipe>();
      const pageSize = 200;
      for (let offset = 0; ; offset += pageSize) {
        const result = await supabase.from('saved_recipes').select(FIELDS)
          .eq('user_id', scope.owner).order('saved_at', { ascending: false }).order('id', { ascending: true })
          .range(offset, offset + pageSize - 1).abortSignal(controller.signal);
        if (!stillCurrent()) return;
        if (controller.signal.aborted) throw new Error('Request timed out');
        if (result.error) throw result.error;
        if (!Array.isArray(result.data)) throw new Error('Saved recipes could not be read');
        const page = result.data;
        for (const row of page) rows.set(row.recipe_id, row);
        if (page.length < pageSize) break;
      }
      if (!stillCurrent()) return;
      scope.rows = [...rows.values()];
      setState({ scope, recipes: scope.rows, loading: false, error: null });
    } catch (error) {
      if (!stillCurrent()) return;
      setState({ scope, recipes: scope.rows, loading: false, error: controller.signal.aborted ? 'Saved recipes could not load. Please refresh to try again.' : handleSupabaseError(error).description });
    } finally {
      clearTimeout(timer);
      if (scope.read === controller) scope.read = null;
    }
  }, [scope, current]);

  useEffect(() => {
    const lifecycle = {};
    scope.lifecycle = lifecycle;
    scope.rows = [];
    setState({ scope, recipes: EMPTY, loading: Boolean(scope.owner), error: null });
    let channel: ReturnType<typeof supabase.channel> | undefined;
    if (scope.owner) {
      void fetchSavedRecipes();
      channel = supabase.channel('saved-recipes-' + scope.owner + '-' + crypto.randomUUID())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'saved_recipes', filter: 'user_id=eq.' + scope.owner }, () => {
          if (!current(lifecycle)) return;
          if (scope.timer) clearTimeout(scope.timer);
          scope.timer = setTimeout(() => { if (current(lifecycle)) void fetchSavedRecipes(); }, 300);
        }).subscribe();
    }
    return () => {
      scope.lifecycle = null;
      scope.read?.abort(); scope.read = null;
      for (const controller of scope.writes.values()) controller.abort();
      scope.writes.clear();
      if (scope.timer) clearTimeout(scope.timer);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [scope, current, fetchSavedRecipes]);

  // Invalidate reads before writes and reconcile from the server after all writes settle.
  const mutate = useCallback(async (recipeId: string, operation: (ctx: MutationContext) => Promise<SavedRecipe | null>, successTitle?: string): Promise<MutationResult> => {
    const lifecycle = scope.lifecycle;
    if (!scope.owner) return { success: false, message: 'Authentication required' };
    if (!current(lifecycle)) return accountChanged();
    if (typeof recipeId !== 'string' || !recipeId.trim()) return { success: false, message: 'Invalid recipe' };
    if (scope.writes.has(recipeId)) return { success: false, message: 'Operation in progress' };
    const owner = scope.owner;
    const controller = new AbortController();
    scope.writes.set(recipeId, controller);
    scope.read?.abort(); scope.read = null;
    const timer = setTimeout(() => controller.abort(), 10000);
    const assertCurrent = () => {
      if (!current(lifecycle) || scope.writes.get(recipeId) !== controller || controller.signal.aborted) throw new Error('Operation no longer current');
    };
    try {
      assertCurrent();
      const row = await operation({ owner, signal: controller.signal, assertCurrent });
      assertCurrent();
      scope.rows = row
        ? [row, ...scope.rows.filter(r => r.recipe_id !== recipeId)].sort((a, b) => b.saved_at.localeCompare(a.saved_at) || a.id.localeCompare(b.id))
        : scope.rows.filter(r => r.recipe_id !== recipeId);
      setState({ scope, recipes: scope.rows, loading: false, error: null });
      if (successTitle) toast({ title: successTitle });
      return { success: true };
    } catch (error) {
      if (!current(lifecycle)) return accountChanged();
      const details = errorDetails(error);
      const message = controller.signal.aborted || details.code === 'PGRST116' || details.message === 'Mutation not confirmed'
        ? 'Change could not be confirmed. Refresh favorites and try again.'
        : details.code === '23505' ? 'This recipe is already in your favorites.' : handleSupabaseError(error).description;
      toast({ title: 'Could not confirm change', description: message, variant: 'destructive' });
      return { success: false, message };
    } finally {
      clearTimeout(timer);
      if (current(lifecycle) && scope.writes.get(recipeId) === controller) {
        scope.writes.delete(recipeId);
        if (!scope.writes.size) void fetchSavedRecipes();
      }
    }
  }, [scope, current, fetchSavedRecipes, toast]);

  const saveRecipe = useCallback(async (recipeId: string) => {
    if (!scope.owner && current(scope.lifecycle)) toast({ title: 'Sign in required', description: 'Please sign in to save recipes.', variant: 'destructive' });
    return mutate(recipeId, async ({ owner, signal, assertCurrent }) => {
      const insert = () => supabase.from('saved_recipes').insert({ user_id: owner, recipe_id: recipeId }).select(FIELDS).abortSignal(signal).single();
      let result = await insert();
      assertCurrent();
      // Repair only a confirmed missing profile, never retry an ambiguous write.
      if (result.error?.code === '23503') {
        const profile = await supabase.from('profiles').select('id').eq('id', owner).abortSignal(signal).maybeSingle();
        assertCurrent();
        if (profile.error) throw profile.error;
        if (profile.data) throw result.error;
        const created = await supabase.from('profiles').insert({ id: owner, display_name: displayName, pantry_items: [], has_completed_onboarding: false }).abortSignal(signal);
        assertCurrent();
        if (created.error && created.error.code !== '23505') throw created.error;
        result = await insert();
      }
      if (result.error) throw result.error;
      if (!result.data || result.data.recipe_id !== recipeId) throw new Error('Mutation not confirmed');
      return result.data;
    }, 'Recipe saved to favorites');
  }, [scope, current, displayName, mutate, toast]);

  const unsaveRecipe = useCallback((recipeId: string) => mutate(recipeId, async ({ owner, signal }) => {
    const { data, error } = await supabase.from('saved_recipes').delete().eq('user_id', owner).eq('recipe_id', recipeId).select('id').abortSignal(signal).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Mutation not confirmed');
    return null;
  }, 'Recipe removed from favorites'), [mutate]);

  const update = useCallback((recipeId: string, patch: RecipePatch) => mutate(recipeId, async ({ owner, signal }) => {
    const { data, error } = await supabase.from('saved_recipes').update(patch).eq('user_id', owner).eq('recipe_id', recipeId).select(FIELDS).abortSignal(signal).maybeSingle();
    if (error) throw error;
    if (!data || data.recipe_id !== recipeId) throw new Error('Mutation not confirmed');
    return data;
  }), [mutate]);
  const updateRecipeNotes = useCallback((recipeId: string, notes: string) => update(recipeId, { notes }), [update]);
  const updateRecipeRating = useCallback((recipeId: string, rating: number) => {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return Promise.resolve({ success: false, message: 'Choose a rating from 1 to 5.' });
    return update(recipeId, { rating });
  }, [update]);

  // Compare-and-swap prevents lost counts from concurrent devices. Retry only a confirmed
  // zero-row conflict, never an ambiguous network/write failure.
  const incrementTimesCooked = useCallback((recipeId: string) => mutate(recipeId, async ({ owner, signal, assertCurrent }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      assertCurrent();
      const read = await supabase.from('saved_recipes').select(FIELDS).eq('user_id', owner).eq('recipe_id', recipeId).abortSignal(signal).maybeSingle();
      assertCurrent();
      if (read.error) throw read.error;
      if (!read.data || !Number.isSafeInteger(read.data.times_cooked) || read.data.times_cooked < 0) throw new Error('Mutation not confirmed');
      const previous = read.data.times_cooked;
      const write = await supabase.from('saved_recipes').update({ times_cooked: previous + 1 })
        .eq('user_id', owner).eq('recipe_id', recipeId).eq('times_cooked', previous).select(FIELDS).abortSignal(signal).maybeSingle();
      if (write.error) throw write.error;
      if (write.data?.recipe_id === recipeId) return write.data;
      if (write.data) throw new Error('Mutation not confirmed');
    }
    throw new Error('Mutation not confirmed');
  }), [mutate]);

  const savedRecipes = state.scope === scope ? state.recipes : EMPTY;
  return {
    savedRecipes, loading: state.scope === scope ? state.loading : Boolean(userId), error: state.scope === scope ? state.error : null,
    saveRecipe, unsaveRecipe, isSaved: (recipeId: string) => savedRecipes.some(r => r.recipe_id === recipeId),
    updateRecipeNotes, updateRecipeRating, incrementTimesCooked, refetch: fetchSavedRecipes,
  };
};
