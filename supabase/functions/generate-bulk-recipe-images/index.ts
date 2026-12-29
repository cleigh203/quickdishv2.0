import { fail, preflight, readJson, requireAdmin, RequestError } from '../_shared/security.ts';
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  try {
    await requireAdmin(req);
    const { recipes } = await readJson(req, 128 * 1024);
    if (!Array.isArray(recipes) || !recipes.length || recipes.length > 20 || recipes.some(x => !x || typeof x.name !== 'string' || x.name.length > 200)) throw new RequestError(400, 'Batch must contain 1–20 valid recipes');
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");

    if (!LOVABLE_API_KEY) {
      throw new Error("LOVABLE_API_KEY is not configured");
    }

    const generatedImages: { name: string; image: string }[] = [];

    // Generate images in batches to avoid rate limits
    for (const recipe of recipes) {
      console.log(`Generating image for: ${recipe.name}`);
      
      const prompt = `Professional food photography of ${recipe.name}. ${recipe.description}. 
High-quality, appetizing, restaurant-style plating, natural lighting, shallow depth of field, 
top-down or 45-degree angle view. Ultra realistic, magazine-quality food photograph.`;

      try {
        const response = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
          signal: AbortSignal.timeout(30000),
          method: "POST",
          headers: {
            Authorization: `Bearer ${LOVABLE_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "google/gemini-2.5-flash-image-preview",
            messages: [
              {
                role: "user",
                content: prompt
              }
            ],
            modalities: ["image", "text"]
          })
        });

        if (!response.ok) {
          continue;
        }

        const data = await response.json();
        const imageUrl = data.choices?.[0]?.message?.images?.[0]?.image_url?.url;

        if (imageUrl) {
          generatedImages.push({
            name: recipe.filename,
            image: imageUrl
          });
        }

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (error) {
        console.error('QuickDish operation failed');
      }
    }

    return new Response(
      JSON.stringify({ 
        success: true, 
        images: generatedImages,
        count: generatedImages.length 
      }),
      { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      }
    );
  } catch (error) { return fail(error); }
});
