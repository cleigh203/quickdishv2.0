import { useCallback, useRef, useEffect } from 'react';
import { parseExactQuantity } from '@/utils/recipeHelpers';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';

export interface InstacartItem {
  id: string;
  name: string;
  price: number;
  unit: string;
  store: string;
  image: string;
  inStock: boolean;
  quantity?: number;
}

export interface InstacartSearchResult {
  items: InstacartItem[];
  totalResults: number;
  searchTerm: string;
}

const unitAliases: Record<string, string> = {
  '': 'each', each: 'each', count: 'each', unit: 'each', units: 'each', piece: 'each', pieces: 'each',
  cup: 'cup', cups: 'cup', c: 'cup', tbsp: 'tablespoon', tablespoon: 'tablespoon', tablespoons: 'tablespoon', tbs: 'tablespoon', tb: 'tablespoon',
  tsp: 'teaspoon', teaspoon: 'teaspoon', teaspoons: 'teaspoon', ts: 'teaspoon', tspn: 'teaspoon',
  lb: 'pound', lbs: 'pound', pound: 'pound', pounds: 'pound', oz: 'ounce', ounce: 'ounce', ounces: 'ounce',
  g: 'gram', grams: 'gram', gram: 'gram', kg: 'kilogram', kilograms: 'kilogram', kilogram: 'kilogram',
  'fl oz': 'fl oz ounce', 'fluid ounce': 'fl oz ounce', 'fluid ounces': 'fl oz ounce', 'fl oz ounce': 'fl oz ounce',
  ml: 'milliliter', milliliter: 'milliliter', milliliters: 'milliliter', l: 'liter', liter: 'liter', liters: 'liter',
  gal: 'gallon', gallon: 'gallon', gallons: 'gallon', qt: 'quart', quart: 'quart', quarts: 'quart', pt: 'pint', pint: 'pint', pints: 'pint',
  can: 'can', cans: 'can', bunch: 'bunch', bunches: 'bunch', package: 'package', packages: 'package', packet: 'packet',
  head: 'head', heads: 'head', ears: 'ears', small: 'small', medium: 'medium', large: 'large',
};
const unitKey = (value: string) => value.toLowerCase().trim().replace(/\./g, '').replace(/\s+/g, ' ');
export const formatInstacartIngredient = (row: { item?: unknown; name?: unknown; amount?: unknown; unit?: unknown }) => {
  const name = typeof row?.item === 'string' ? row.item.trim() : typeof row?.name === 'string' ? row.name.trim() : '';
  if (!name || name.length > 200) return null;
  const raw = typeof row.amount === 'string' || typeof row.amount === 'number' ? String(row.amount).trim() : '';
  const suppliedUnit = typeof row.unit === 'string' ? row.unit.trim() : '';
  let quantity = parseExactQuantity(raw);
  let unit = suppliedUnit;
  let displayAmount = [raw, suppliedUnit].filter(Boolean).join(' ');
  if (quantity === null && raw) {
    // Find the longest exact numeric prefix, including mixed and Unicode fractions.
    const spaces = [...raw.matchAll(/\s+/g)].map(match => match.index ?? 0).reverse();
    for (const split of spaces) {
      const prefix = parseExactQuantity(raw.slice(0, split).trim());
      const tail = raw.slice(split).trim();
      if (prefix === null || !tail || !unitAliases[unitKey(tail)]) continue;
      if (suppliedUnit && unitAliases[unitKey(suppliedUnit)] !== unitAliases[unitKey(tail)]) break;
      quantity = prefix; unit = tail; displayAmount = raw; break;
    }
  }
  const normalizedUnit = Object.prototype.hasOwnProperty.call(unitAliases, unitKey(unit)) ? unitAliases[unitKey(unit)] : undefined;
  const known = quantity !== null && Number.isFinite(quantity) && quantity > 0 && quantity <= 100000 && Boolean(normalizedUnit);
  return { item: name, amount: known ? String(quantity) : '', unit: known ? normalizedUnit : '', display_amount: displayAmount, measurement_known: known };
};
export const validInstacartLink = (raw: unknown): raw is string => {
  try {
    if (typeof raw !== 'string') return false;
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && (url.hostname === 'instacart.com' || url.hostname.endsWith('.instacart.com') || url.hostname === 'customers.dev.instacart.tools');
  } catch { return false; }
};

export const useInstacart = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const scopeRef = useRef({ owner: userId, links: new Map<string, { url: string; expires: number }>() });
  if (scopeRef.current.owner !== userId) scopeRef.current = { owner: userId, links: new Map() };
  const scope = scopeRef.current;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; scope.links.clear(); }; }, [scope]);

  const createShoppingListLink = useCallback(async (recipeOrItems: unknown, title?: string) => {
    if (!mounted.current || scopeRef.current !== scope) return null;
    try {
      const recipe = recipeOrItems && typeof recipeOrItems === 'object' && !Array.isArray(recipeOrItems)
        ? recipeOrItems as Record<string, unknown> : null;
      const isRecipe = Boolean(recipe && Array.isArray(recipe.ingredients) && Array.isArray(recipe.instructions));
      const rows: unknown = isRecipe ? recipe?.ingredients : recipeOrItems;
      if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw new Error('Choose between 1 and 200 grocery entries.');
      const validRows = rows.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object' && !Array.isArray(row)));
      if (validRows.length !== rows.length) throw new Error('Check the names of your grocery items first.');
      const ingredients = validRows.filter(row => row.checked !== true).map(formatInstacartIngredient);
      if (!ingredients.length || ingredients.some(row => !row)) throw new Error('Check the names of your grocery items first.');
      const recipePayload = {
        name: isRecipe ? recipe?.name : (title || 'QuickDish Shopping List'),
        image_url: isRecipe ? (recipe?.imageUrl || recipe?.image_url || recipe?.image || '') : '',
        instructions: isRecipe ? recipe?.instructions : [],
        link_type: isRecipe ? 'recipe' : 'shopping_list',
        ingredients,
      };
      const key = JSON.stringify([userId, recipePayload]);
      const cached = scope.links.get(key);
      if (cached && cached.expires > Date.now()) return cached.url;
      const { data, error } = await supabase.functions.invoke('instacart-create-list', { body: { recipe: recipePayload } });
      if (!mounted.current || scopeRef.current !== scope) return null;
      if (error || data?.error || !validInstacartLink(data?.products_link_url)) throw new Error('Unable to create a retailer link. Please try again.');
      if (scope.links.size >= 8) scope.links.clear();
      scope.links.set(key, { url: data.products_link_url, expires: Date.now() + 15 * 60 * 1000 });
      return data.products_link_url;
    } catch (error) {
      if (mounted.current && scopeRef.current === scope) toast({ title: 'Could not open Instacart', description: error instanceof Error ? error.message : 'Try again or use your in-store checklist.', variant: 'destructive' });
      return null;
    }
  }, [toast, userId, scope]);

  return { createShoppingListLink };
};
