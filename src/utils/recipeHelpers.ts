/**
 * Parse a fractional amount string to a decimal number
 * Handles: "1/4" -> 0.25, "1 1/2" -> 1.5, "2" -> 2
 */
export const parseFraction = (amount: string | number | undefined): number => {
  if (!amount) return 0;
  
  const str = amount.toString().trim();
  
  // If it's already a number, return it
  if (!isNaN(Number(str)) && !str.includes('/')) {
    return Number(str);
  }
  
  // Handle mixed numbers like "1 1/2"
  const mixedMatch = str.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixedMatch) {
    const whole = parseInt(mixedMatch[1]);
    const num = parseInt(mixedMatch[2]);
    const den = parseInt(mixedMatch[3]);
    return whole + (num / den);
  }
  
  // Handle simple fractions like "1/4"
  const fractionMatch = str.match(/^(\d+)\/(\d+)$/);
  if (fractionMatch) {
    const num = parseInt(fractionMatch[1]);
    const den = parseInt(fractionMatch[2]);
    return num / den;
  }
  
  // Fallback to parseFloat (will handle decimals)
  return parseFloat(str) || 0;
};

/**
 * Format a decimal number back to a fraction if it's a common fraction
 */
export const formatFraction = (num: number): string => {
  // Common fractions
  const commonFractions: Record<number, string> = {
    0.125: '1/8',
    0.25: '1/4',
    0.333: '1/3',
    0.375: '3/8',
    0.5: '1/2',
    0.625: '5/8',
    0.667: '2/3',
    0.75: '3/4',
    0.875: '7/8',
  };
  
  // Check if it's a common fraction (with small tolerance)
  for (const [decimal, fraction] of Object.entries(commonFractions)) {
    if (Math.abs(num - parseFloat(decimal)) < 0.01) {
      return fraction;
    }
  }
  
  // Check for whole numbers
  if (Math.abs(num - Math.round(num)) < 0.01) {
    return Math.round(num).toString();
  }
  
  // Return decimal with max 2 decimal places
  return num.toFixed(2).replace(/\.?0+$/, '');
};

export const formatIngredient = (ingredient: {
  amount?: string | number;
  unit?: string;
  item?: string;
}): string => {
  const amount = ingredient.amount?.toString().trim() || '';
  const unit = ingredient.unit?.toString().trim() || '';
  const item = ingredient.item?.toString().trim() || '';
  
  // Filter out empty strings and join with spaces
  return [amount, unit, item].filter(Boolean).join(' ');
};



/** Parse a complete culinary quantity only; never guess at package sizes or descriptions. */
export const parseExactQuantity = (amount: string | number | undefined): number | null => {
  const fractions: Record<string, string> = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅐': '1/7', '⅑': '1/9', '⅒': '1/10', '⅓': '1/3', '⅔': '2/3', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
  const normalized = String(amount ?? '').replace(/[¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/g, glyph => ' ' + fractions[glyph]).replace(/⁄/g, '/').trim();
  const fraction = normalized.match(/^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/);
  if (fraction) {
    const denominator = Number(fraction[3]);
    const value = Number(fraction[1] || 0) + Number(fraction[2]) / denominator;
    return denominator > 0 && Number.isFinite(value) ? value : null;
  }
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
};

/** Preserve readable mixed fractions where exact; otherwise use a precise decimal. */
export const formatScaledQuantity = (value: number): string => {
  if (!Number.isFinite(value) || value < 0) return '';
  if (Math.abs(value - Math.round(value)) < 1e-9) return String(Math.round(value));
  const whole = Math.floor(value);
  const remainder = value - whole;
  for (const denominator of [2, 3, 4, 5, 6, 8, 10, 12, 16]) {
    const numerator = Math.round(remainder * denominator);
    if (numerator > 0 && numerator < denominator && Math.abs(remainder - numerator / denominator) < 1e-6) {
      return (whole ? whole + ' ' : '') + numerator + '/' + denominator;
    }
  }
  const rounded = Number(value.toFixed(4));
  return String(rounded || value);
};

export const scaleIngredientAmount = (amount: string | number | undefined, multiplier: number): string => {
  const original = String(amount ?? '');
  if (!Number.isFinite(multiplier) || multiplier <= 0 || multiplier === 1) return original;
  const simple = parseExactQuantity(original);
  if (simple !== null) return formatScaledQuantity(simple * multiplier) || original;
  const range = original.trim().split(/\s*(?:[-–—]|\bto\b)\s*/i);
  if (range.length === 2) {
    const low = parseExactQuantity(range[0]);
    const high = parseExactQuantity(range[1]);
    if (low !== null && high !== null && high >= low) {
      const start = formatScaledQuantity(low * multiplier);
      const end = formatScaledQuantity(high * multiplier);
      if (start && end) return start + '–' + end;
    }
  }
  return original; // e.g. 'to taste', 'as needed', '2 (14 oz)' — require human review.
};

export const getBaseServings = (servings: unknown): number | null => {
  if (typeof servings !== 'number' && (typeof servings !== 'string' || !servings.trim())) return null;
  const count = Number(servings);
  return Number.isSafeInteger(count) && count >= 1 ? count : null;
};

export const scaleRecipeServings = <T extends { servings: number; ingredients: { amount: string; unit: string; item: string }[] }>(recipe: T, target: number): T => {
  const base = getBaseServings(recipe.servings);
  if (!base || !getBaseServings(target) || target === base || !Array.isArray(recipe.ingredients)) return recipe;
  return { ...recipe, servings: target, ingredients: recipe.ingredients.map(ingredient => ({ ...ingredient, amount: scaleIngredientAmount(ingredient.amount, target / base) })) };
};
