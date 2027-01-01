import { useState, useRef, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import type { Recipe } from '@/types/recipe';
import { useAuth } from '@/contexts/AuthContext';
import { useGeneratedRecipes } from '@/hooks/useGeneratedRecipes';
import { useQueryClient } from '@tanstack/react-query';
import { AI_GENERATION_LIMITS, getAiGenerationLimit } from '@/constants/limits';
import { getVerifiedSubscription } from '@/utils/stripe';
import { decodeGeneratedRecipe } from '@/lib/generatedRecipeSchema';

export function decodeAiResponse(input: unknown): { recipe: Recipe; remaining: number | null } | null {
  if (!input || typeof input !== 'object') return null;
  const body = input as Record<string, unknown>;
  if (!body.recipe || typeof body.recipe !== 'object') return null;
  const row = body.recipe as Record<string, unknown>;
  const recipe = decodeGeneratedRecipe({ recipe_id: row.id, name: row.name, description: row.description, cook_time: row.cookTime,
    prep_time: row.prepTime, difficulty: row.difficulty, servings: row.servings, ingredients: row.ingredients,
    instructions: row.instructions, cuisine: row.cuisine, image_url: row.image_url, tags: row.tags, nutrition: row.nutrition });
  if (!recipe || recipe.id.startsWith('custom-')) return null;
  const remaining = typeof body.generationsRemaining === 'number' && Number.isInteger(body.generationsRemaining) && body.generationsRemaining >= 0 && body.generationsRemaining <= AI_GENERATION_LIMITS.PREMIUM ? body.generationsRemaining : null;
  return { recipe: { ...recipe, isAiGenerated: true }, remaining };
}
const newScope = (owner: string | null) => ({ owner, active: false, busy: false, quotaVersion: 0, dismiss: null as (() => void) | null });
export const useAiRecipeGeneration = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const { addGeneratedRecipe } = useGeneratedRecipes();
  const queryClient = useQueryClient();
  const userId = user?.id ?? null;
  const scopeRef = useRef(newScope(userId));
  if (scopeRef.current.owner !== userId) scopeRef.current = newScope(userId);
  const scope = scopeRef.current;
  const current = () => scope.active && scopeRef.current === scope;
  const [state, setState] = useState<{ scope: typeof scope; generating: boolean; remaining: number | null }>({ scope, generating: false, remaining: null });
  useEffect(() => {
    scope.active = true;
    return () => { scope.active = false; scope.quotaVersion++; scope.dismiss?.(); scope.dismiss = null; };
  }, [scope]);

  const checkRateLimit = async (): Promise<{ allowed: boolean; remaining: number }> => {
    if (!userId || !current() || scope.busy) return { allowed: false, remaining: 0 };
    const request = ++scope.quotaVersion;
    try {
      const [subscription, result] = await Promise.all([
        getVerifiedSubscription(userId),
        supabase.from('profiles').select('ai_generations_used_today, ai_generations_reset_date').eq('id', userId).single(),
      ]);
      if (result.error || !result.data || !current() || scope.quotaVersion !== request) return { allowed: false, remaining: 0 };
      const count = result.data.ai_generations_reset_date === new Date().toISOString().slice(0, 10) ? (result.data.ai_generations_used_today ?? 0) : 0;
      const remaining = Math.max(0, getAiGenerationLimit(subscription.isPremium) - Math.max(0, count));
      setState({ scope, generating: false, remaining });
      return { allowed: remaining > 0, remaining };
    } catch { return { allowed: false, remaining: 0 }; }
  };

  const generateRecipe = async (searchTerm: string): Promise<Recipe | null> => {
    if (!current()) return null;
    if (!userId) {
      toast({ title: 'Sign in required', description: 'Please sign in to generate recipes with AI', variant: 'destructive' });
      return null;
    }
    if (scope.busy || !searchTerm.trim()) return null;
    scope.busy = true;
    scope.quotaVersion++;
    setState(prev => ({ scope, generating: true, remaining: prev.scope === scope ? prev.remaining : null }));
    const loadingToast = toast({ title: 'Creating your custom recipe...', duration: Infinity });
    scope.dismiss = loadingToast.dismiss;
    try {
      const { data, error } = await supabase.functions.invoke('generate-recipe-ai', { body: { searchTerm: searchTerm.trim() } });
      if (!current()) return null;
      const decoded = decodeAiResponse(data);
      if (error || !decoded) {
        const status = error?.context instanceof Response ? error.context.status : undefined;
        toast({ title: status === 429 ? 'Daily limit reached' : 'Generation unavailable', description: status === 429 ? 'Please try again later.' : 'Please check My Kitchen before retrying.', variant: 'destructive' });
        return null;
      }
      const { recipe, remaining } = decoded;
      setState({ scope, generating: true, remaining });
      // The Edge Function already stores the exact recipe ID; confirm the separate favorite insert.
      let saved = false;
      try {
        const result = await supabase.from('saved_recipes').insert({ user_id: userId, recipe_id: recipe.id }).select('id').maybeSingle();
        saved = !result.error && Boolean(result.data?.id);
      } catch { /* The recipe itself is already stored; do not encourage a second paid generation. */ }
      if (!current()) return null;
      addGeneratedRecipe(recipe);
      void queryClient.invalidateQueries({ queryKey: ['generated-recipes'] });
      void queryClient.invalidateQueries({ queryKey: ['saved-recipes'] });
      toast({ title: saved ? 'Recipe created and saved' : 'Recipe created', description: saved ? 'Find it in My Kitchen.' : 'Your recipe is in generation history; saving to favorites was not confirmed.' });
      return recipe;
    } catch {
      if (current()) toast({ title: 'Generation could not be confirmed', description: 'Check My Kitchen before retrying.', variant: 'destructive' });
      return null;
    } finally {
      scope.dismiss?.(); scope.dismiss = null;
      scope.busy = false;
      if (current()) {
        setState(prev => prev.scope === scope ? { ...prev, generating: false } : { scope, generating: false, remaining: null });
        void queryClient.invalidateQueries({ queryKey: ['ai-usage', 'recipe_generation', userId] });
      }
    }
  };
  return { generateRecipe, isGenerating: state.scope === scope && state.generating, generationsRemaining: state.scope === scope ? state.remaining : null, checkRateLimit };
};
