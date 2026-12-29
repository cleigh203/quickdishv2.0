import { useState, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Recipe } from '@/types/recipe';
import { useAuth } from '@/contexts/AuthContext';
import { useGeneratedRecipes } from '@/hooks/useGeneratedRecipes';
import { useQueryClient } from '@tanstack/react-query';
import { getAiGenerationLimit } from '@/constants/limits';
import { getVerifiedSubscription } from '@/utils/stripe';

export const useAiRecipeGeneration = () => {
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationsRemaining, setGenerationsRemaining] = useState<number | null>(null);
  const { toast } = useToast();
  const { user } = useAuth();
  const { addGeneratedRecipe } = useGeneratedRecipes();
  const queryClient = useQueryClient();
  const owner = useRef(user?.id);
  owner.current = user?.id;
  const inFlight = useRef(false);

  const checkRateLimit = async (): Promise<{ allowed: boolean; remaining: number }> => {
    if (!user) return { allowed: false, remaining: 0 };
    try {
      const [subscription, result] = await Promise.all([
        getVerifiedSubscription(user.id),
        supabase.from('profiles').select('ai_generations_used_today, ai_generations_reset_date').eq('id', user.id).single(),
      ]);
      if (result.error || !result.data || owner.current !== user.id) return { allowed: false, remaining: 0 };
      const count = result.data.ai_generations_reset_date === new Date().toISOString().slice(0, 10) ? (result.data.ai_generations_used_today ?? 0) : 0;
      const remaining = Math.max(0, getAiGenerationLimit(subscription.isPremium) - count);
      setGenerationsRemaining(remaining);
      return { allowed: remaining > 0, remaining };
    } catch { return { allowed: false, remaining: 0 }; }
  };

  const generateRecipe = async (searchTerm: string): Promise<Recipe | null> => {
    if (!user) {
      toast({ title: 'Sign in required', description: 'Please sign in to generate recipes with AI', variant: 'destructive' });
      return null;
    }
    if (inFlight.current) return null;
    inFlight.current = true;
    const userId = user.id;
    setIsGenerating(true);
    const loadingToast = toast({ title: 'Creating your custom recipe...', duration: Infinity });
    try {
      const { data, error } = await supabase.functions.invoke('generate-recipe-ai', { body: { searchTerm } });
      if (owner.current !== userId) return null;
      if (error || !data?.recipe?.id) {
        const status = (error as any)?.context?.status;
        toast({ title: status === 429 ? 'Daily limit reached' : 'Generation unavailable', description: status === 429 ? 'Please try again later.' : 'Please try again in a moment.', variant: 'destructive' });
        return null;
      }
      setGenerationsRemaining(data.generationsRemaining);
      const recipe: Recipe = { ...data.recipe, isAiGenerated: true, image: data.recipe.image_url ?? '', imageUrl: data.recipe.image_url ?? '' };
      // The authenticated Edge Function already stores this exact recipe ID.
      const { error: saveError } = await supabase.from('saved_recipes').insert({ user_id: userId, recipe_id: recipe.id });
      if (owner.current !== userId) return null;
      addGeneratedRecipe(recipe);
      queryClient.invalidateQueries({ queryKey: ['generated-recipes'] });
      queryClient.invalidateQueries({ queryKey: ['saved-recipes'] });
      toast({ title: saveError && saveError.code !== '23505' ? 'Recipe created' : 'Recipe created and saved', description: 'Find it in My Kitchen.' });
      return recipe;
    } catch {
      if (owner.current === userId) toast({ title: 'Generation failed', description: 'Please try again.', variant: 'destructive' });
      return null;
    } finally {
      loadingToast.dismiss();
      inFlight.current = false;
      setIsGenerating(false);
      queryClient.invalidateQueries({ queryKey: ['ai-usage', 'recipe_generation'] });
    }
  };
  return { generateRecipe, isGenerating, generationsRemaining, checkRateLimit };
};
