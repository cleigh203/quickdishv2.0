import { z } from 'zod';
import { nutritionSchema } from './nutritionSchema';
import type { Recipe } from '@/types/recipe';

const ingredient = z.object({
  item: z.string().trim().min(1),
  amount: z.union([z.string(), z.number().finite()]).transform(String),
  unit: z.string().nullish().transform(value => value ?? ''),
});
const recordSchema = z.object({
  recipe_id: z.string().min(1), name: z.string().trim().min(1),
  description: z.string().nullish(), cook_time: z.string().nullish(), prep_time: z.string().nullish(),
  difficulty: z.string().nullish(), servings: z.number().int().positive(),
  ingredients: z.array(ingredient).min(1), instructions: z.array(z.string().trim().min(1)).min(1),
  cuisine: z.string().nullish(), image_url: z.string().nullish(), tags: z.array(z.string()).nullish(),
  nutrition: z.unknown(), created_at: z.string().nullish(),
});

// Never pass malformed database JSON into recipe cards, scaling or cooking mode.
// Missing nutrition is not replaced with invented numbers.
export function decodeGeneratedRecipe(input: unknown): Recipe | null {
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) return null;
  const r = parsed.data;
  const nutrition = nutritionSchema.safeParse(r.nutrition);
  return {
    id: r.recipe_id, name: r.name, description: r.description ?? '',
    cookTime: r.cook_time ?? '', prepTime: r.prep_time ?? '', difficulty: r.difficulty ?? 'Medium',
    servings: r.servings, ingredients: r.ingredients.map(i => ({ item: i.item, amount: i.amount, unit: i.unit })), instructions: r.instructions,
    cuisine: r.cuisine ?? '', imageUrl: r.image_url ?? '', image: r.image_url ?? '',
    nutrition: nutrition.success ? nutrition.data : undefined, tags: r.tags ?? [],
    isAiGenerated: !r.recipe_id.startsWith('custom-'), generatedAt: r.created_at ?? undefined,
  };
}
