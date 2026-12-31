import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Recipe } from '@/types/recipe';
import { decodeGeneratedRecipe } from '@/lib/generatedRecipeSchema';
import { retryOperation } from '@/utils/errorHandling';

const PAGE_SIZE = 500;
const EMPTY: Recipe[] = [];
export function decodeCatalogRecipe(input: unknown): Recipe | null {
  if (!input || typeof input !== 'object') return null;
  const row = input as Record<string, unknown>;
  if (row.verified !== true) return null;
  const recipe = decodeGeneratedRecipe(row);
  if (!recipe) return null;
  return { ...recipe, isVerified: true, isAiGenerated: false, category: typeof row.category === 'string' ? row.category : 'Other' };
}
export async function fetchVerifiedCatalog(signal: AbortSignal): Promise<Recipe[]> {
  const catalog = new Map<string, Recipe>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await retryOperation(async () => {
      signal.throwIfAborted();
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(cancel, 10000);
      try {
        const { data, error } = await supabase.from('recipes')
          .select('recipe_id, name, description, cook_time, prep_time, difficulty, servings, ingredients, instructions, cuisine, image_url, tags, category, nutrition, verified')
          .eq('verified', true).order('name', { ascending: true }).order('recipe_id', { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1).abortSignal(controller.signal);
        signal.throwIfAborted();
        if (error) throw error;
        return data ?? [];
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }, 2, 1000);
    for (const row of page) {
      const decoded = decodeCatalogRecipe(row);
      if (decoded) catalog.set(decoded.id, decoded);
    }
    if (page.length < PAGE_SIZE) break;
  }
  return [...catalog.values()];
}
export const useAllRecipes = (enabled = true) => {
  // Only verified, decoded catalog rows may be shared in memory. Never hydrate the legacy unvalidated localStorage cache.
  const query = useQuery({ queryKey: ['verified-catalog'], queryFn: ({ signal }) => fetchVerifiedCatalog(signal), enabled,
    staleTime: 60_000, retry: false });
  return { allRecipes: enabled ? query.data ?? EMPTY : EMPTY, isLoading: enabled && query.isLoading,
    error: enabled && query.isError, refetch: async (_options?: { force?: boolean }) => { if (enabled) await query.refetch(); } };
};
