import { fail, preflight, readJson, requireAdmin, RequestError } from '../_shared/security.ts';
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    await requireAdmin(req);
    const { recipeId, recipeName, prompt } = await readJson(req, 128 * 1024);
    if (typeof recipeId !== 'string' || recipeId.length > 200 || typeof recipeName !== 'string' || !recipeName.trim() || recipeName.length > 200 || (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > 2000))) throw new RequestError(400, 'Invalid recipe image request');

    if (!recipeId || !recipeName) {
      return new Response(
        JSON.stringify({ error: 'Recipe ID and name are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!LOVABLE_API_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('Missing required environment variables');
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    console.log(`Generating new image for: ${recipeName}`);

    // Generate image using Lovable AI
    const imagePrompt = prompt || `High-quality, appetizing photo of ${recipeName}, professional food photography, restaurant-quality plating, natural lighting, shallow depth of field, 4K resolution`;

    const imageResponse = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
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
            content: imagePrompt
          }
        ],
        modalities: ['image', 'text']
      })
    });

    if (!imageResponse.ok) {
      throw new Error(`Image generation failed: `);
    }

    const imageData = await imageResponse.json();
    const generatedImage = imageData.choices?.[0]?.message?.images?.[0]?.image_url?.url;

    if (!generatedImage) {
      throw new Error('No image was generated');
    }

    console.log('Image generated successfully, updating database...');

    // Update recipe with new image
    const { data, error } = await supabase
      .from('recipes')
      .update({ image_url: generatedImage })
      .eq('id', recipeId)
      .select()
      .single();

    if (error) {
      console.error('QuickDish operation failed');
      throw error;
    }

    console.log(`Successfully updated image for recipe: ${recipeName}`);

    return new Response(
      JSON.stringify({ 
        success: true, 
        message: 'Image regenerated successfully',
        recipe: data
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) { return fail(error); }
});
