import { fail, preflight, readJson, requireAdmin, RequestError } from '../_shared/security.ts';
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.38.4";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    await requireAdmin(req);
    const { recipeNames } = await readJson(req, 128 * 1024);
    if (!Array.isArray(recipeNames) || !recipeNames.length || recipeNames.length > 20 || recipeNames.some(x => typeof x !== 'string' || !x.trim() || x.length > 200)) throw new RequestError(400, 'Batch must contain 1–20 valid entries');
    
    const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!LOVABLE_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('Missing required environment variables');
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const results = [];

    for (const recipeName of recipeNames) {
      console.log(`Processing: ${recipeName}`);
      
      try {
        // Find recipe in database
        const { data: recipes, error: fetchError } = await supabase
          .from('recipes')
          .select('*')
          .ilike('name', `%${recipeName}%`)
          .limit(1);

        if (fetchError || !recipes || recipes.length === 0) {
          console.error(`Recipe not found: ${recipeName}`);
          results.push({ recipeName, success: false, error: 'Recipe not found in database' });
          continue;
        }

        const recipe = recipes[0];
        console.log(`Found recipe: ${recipe.name} (ID: ${recipe.recipe_id})`);

        // Generate image using Gemini
        const prompt = `Professional food photography of ${recipe.name}, restaurant quality, appetizing lighting, beautifully plated on elegant dishware, high resolution, food blog style, sharp focus, natural colors, no text or watermarks`;

        console.log(`Generating image with Gemini...`);
        const aiResponse = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
          signal: AbortSignal.timeout(30000),
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${LOVABLE_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'google/gemini-2.5-flash-image-preview',
            messages: [
              {
                role: 'user',
                content: prompt
              }
            ],
            modalities: ['image', 'text']
          })
        });

        if (!aiResponse.ok) {

          throw new Error(`Gemini API error: ${aiResponse.status} - `);
        }

        const aiData = await aiResponse.json();
        const imageUrl = aiData.choices?.[0]?.message?.images?.[0]?.image_url?.url;

        if (!imageUrl) {
          throw new Error('No image URL in Gemini response');
        }

        console.log(`Image generated successfully, updating database...`);

        // Update recipe with new image
        const { error: updateError } = await supabase
          .from('recipes')
          .update({ 
            image_url: imageUrl,
            updated_at: new Date().toISOString()
          })
          .eq('recipe_id', recipe.recipe_id);

        if (updateError) {
          throw new Error(`Database update failed: ${updateError.message}`);
        }

        console.log(`✅ SUCCESS: ${recipe.name}`);
        results.push({ 
          recipeName: recipe.name, 
          recipeId: recipe.recipe_id,
          success: true, 
          message: 'Image generated and database updated' 
        });

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 2000));

      } catch (error) {
        console.error('QuickDish operation failed');
        results.push({ 
          recipeName, 
          success: false, 
          error: 'Operation could not be completed'
        });
      }
    }

    const successCount = results.filter(r => r.success).length;
    const totalCount = results.length;

    return new Response(
      JSON.stringify({
        success: true,
        message: `Completed: ${successCount}/${totalCount} recipes processed successfully`,
        results
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) { return fail(error); }
});
