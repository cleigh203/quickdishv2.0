// Validate untrusted model output before catalog writes. Do not fabricate nutrition.
const aliases: Record<string, string> = {
  'Halloween': 'Seasonal Favorites', 'Fall Favorites': 'Seasonal Favorites',
  'Healthy Bowls': 'Clean Eats', 'One Pot Wonders': 'One Pot Meals',
  'Leftover Magic': 'Quick and Easy', 'Family Favorites': 'Family Approved',
  'Lunch Ideas': 'Family Approved', 'Dinner': 'Family Approved',
};
export function catalogCategory(category: string): string {
  return Object.hasOwn(aliases, category) ? aliases[category] : category;
}
const object = (input: unknown): input is Record<string, unknown> => typeof input === 'object' && input !== null && !Array.isArray(input);
const text = (input: unknown, max: number): input is string => typeof input === 'string' && input.trim().length > 0 && input.length <= max;
const integer = (input: unknown, min: number, max: number): input is number => typeof input === 'number' && Number.isInteger(input) && input >= min && input <= max;
const number = (input: unknown): input is number => typeof input === 'number' && Number.isFinite(input) && input >= 0;
export function validateRecipe(input: unknown, category: string) {
  const invalid = (message: string) => ({valid: false as const, errors: [message]});
  if (!object(input)) return invalid('Expected a recipe object');
  const {name, description, prepTime, cookTime, servings, cuisine, difficulty, instructions, tags, nutritionalInfo} = input;
  if (!text(name, 200) || !text(description, 2000)) return invalid('Name and description are required');
  if (!integer(prepTime, 0, 1440) || !integer(cookTime, 0, 1440) || prepTime + cookTime === 0) return invalid('Invalid preparation or cooking time');
  if (!integer(servings, 1, 100)) return invalid('Invalid serving count');
  if (!Array.isArray(input.ingredients) || input.ingredients.length === 0 || input.ingredients.length > 30) return invalid('Invalid ingredient list');
  const ingredients = [];
  for (const entry of input.ingredients) {
    if (!object(entry)) return invalid('Invalid ingredient');
    const item = entry.item ?? entry.name;
    if (!text(item, 250) || !(text(entry.amount, 32) || number(entry.amount)) || typeof entry.unit !== 'string' || entry.unit.length > 50) return invalid('Invalid ingredient fields');
    ingredients.push({item: item.trim(), amount: String(entry.amount), unit: entry.unit.trim()});
  }
  if (!Array.isArray(instructions) || instructions.length === 0 || instructions.length > 30 || !instructions.every(step => text(step, 2000))) return invalid('Invalid cooking instructions');
  if (category === 'Quick and Easy' && (prepTime + cookTime >= 30 || ingredients.length > 10)) return invalid('Quick and Easy requires fewer than 30 minutes and at most 10 ingredients');
  const validDifficulty = typeof difficulty === 'string' && ['easy','medium','hard'].includes(difficulty.toLowerCase());
  if (!validDifficulty) return invalid('Invalid difficulty');
  const info = object(nutritionalInfo) ? nutritionalInfo : null;
  const nutrition = info && number(info.calories) && number(info.protein) && number(info.carbs) && number(info.fat) && number(info.fiber) && number(info.sugar) ? {
    calories: info.calories, protein: info.protein, carbs: info.carbs, fat: info.fat, fiber: info.fiber, sugar: info.sugar, servingSize: '1 serving (serves ' + servings + ')',
  } : null;
  return {valid: true as const, errors: [], recipe: {
    name: name.trim(), description: description.trim(), prepTime, cookTime, servings,
    cuisine: text(cuisine, 100) ? cuisine.trim() : 'Various', difficulty: String(difficulty).toLowerCase(),
    ingredients, instructions: instructions.map(step => step.trim()),
    tags: Array.isArray(tags) ? tags.filter(tag => text(tag, 100)).slice(0, 20) : [], nutrition,
  }};
}
