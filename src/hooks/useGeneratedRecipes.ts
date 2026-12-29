import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Recipe } from '@/types/recipe';
import { useAuth } from '@/contexts/AuthContext';

export const useGeneratedRecipes = () => {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const owner = useRef(userId);
  owner.current = userId;
  const [state, setState] = useState<{ owner: string | null; recipes: Recipe[] }>({ owner: null, recipes: [] });
  const [isLoading, setIsLoading] = useState(true);
  const sequence = useRef(0);
  const addGeneratedRecipe = (recipe: Recipe) => {
    if (!userId || owner.current !== userId) return;
    setState(prev => ({ owner: userId, recipes: [recipe, ...(prev.owner === userId ? prev.recipes.filter(r => r.id !== recipe.id) : [])] }));
  };
  const fetchGeneratedRecipes = async () => {
    const request = ++sequence.current;
    if (!userId) { setState({ owner: null, recipes: [] }); setIsLoading(false); return; }
    setIsLoading(true);
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      let result;
      try {
        result = await supabase.from('generated_recipes').select('*').eq('user_id', userId).order('created_at', { ascending: false }).abortSignal(controller.signal);
      } finally { clearTimeout(timeoutId); }
      if (owner.current !== userId || sequence.current !== request) return;
      const { data, error } = result;
      if (error) throw error;
      // Transform database records to Recipe type
      const recipes: Recipe[] = (data || []).map((record: any) => {
        const isCustomRecipe = record.recipe_id?.startsWith('custom-');
        return {
          id: record.recipe_id,
          name: record.name,
          description: record.description || '',
          cookTime: record.cook_time || '',
          prepTime: record.prep_time || '',
          difficulty: record.difficulty || 'Medium',
          servings: record.servings || 4,
          ingredients: record.ingredients as any[],
          instructions: record.instructions as string[],
          cuisine: record.cuisine || '',
          imageUrl: record.image_url || '',
          image: record.image_url || '',
          nutrition: record.nutrition as any,
          tags: record.tags || [],
          isAiGenerated: !isCustomRecipe, // Custom recipes are NOT AI-generated
          generatedAt: record.created_at
        };
      });

      if (owner.current === userId && sequence.current === request) setState({ owner: userId, recipes });
    } catch {
      if (owner.current === userId && sequence.current === request) setState({ owner: userId, recipes: [] });
    } finally {
      if (owner.current === userId && sequence.current === request) setIsLoading(false);
    }
  };
  useEffect(() => {
    setState({ owner: userId, recipes: [] });
    fetchGeneratedRecipes();
    return () => { sequence.current++; };
  }, [userId]);
  return { generatedRecipes: state.owner === userId ? state.recipes : [], isLoading: isLoading || state.owner !== userId, refetch: fetchGeneratedRecipes, addGeneratedRecipe };
};
