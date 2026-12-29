import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { adminClient, fail, json, preflight, readJson, RequestError, requireUser, requiredEnv, reserveUsage, textField } from '../_shared/security.ts';

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    const user = await requireUser(req);
    const body = await readJson(req, 4096);
    const searchTerm = textField(body.searchTerm, 300);
    const OPENAI_API_KEY = requiredEnv('OPENAI_API_KEY');
    const db = adminClient();
    const usage = await reserveUsage(db, user.id, 'recipe');
    const systemPrompt = `You are a professional chef AI that creates detailed, delicious recipes. 
Return ONLY valid JSON with no additional text. The JSON must be a single recipe object.
The recipe must have:
- name (string): A creative, appetizing name for the requested dish
- description (string): A brief 1-2 sentence description
- cookTime (string): e.g., "30 minutes"
- prepTime (string): e.g., "15 minutes"
- difficulty (string): "Easy", "Medium", or "Hard"
- servings (number): typically 2-4
- ingredients (array): Each item has {amount: string, unit: string, item: string}
- instructions (array of strings): Step-by-step cooking instructions with specific temperatures and techniques
- cuisine (string): Type of cuisine (e.g., "Italian", "Asian", "Mexican")
- nutrition (object): Nutritional information per serving based on USDA data
  - calories (number): Total calories per serving
  - protein (number): Grams of protein per serving
  - carbs (number): Grams of carbohydrates per serving
  - fat (number): Grams of fat per serving
  - fiber (number): Grams of dietary fiber per serving
  - sugar (number): Grams of sugar per serving
  - servingSize (string): e.g., "1 cup", "2 pieces", "1 bowl"

Make the recipe creative, detailed, and delicious. Calculate realistic nutrition values.`;

    const userPrompt = `Create a detailed recipe for: ${searchTerm}. 
Include specific cooking techniques, temperatures, and timings.
Calculate accurate nutritional information per serving based on USDA nutritional databases.
Return ONLY the JSON object, no other text.`;

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + OPENAI_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        response_format: { type: 'json_object' },
        temperature: 0.8, max_tokens: 1500,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new RequestError(response.status === 429 ? 429 : 502, 'Recipe generation temporarily unavailable');
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new RequestError(502, 'Recipe response unavailable');
    let recipe: any;
    try { recipe = JSON.parse(content); } catch { throw new RequestError(502, 'Recipe response could not be read'); }
    if (!recipe || typeof recipe.name !== 'string' || !recipe.name.trim() ||
        !Array.isArray(recipe.ingredients) || !recipe.ingredients.length || recipe.ingredients.length > 80 ||
        !recipe.ingredients.every((item: any) => item && typeof item.item === 'string' && item.item.trim() && typeof item.amount === 'string' && typeof item.unit === 'string') ||
        !Array.isArray(recipe.instructions) || !recipe.instructions.length || recipe.instructions.length > 80 ||
        !recipe.instructions.every((step: any) => typeof step === 'string' && step.length <= 4000)) {
      throw new RequestError(502, 'Recipe response was incomplete');
    }
    const id = crypto.randomUUID();
    const output = {
      id, name: recipe.name.slice(0, 200), description: typeof recipe.description === 'string' ? recipe.description.slice(0, 2000) : '',
      cookTime: typeof recipe.cookTime === 'string' ? recipe.cookTime.slice(0, 100) : '',
      prepTime: typeof recipe.prepTime === 'string' ? recipe.prepTime.slice(0, 100) : '',
      difficulty: ['Easy','Medium','Hard'].includes(recipe.difficulty) ? recipe.difficulty : 'Medium',
      servings: Number.isInteger(recipe.servings) && recipe.servings >= 1 && recipe.servings <= 100 ? recipe.servings : 4,
      ingredients: recipe.ingredients.map((item: any) => ({ item: item.item.slice(0, 200), amount: item.amount.slice(0, 100), unit: item.unit.slice(0, 80) })),
      instructions: recipe.instructions,
      cuisine: typeof recipe.cuisine === 'string' ? recipe.cuisine.slice(0, 100) : '',
      nutrition: recipe.nutrition && typeof recipe.nutrition === 'object' && !Array.isArray(recipe.nutrition) ? recipe.nutrition : null,
      tags: [], image: null, imageUrl: null, image_url: null, ai_generated: true, verified: false, source: 'ai-generated',
    };
    const { error } = await db.from('generated_recipes').insert({
      recipe_id: id, user_id: user.id, name: output.name, description: output.description,
      cook_time: output.cookTime, prep_time: output.prepTime, difficulty: output.difficulty,
      servings: output.servings, ingredients: output.ingredients, instructions: output.instructions,
      cuisine: output.cuisine, nutrition: output.nutrition, tags: [], image_url: null,
    });
    if (error) throw new RequestError(503, 'Recipe could not be saved');
    return json({ recipe: output, generationsUsed: usage.used, generationsRemaining: usage.remaining });
  } catch (error) { return fail(error); }
});
