import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';

/**
 * Default pantry items to populate when a user first logs in
 * These are common pantry staples that most people have
 */
export const DEFAULT_PANTRY_ITEMS = [
  'Salt',
  'Black Pepper',
  'Olive Oil',
  'Vegetable Oil',
  'Butter',
  'Garlic',
  'Onion',
  'Flour',
  'Sugar',
  'Baking Soda',
  'Baking Powder',
  'Vanilla Extract',
  'Eggs',
  'Milk',
  'Chicken Broth',
  'Rice',
  'Pasta',
  'Tomato Sauce',
  'Canned Tomatoes',
  'Canned Beans',
];

/** Seed only a legacy uninitialized (NULL) pantry. An explicit empty list or
 * detailed inventory is intentional and must never be overwritten on login. */
export async function initializeDefaultPantryItems(userId: string, supabase: SupabaseClient<Database>): Promise<boolean> {
  try {
    const { data, error } = await supabase.from('profiles').update({ pantry_items: DEFAULT_PANTRY_ITEMS })
      .eq('id', userId).is('pantry_items', null).is('pantry_details', null).select('id').maybeSingle();
    return !error && data?.id === userId;
  } catch { return false; }
}
