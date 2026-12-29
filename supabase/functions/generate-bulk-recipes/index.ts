import { catalogCategory, validateRecipe } from '../_shared/bulkRecipeValidation.ts';
import { fail, preflight, readJson, requireAdmin, RequestError } from '../_shared/security.ts';
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.7.1';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// CRITICAL: These are the ONLY valid categories
const VALID_CATEGORIES = [
  'Halloween',
  'Fall Favorites',
  'Quick and Easy',
  'Restaurant Copycats',
  'Breakfast',
  'Lunch Ideas',
  'Dinner',
  'Desserts',
  'One Pot Wonders',
  'Healthy Bowls',
  'Leftover Magic',
  'Family Favorites',
  'Seasonal Favorites',
  'Clean Eats',
  'One Pot Meals',
  'Family Approved',
] as const;

interface RecipeOptions {
  cuisine?: string;
  dietary?: string;
  cookTime?: number;
  restaurantName?: string;
  leftoverIngredient?: string;
}

interface GenerateRequest {
  category: string;
  count: number;
  options?: RecipeOptions;
}

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    await requireAdmin(req);
    const { category, count, options = {} } = await readJson(req, 128 * 1024) as unknown as GenerateRequest;
    if (!Number.isInteger(count) || count < 1 || count > 20 || !options || typeof options !== 'object') throw new RequestError(400, 'Batch must contain 1–20 recipes');

    // Validate category
    if (!VALID_CATEGORIES.includes(category as any)) {
      return new Response(
        JSON.stringify({
          error: `Invalid category: ${category}. Must be one of: ${VALID_CATEGORIES.join(', ')}`,
        }),
        {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      );
    }

    console.log(`Generating ${count} recipes for category: ${category}`);

    const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!LOVABLE_API_KEY) {
      throw new Error('LOVABLE_API_KEY not configured');
    }

    const supabase = createClient(
      SUPABASE_URL!,
      SUPABASE_SERVICE_ROLE_KEY!
    );

    const generatedRecipes = [];
    const errors = [];

    // Generate recipes one by one
    for (let i = 0; i < count; i++) {
      try {
        console.log(`Generating recipe ${i + 1}/${count}...`);

        // Build category-specific prompt
        let categoryGuidance = '';
        
        switch (category) {
          case 'Restaurant Copycats': {
            const restaurant = options.restaurantName || 'popular restaurants';
            categoryGuidance = `
RESTAURANT COPYCAT RULES:
- Recipe must recreate a famous dish from ${restaurant}
- Include restaurant name in recipe name (e.g., "Chipotle Burrito Bowl", "Olive Garden Breadsticks")
- Description MUST say "Recreate [restaurant]'s famous [dish] at home!"
- Match the authentic flavors and techniques
- Examples: Panera Broccoli Cheddar Soup, Chick-fil-A Sandwich, Red Lobster Biscuits`;
            break;
            
          }
          case 'Leftover Magic': {
            const leftover = options.leftoverIngredient || 'common leftovers';
            categoryGuidance = `
LEFTOVER MAGIC RULES:
- Transform ${leftover} into a new delicious meal
- Recipe name MUST include "Leftover" (e.g., "Leftover Chicken Fried Rice")
- Description must mention what leftovers it uses
- Focus on 1-2 main leftover ingredients
- Make it feel like a completely new dish
- Examples: Leftover Turkey Soup, Leftover Mashed Potato Pancakes, Leftover Rice Casserole`;
            break;
            
          }
          case 'Clean Eats':
          case 'Healthy Bowls':
            categoryGuidance = `
HEALTHY BOWLS RULES:
- MUST include: grain base + protein + vegetables + sauce/dressing
- Nutritionally balanced (protein 25-35g, carbs 40-60g, fat 15-25g)
- Colorful and Instagram-worthy presentation
- Mention bowl type in name (Buddha Bowl, Protein Bowl, Grain Bowl, etc.)
- Examples: Mediterranean Quinoa Bowl, Teriyaki Salmon Bowl, Mexican Burrito Bowl`;
            break;
            
          case 'Quick and Easy':
            categoryGuidance = `
QUICK AND EASY RULES:
- TOTAL TIME MUST BE UNDER 30 MINUTES (prepTime + cookTime < 30)
- Simple ingredients (8-10 max)
- Minimal steps (6-8 max)
- No complex techniques
- Perfect for weeknight dinners
- Description must mention speed`;
            break;
            
          case 'One Pot Meals':
          case 'One Pot Wonders':
            categoryGuidance = `
ONE POT WONDERS RULES:
- MUST cook in ONE pot/pan only (no additional cookware)
- Description MUST mention "one pot" and easy cleanup
- Clearly state pot type in instructions (Dutch oven, skillet, etc.)
- Everything cooks together
- Examples: One Pot Pasta, One Pot Chicken and Rice, One Pot Chili`;
            break;
            
          case 'Halloween':
            categoryGuidance = `
HALLOWEEN RULES:
- Spooky, fun, or themed for Halloween parties
- Creative names (Witch's Brew, Monster Eyeballs, Graveyard Cake, etc.)
- Can be sweet or savory
- Kid-friendly or adult party food
- Festive presentation mentioned`;
            break;
            
          case 'Seasonal Favorites':
          case 'Fall Favorites':
            categoryGuidance = `
FALL FAVORITES RULES:
- Seasonal ingredients (pumpkin, apple, squash, cinnamon, etc.)
- Warm, cozy, comfort food vibes
- Perfect for autumn weather
- Examples: Pumpkin Soup, Apple Crisp, Butternut Squash Risotto`;
            break;
            
          default:
            categoryGuidance = `
GENERAL RULES:
- Perfect for ${category} category
- Follow standard recipe guidelines
- Make it delicious and approachable`;
        }

        const systemPrompt = `You are an expert chef and recipe developer. Generate ONE complete, tested recipe that follows these requirements:

CATEGORY: ${category}
${categoryGuidance}

${options.cuisine ? `CUISINE: ${options.cuisine}` : ''}
${options.dietary ? `DIETARY: ${options.dietary}` : ''}
${options.cookTime ? `TIME LIMIT: Under ${options.cookTime} minutes total` : ''}

RECIPE STANDARDS:
- Use common, accessible ingredients available in most grocery stores
- Include precise measurements (cups, tablespoons, teaspoons, pounds, ounces)
- Use a food thermometer: poultry, leftovers and casseroles 165°F; ground beef/pork 160°F; whole beef/pork cuts 145°F followed by a 3-minute rest; fish 145°F. Do not suggest undercooking perishable ingredients.
- Realistic prep and cook times
- Default to 4-6 servings
- 5-15 ingredients total
- 4-12 clear, numbered steps
- Include difficulty level: Easy, Medium, or Hard
- Provide approximate nutritional values per serving (calories, protein, carbs, fat, fiber, sugar) only when estimable; do not fabricate missing values.

Return ONLY valid JSON in this exact format (no markdown, no extra text):
{
  "name": "Recipe Name",
  "description": "Brief 1-2 sentence description",
  "prepTime": 20,
  "cookTime": 30,
  "totalTime": 50,
  "servings": 4,
  "difficulty": "Easy",
  "cuisine": "Italian",
  "ingredients": [
    {"amount": 2, "unit": "cups", "name": "flour"},
    {"amount": 1, "unit": "tablespoon", "name": "olive oil"}
  ],
  "instructions": [
    "Step 1 instruction",
    "Step 2 instruction"
  ],
  "tags": ["quick", "healthy"],
  "nutritionalInfo": {
    "calories": 350,
    "protein": 25,
    "carbs": 40,
    "fat": 12,
    "fiber": 4,
    "sugar": 3
  }
}`;

        const aiResponse = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
          signal: AbortSignal.timeout(30000),
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${LOVABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'google/gemini-2.5-flash',
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: `Generate a unique ${category} recipe.` }
            ],
            temperature: 0.8,
          }),
        });

        if (!aiResponse.ok) {
          
          if (aiResponse.status === 429) {
            errors.push({ recipe: i + 1, error: 'Rate limit exceeded' });
            break; // Stop generating if rate limited
          }
          
          errors.push({ recipe: i + 1, error: `AI API error: ${aiResponse.status}` });
          continue;
        }

        const aiData = await aiResponse.json();
        let recipeData = aiData.choices?.[0]?.message?.content;

        if (!recipeData) {
          errors.push({ recipe: i + 1, error: 'No content in AI response' });
          continue;
        }

        // Clean markdown formatting if present
        recipeData = recipeData.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();

        let recipe: unknown;
        try {
          recipe = JSON.parse(recipeData);
        } catch (parseError) {
          console.error('Failed to parse generated recipe JSON');
          errors.push({ recipe: i + 1, error: 'Invalid JSON response from AI' });
          continue;
        }

        // Validate recipe with category-specific rules
        const validation = validateRecipe(recipe, category);
        if (!validation.valid) {
          console.warn(`Recipe validation failed:`, validation.errors);
          errors.push({ recipe: i + 1, error: `Validation failed: ${validation.errors.join(', ')}` });
          continue;
        }

        const normalized = validation.recipe;

        // Prepare recipe for database
        const recipeId = `ai-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const dbRecipe = {
          recipe_id: recipeId,
          name: normalized.name,
          description: normalized.description,
          cuisine: normalized.cuisine || 'Various',
          difficulty: normalized.difficulty || 'Medium',
          prep_time: `${normalized.prepTime} min`,
          cook_time: `${normalized.cookTime} min`,
          servings: normalized.servings || 4,
          ingredients: normalized.ingredients,
          instructions: normalized.instructions,
          nutrition: normalized.nutrition,
          category: catalogCategory(category),
          tags: [...(normalized.tags || []), category.toLowerCase()],
          image_url: null,
          source: 'ai_generated',
          ai_generated: true,
          needs_validation: true,
          verified: false,
          kitchen_tested: false,
          generated_at: new Date().toISOString(),
        };

        // Save to database
        const { data: savedRecipe, error: dbError } = await supabase
          .from('recipes')
          .insert(dbRecipe)
          .select()
          .single();

        if (dbError) {
          console.error('QuickDish operation failed');
          errors.push({ recipe: i + 1, error: 'Database operation failed' });
          continue;
        }

        console.log(`✓ Recipe ${i + 1} generated and saved: ${normalized.name}`);
        generatedRecipes.push(savedRecipe);

        // Small delay to avoid rate limiting
        if (i < count - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }

      } catch (recipeError) {
        console.error('QuickDish operation failed');
        errors.push({ 
          recipe: i + 1, 
          error: 'Recipe operation failed'
        });
      }
    }

    return new Response(
      JSON.stringify({
        success: generatedRecipes.length > 0,
        generated: generatedRecipes.length,
        requested: count,
        recipes: generatedRecipes,
        errors: errors.length > 0 ? errors : undefined,
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );

  } catch (error) { return fail(error); }
});
