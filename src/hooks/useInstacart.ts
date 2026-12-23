import { useState, useCallback, useRef } from 'react';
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
const validInstacartLink = (raw: unknown): raw is string => {
  try {
    if (typeof raw !== 'string') return false;
    const url = new URL(raw);
    return url.protocol === 'https:' && !url.username && !url.password && (url.hostname === 'instacart.com' || url.hostname.endsWith('.instacart.com') || url.hostname === 'customers.dev.instacart.tools');
  } catch { return false; }
};

export const useInstacart = () => {
  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<InstacartItem[]>([]);
  const { toast } = useToast();
  const { user } = useAuth();
  const linkCache = useRef(new Map<string, { url: string; expires: number }>());

  const searchItems = useCallback(async (searchTerm: string): Promise<InstacartSearchResult | null> => {
    if (!searchTerm.trim()) {
      setSearchResults([]);
      return null;
    }

    setIsSearching(true);

    try {
      const { data, error } = await supabase.functions.invoke('instacart-search', {
        body: { searchTerm }
      });

      if (error) {
        console.error('Instacart search error:', error);
        toast({
          title: "Search failed",
          description: error.message || "Failed to search Instacart",
          variant: "destructive"
        });
        return null;
      }

      if (data?.items) {
        setSearchResults(data.items);
        return data;
      }

      return null;
    } catch (error: any) {
      console.error('Instacart search failed:', error);
      toast({
        title: "Search failed",
        description: "Unable to search Instacart. Please try again.",
        variant: "destructive"
      });
      return null;
    } finally {
      setIsSearching(false);
    }
  }, [toast]);

  const addToCart = useCallback(async (item: InstacartItem, quantity: number = 1) => {
    try {
      const { data, error } = await supabase.functions.invoke('instacart-add-to-cart', {
        body: { itemId: item.id, quantity, userId: user?.id || 'current-user' }
      });

      if (error) {
        console.error('Instacart add to cart error:', error);
        toast({
          title: "Failed to add to cart",
          description: error.message || "Unable to add item to Instacart cart",
          variant: "destructive"
        });
        return;
      }

      if (data?.success) {
        toast({
          title: "Added to Instacart cart",
          description: `${quantity}x ${item.name} added to your cart`,
        });
      }
    } catch (error: any) {
      console.error('Failed to add to cart:', error);
      toast({
        title: "Failed to add to cart",
        description: error.message || "Unable to add item to Instacart cart",
        variant: "destructive"
      });
    }
  }, [toast]);

  const createShoppingListLink = useCallback(async (recipeOrItems: any, title?: string) => {
    try {
      const isRecipe = Boolean(recipeOrItems && !Array.isArray(recipeOrItems) && Array.isArray(recipeOrItems.ingredients) && Array.isArray(recipeOrItems.instructions));
      const rows = isRecipe ? recipeOrItems.ingredients : recipeOrItems;
      if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw new Error('Choose between 1 and 200 grocery entries.');
      const ingredients = rows.filter(row => row?.checked !== true).map(formatInstacartIngredient);
      if (!ingredients.length || ingredients.some(row => !row)) throw new Error('Check the names of your grocery items first.');
      const recipePayload = {
        name: isRecipe ? recipeOrItems.name : (title || 'QuickDish Shopping List'),
        image_url: isRecipe ? (recipeOrItems.imageUrl || recipeOrItems.image_url || recipeOrItems.image || '') : '',
        instructions: isRecipe ? recipeOrItems.instructions : [],
        link_type: isRecipe ? 'recipe' : 'shopping_list',
        ingredients,
      };
      const key = JSON.stringify([user?.id || 'guest', recipePayload]);
      const cached = linkCache.current.get(key);
      if (cached && cached.expires > Date.now()) return cached.url;
      const { data, error } = await supabase.functions.invoke('instacart-create-list', { body: { recipe: recipePayload } });
      if (error || data?.error || !validInstacartLink(data?.products_link_url)) throw new Error('Unable to create a retailer link. Please try again.');
      if (linkCache.current.size >= 8) linkCache.current.clear();
      linkCache.current.set(key, { url: data.products_link_url, expires: Date.now() + 15 * 60 * 1000 });
      return data.products_link_url as string;
    } catch (error: any) {
      toast({ title: 'Could not open Instacart', description: error?.message || 'Try again or use your in-store checklist.', variant: 'destructive' });
      return null;
    }
  }, [toast, user?.id]);

  return {
    searchItems,
    addToCart,
    createShoppingListLink,
    isSearching,
    searchResults
  };
};
