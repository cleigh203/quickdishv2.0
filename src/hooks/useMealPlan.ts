import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { toast } from '@/hooks/use-toast';
import { errorDetails } from '@/utils/errorHandling';

export interface MealPlan { id: string; user_id: string; recipe_id: string; scheduled_date: string; meal_type: string; created_at: string }
const FIELDS = 'id, user_id, recipe_id, scheduled_date, meal_type, created_at';
const EMPTY: MealPlan[] = [];
const scopeFor = (owner?: string) => ({ owner, life: null as object | null, rows: [] as MealPlan[], read: null as AbortController | null, write: null as AbortController | null });
type Scope = ReturnType<typeof scopeFor>;
const sorted = (rows: MealPlan[]) => [...rows].sort((a,b) => a.scheduled_date.localeCompare(b.scheduled_date) || a.id.localeCompare(b.id));
const notConfirmed = () => new Error('Meal plan change not confirmed');

export const useMealPlan = () => {
  const { user } = useAuth();
  const owner = user?.id;
  const scopeRef = useRef(scopeFor(owner));
  if (scopeRef.current.owner !== owner) scopeRef.current = scopeFor(owner);
  const scope = scopeRef.current;
  const [state, setState] = useState<{ scope: Scope; rows: MealPlan[]; loading: boolean }>({ scope, rows: EMPTY, loading: Boolean(owner) });
  const current = useCallback((life: object | null) => !!life && scopeRef.current === scope && scope.life === life, [scope]);
  const fetchMealPlans = useCallback(async () => {
    const life = scope.life;
    if (!current(life) || !owner || scope.write) return;
    scope.read?.abort(); const controller = new AbortController(); scope.read = controller;
    const stillCurrent = () => current(life) && scope.read === controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    setState({ scope, rows: scope.rows, loading: true });
    try {
      const rows = new Map<string, MealPlan>();
      const size = 200;
      for (let offset = 0; ; offset += size) {
        const { data, error } = await supabase.from('meal_plans').select(FIELDS).eq('user_id', owner).order('scheduled_date', { ascending: true }).order('id', { ascending: true }).range(offset, offset + size - 1).abortSignal(controller.signal);
        if (!stillCurrent()) return;
        if (error || controller.signal.aborted || !data) throw error || notConfirmed();
        for (const row of data) { if (row.user_id !== owner) throw notConfirmed(); rows.set(row.id, row); }
        if (data.length < size) break;
      }
      if (!stillCurrent()) return;
      scope.rows = sorted([...rows.values()]);
    } catch { if (stillCurrent()) toast({ title: 'Unable to load meal plans', description: 'Your previously confirmed plans are unchanged. Refresh to try again.', variant: 'destructive' }); }
    finally { clearTimeout(timeout); if (stillCurrent()) { scope.read = null; setState({ scope, rows: scope.rows, loading: false }); } }
  }, [scope, owner, current]);
  useEffect(() => {
    const life = {}; scope.life = life; scope.rows = [];
    setState({ scope, rows: EMPTY, loading: Boolean(owner) });
    if (owner) void fetchMealPlans();
    const channel = owner ? supabase.channel('meal-plans-' + owner + '-' + crypto.randomUUID()).on('postgres_changes', { event: '*', schema: 'public', table: 'meal_plans', filter: 'user_id=eq.' + owner }, () => { if (current(life)) void fetchMealPlans(); }).subscribe() : null;
    return () => { scope.life = null; scope.read?.abort(); scope.write?.abort(); scope.read = null; scope.write = null; if (channel) void supabase.removeChannel(channel); };
  }, [scope, owner, current, fetchMealPlans]);
  type Context = { owner: string; signal: AbortSignal; assertCurrent: () => void };
  const mutate = useCallback(async (operation: (ctx: Context) => Promise<(rows: MealPlan[]) => MealPlan[]>, title: string) => {
    const life = scope.life;
    if (!current(life)) return false;
    if (!owner) { toast({ title: 'Sign in required', description: 'Please sign in to use meal planning.', variant: 'destructive' }); return false; }
    if (scope.write) { toast({ title: 'Meal plan is syncing', description: 'Wait for the current change to finish.' }); return false; }
    scope.read?.abort(); scope.read = null;
    const controller = new AbortController(); scope.write = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    const assertCurrent = () => { if (!current(life) || scope.write !== controller || controller.signal.aborted) throw notConfirmed(); };
    try {
      assertCurrent(); const apply = await operation({ owner, signal: controller.signal, assertCurrent }); assertCurrent();
      scope.rows = sorted(apply(scope.rows)); setState({ scope, rows: scope.rows, loading: false });
      toast({ title }); return true;
    } catch (error) {
      if (current(life)) {
        const code = errorDetails(error).code;
        toast({ title: code === '23505' ? 'Already in meal plan' : 'Meal plan change could not be confirmed', description: 'Refresh your plan before trying again.', variant: 'destructive' });
      }
      return false;
    } finally { clearTimeout(timeout); if (current(life) && scope.write === controller) { scope.write = null; void fetchMealPlans(); } }
  }, [scope, owner, current, fetchMealPlans]);
  const addMealPlan = useCallback((recipeId: string, scheduledDate: string, mealType: string) => mutate(async ({ owner, signal, assertCurrent }) => {
    if (!recipeId.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || !mealType.trim()) throw notConfirmed();
    let resolved: string | null = null;
    if (!recipeId.startsWith('ai-')) {
      const regular = await supabase.from('recipes').select('id, recipe_id').eq('recipe_id', recipeId).abortSignal(signal).maybeSingle(); assertCurrent();
      if (regular.error) throw regular.error;
      resolved = regular.data ? regular.data.recipe_id || regular.data.id : null;
      if (!resolved && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(recipeId)) {
        const byId = await supabase.from('recipes').select('id, recipe_id').eq('id', recipeId).abortSignal(signal).maybeSingle(); assertCurrent();
        if (byId.error) throw byId.error;
        resolved = byId.data ? byId.data.recipe_id || byId.data.id : null;
      }
    }
    if (!resolved) {
      const generated = await supabase.from('generated_recipes').select('recipe_id, user_id').eq('recipe_id', recipeId).eq('user_id', owner).abortSignal(signal).maybeSingle(); assertCurrent();
      if (generated.error) throw generated.error;
      if (generated.data?.user_id === owner) resolved = generated.data.recipe_id;
    }
    if (!resolved) throw notConfirmed();
    const { data, error } = await supabase.from('meal_plans').insert({ user_id: owner, recipe_id: resolved, date: scheduledDate, scheduled_date: scheduledDate, meal_type: mealType }).select(FIELDS).abortSignal(signal).single();
    if (error) throw error;
    if (!data || data.user_id !== owner || data.recipe_id !== resolved) throw notConfirmed();
    return rows => [...rows.filter(row => row.id !== data.id), data];
  }, 'Added to meal plan'), [mutate]);
  const deleteMealPlan = useCallback((id: string) => mutate(async ({ owner, signal }) => {
    const { data, error } = await supabase.from('meal_plans').delete().eq('id', id).eq('user_id', owner).select('id').abortSignal(signal).maybeSingle();
    if (error) throw error;
    if (data?.id !== id) throw notConfirmed();
    return rows => rows.filter(row => row.id !== id);
  }, 'Meal removed from plan'), [mutate]);
  const completeMealPlan = useCallback((id: string) => mutate(async ({ signal }) => {
    // The database removes the planned meal and increments its saved cook count
    // in one transaction. A repeated request cannot increment the count twice.
    const { data, error } = await supabase.rpc('complete_planned_meal', { p_meal_plan_id: id }).abortSignal(signal);
    if (error) throw error;
    if (data !== true) throw notConfirmed();
    return rows => rows.filter(row => row.id !== id);
  }, 'Marked as cooked!'), [mutate]);
  const clearAllMealPlans = useCallback((keepPastMeals = false) => mutate(async ({ owner, signal }) => {
    const now = new Date();
    const today = String(now.getFullYear()) + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
    let query = supabase.from('meal_plans').delete().eq('user_id', owner);
    if (keepPastMeals) query = query.gte('scheduled_date', today);
    const { data, error } = await query.select('id').abortSignal(signal);
    if (error || !Array.isArray(data)) throw error || notConfirmed();
    // The returned rows identify what was actually removed. Reconciliation fetches the rest.
    const deleted = new Set(data.map(row => row.id));
    return rows => rows.filter(row => !deleted.has(row.id));
  }, keepPastMeals ? 'Future meals cleared' : 'Meal plan cleared'), [mutate]);
  return { mealPlans: state.scope === scope ? state.rows : EMPTY, loading: state.scope === scope ? state.loading : Boolean(owner), addMealPlan, deleteMealPlan, completeMealPlan, clearAllMealPlans, refreshMealPlans: fetchMealPlans };
};
