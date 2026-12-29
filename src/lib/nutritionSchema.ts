import { z } from 'zod';

export const nutritionSchema = z.object({
  calories: z.number().finite().nonnegative(),
  protein: z.number().finite().nonnegative(),
  carbs: z.number().finite().nonnegative(),
  fat: z.number().finite().nonnegative(),
  fiber: z.number().finite().nonnegative(),
  sugar: z.number().finite().nonnegative(),
  servingSize: z.string().min(1),
});
