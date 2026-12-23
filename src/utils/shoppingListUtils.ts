import { parseExactQuantity, formatScaledQuantity } from "@/utils/recipeHelpers";

interface ShoppingItem {
  id: number;
  item: string;
  amount?: string;
  checked: boolean;
  recipes?: string[];
}

interface Ingredient {
  amount?: string;
  unit?: string;
  item: string;
}

/** Only merge explicit amounts with equivalent units. No implicit unit conversion. */
const unitAliases: Record<string, string> = {
  cup: 'cup', cups: 'cup', tsp: 'tsp', tsps: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp',
  tbsp: 'tbsp', tbsps: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp',
  oz: 'oz', ounce: 'oz', ounces: 'oz', 'fl oz': 'fl oz', 'fluid ounce': 'fl oz', 'fluid ounces': 'fl oz',
  lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb', g: 'g', gram: 'g', grams: 'g', kg: 'kg', kilogram: 'kg', kilograms: 'kg',
  ml: 'ml', milliliter: 'ml', milliliters: 'ml', l: 'l', liter: 'l', liters: 'l',
  clove: 'clove', cloves: 'clove', slice: 'slice', slices: 'slice', can: 'can', cans: 'can',
  package: 'package', packages: 'package', piece: 'piece', pieces: 'piece', bunch: 'bunch', bunches: 'bunch',
  pinch: 'pinch', pinches: 'pinch', head: 'head', heads: 'head', stalk: 'stalk', stalks: 'stalk',
  stick: 'stick', sticks: 'stick', sprig: 'sprig', sprigs: 'sprig', unit: 'unit', units: 'unit',
};

const parseAmount = (amount: string): { value: number; unit: string; unitKey: string } | null => {
  const parts = amount.trim().split(/\s+/);
  for (let end = parts.length; end > 0; end--) {
    const value = parseExactQuantity(parts.slice(0, end).join(' '));
    if (value === null) continue;
    const unit = parts.slice(end).join(' ');
    const normalized = unit.toLowerCase().trim().replace(/\s+/g, ' ');
    // Unitless counts only combine with unitless counts. Unknown/ambiguous descriptions are retained verbatim.
    if (!normalized) return { value, unit, unitKey: '' };
    const aliasKey = normalized.replace(/\./g, '');
    const alias = Object.prototype.hasOwnProperty.call(unitAliases, aliasKey) ? unitAliases[aliasKey] : undefined;
    if (alias) return { value, unit, unitKey: alias };
    // Keep explicit package sizes distinct (e.g. 14-oz cans versus 28-oz cans).
    if (/^\(\d+(?:\.\d+)?\s*(?:oz|g|ml|lb)\)\s*(?:cans?|packages?|bags?|boxes?)$/.test(normalized)) {
      return { value, unit, unitKey: normalized.replace(/\s+/g, ' ') };
    }
    return null;
  }
  return null;
};

export const mergeGroceryAmounts = (a?: string, b?: string): string => {
  if (!a?.trim()) return b?.trim() || '';
  if (!b?.trim()) return a.trim();
  type Part = { text: string; value?: number; unit?: string; unitKey?: string };
  const combined: Part[] = [];
  for (const text of [...a.split(/,\s+/), ...b.split(/,\s+/)].map(part => part.trim()).filter(Boolean)) {
    const parsed = parseAmount(text);
    const previous = parsed && combined.find(part => part.value !== undefined && part.unitKey === parsed.unitKey);
    if (parsed && previous && previous.value !== undefined) {
      const total = previous.value + parsed.value;
      const display = formatScaledQuantity(total);
      if (display) {
        previous.value = total;
        previous.text = display + (previous.unit ? ' ' + previous.unit : '');
        continue;
      }
    }
    combined.push(parsed ? { text, ...parsed } : { text });
  }
  return combined.map(part => part.text).join(', ');
};

/** Merge ingredient names, quantities and recipe associations without reviving completed purchases. */
export const deduplicateShoppingList = (items: ShoppingItem[]): ShoppingItem[] => {
  const itemMap = new Map<string, ShoppingItem>();
  items.forEach(item => {
    const normalizedName = item.item.toLowerCase().trim();
    const existing = itemMap.get(normalizedName);
    if (!existing || (existing.checked && !item.checked)) {
      itemMap.set(normalizedName, item.recipes ? { ...item, recipes: [...item.recipes] } : { ...item });
      return;
    }
    if (!existing.checked && item.checked) return;
    const recipes = [...new Set([...(existing.recipes || []), ...(item.recipes || [])])];
    itemMap.set(normalizedName, { ...existing, recipes, amount: mergeGroceryAmounts(existing.amount, item.amount) });
  });
  return Array.from(itemMap.values());
};

/**
 * Converts recipe ingredients to shopping list items
 */
export const ingredientsToShoppingItems = (
  ingredients: Ingredient[],
  recipeName: string,
  startId: number = Date.now()
): ShoppingItem[] => {
  return ingredients.map((ing, index) => ({
    id: startId + index,
    item: ing.item,
    amount: `${ing.amount || ''} ${ing.unit || ''}`.trim(),
    checked: false,
    recipes: [recipeName]
  }));
};

/**
 * Categorizes shopping items for organized display/printing
 */
export const categorizeItems = (items: ShoppingItem[]) => {
  const categories = {
    produce: [] as ShoppingItem[],
    dairy: [] as ShoppingItem[],
    meat: [] as ShoppingItem[],
    pantry: [] as ShoppingItem[],
    other: [] as ShoppingItem[]
  };

  const produceKeywords = ['tomato', 'lettuce', 'onion', 'garlic', 'pepper', 'carrot', 'potato', 'fruit', 'vegetable', 'herb', 'spinach', 'kale'];
  const dairyKeywords = ['milk', 'cheese', 'butter', 'cream', 'yogurt', 'egg'];
  const meatKeywords = ['chicken', 'beef', 'pork', 'fish', 'turkey', 'lamb', 'meat', 'salmon', 'tuna'];
  const pantryKeywords = ['flour', 'sugar', 'salt', 'pepper', 'oil', 'rice', 'pasta', 'sauce', 'spice', 'seasoning'];

  items.forEach(item => {
    const itemLower = item.item.toLowerCase();
    
    if (produceKeywords.some(kw => itemLower.includes(kw))) {
      categories.produce.push(item);
    } else if (dairyKeywords.some(kw => itemLower.includes(kw))) {
      categories.dairy.push(item);
    } else if (meatKeywords.some(kw => itemLower.includes(kw))) {
      categories.meat.push(item);
    } else if (pantryKeywords.some(kw => itemLower.includes(kw))) {
      categories.pantry.push(item);
    } else {
      categories.other.push(item);
    }
  });

  return categories;
};
