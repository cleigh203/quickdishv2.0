import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const unitAliases: Record<string, string> = {
  '': 'each', each: 'each', cup: 'cup', cups: 'cup', c: 'cup', tbsp: 'tablespoon', tablespoon: 'tablespoon', tablespoons: 'tablespoon', tbs: 'tablespoon', tb: 'tablespoon', tsp: 'teaspoon', teaspoon: 'teaspoon', teaspoons: 'teaspoon',
  lb: 'pound', lbs: 'pound', pound: 'pound', pounds: 'pound', oz: 'ounce', ounce: 'ounce', ounces: 'ounce', g: 'gram', gram: 'gram', grams: 'gram', kg: 'kilogram', kilogram: 'kilogram', kilograms: 'kilogram',
  'fl oz': 'fl oz ounce', 'fl oz ounce': 'fl oz ounce', ml: 'milliliter', milliliter: 'milliliter', milliliters: 'milliliter', l: 'liter', liter: 'liter', liters: 'liter', gal: 'gallon', gallon: 'gallon', gallons: 'gallon', qt: 'quart', quart: 'quart', quarts: 'quart', pt: 'pint', pint: 'pint', pints: 'pint', can: 'can', cans: 'can', bunch: 'bunch', bunches: 'bunch', package: 'package', packages: 'package', packet: 'packet', head: 'head', heads: 'head', ears: 'ears', small: 'small', medium: 'medium', large: 'large',
};
const quantityOf = (value: unknown): number | null => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  const fraction = /^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/.exec(text);
  let quantity: number;
  if (fraction) quantity = Number(fraction[1] || 0) + Number(fraction[2]) / Number(fraction[3]);
  else if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) quantity = Number(text);
  else return null;
  return Number.isFinite(quantity) && quantity > 0 && quantity <= 100000 ? quantity : null;
};

// Use the documented endpoint and measurement field for each distinct workflow.
export function buildInstacartRequest(recipe: any) {
  if (!recipe || !Array.isArray(recipe.ingredients) || !recipe.ingredients.length || recipe.ingredients.length > 200) return null;
  const isRecipe = recipe.link_type === 'recipe' || (recipe.link_type !== 'shopping_list' && Array.isArray(recipe.instructions) && recipe.instructions.length > 0);
  const title = typeof recipe.name === 'string' && recipe.name.trim() ? recipe.name.trim().slice(0, 160) : isRecipe ? 'QuickDish Recipe' : 'QuickDish Shopping List';
  const instructions = isRecipe && Array.isArray(recipe.instructions) ? recipe.instructions.filter((step: unknown): step is string => typeof step === 'string').slice(0, 100).map((step: string) => step.replace(/^\d+\.\s*/, '').trim().slice(0, 2000)).filter(Boolean) : [];
  let needsReview = 0;
  const lines = [];
  for (const row of recipe.ingredients) {
    const name = typeof row?.item === 'string' ? row.item.trim() : typeof row?.name === 'string' ? row.name.trim() : '';
    if (!name || name.length > 200) return null;
    const unitKey = typeof row.unit === 'string' ? row.unit.toLowerCase().trim().replace(/\./g, '').replace(/\s+/g, ' ') : '';
    const unit = Object.prototype.hasOwnProperty.call(unitAliases, unitKey) ? unitAliases[unitKey] : null;
    const quantity = row.measurement_known === false ? null : quantityOf(row.amount);
    const original = typeof row.display_amount === 'string' ? row.display_amount.trim() : [row.amount, row.unit].filter(value => typeof value === 'string' || typeof value === 'number').join(' ').trim();
    const line: Record<string, unknown> = { name, display_text: [original.slice(0, 160), name].filter(Boolean).join(' ') };
    if (quantity !== null && unit) line[isRecipe ? 'measurements' : 'line_item_measurements'] = [{ quantity, unit }];
    else needsReview++;
    lines.push(line);
  }
  const body: Record<string, unknown> = {
    title, expires_in: 30,
    landing_page_configuration: { partner_linkback_url: 'https://www.quickdishco.com', ...(isRecipe ? { enable_pantry_items: true } : {}) },
  };
  if (isRecipe) { body.ingredients = lines; if (instructions.length) body.instructions = instructions; }
  else { body.link_type = 'shopping_list'; body.line_items = lines; }
  const image = recipe.image_url || recipe.imageUrl || recipe.image;
  if (isRecipe && typeof image === 'string' && image.startsWith('https://')) body.image_url = image;
  return { endpoint: isRecipe ? '/idp/v1/products/recipe' : '/idp/v1/products/products_link', body, needsReview, count: lines.length, instructionCount: instructions.length };
}

export function attributedInstacartUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || !(url.hostname === 'instacart.com' || url.hostname.endsWith('.instacart.com') || url.hostname === 'customers.dev.instacart.tools')) return null;
    const params = { utm_campaign: 'instacart-idp', utm_medium: 'affiliate', utm_source: 'instacart_idp', utm_term: 'partnertype-mediapartner', utm_content: 'campaignid-20313_partnerid-4352633' };
    for (const [key, value] of Object.entries(params)) if (!url.searchParams.has(key)) url.searchParams.set(key, value);
    return url.toString();
  } catch { return null; }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'POST required' }, 405);
  try {
    let payload;
    try { payload = await req.json(); } catch { return json({ error: 'Invalid request body' }, 400); }
    const request = buildInstacartRequest(payload?.recipe);
    if (!request) return json({ error: 'Provide 1–200 valid grocery ingredients' }, 400);
    const key = Deno.env.get('INSTACART_API_KEY');
    if (!key) return json({ error: 'Retailer integration is not configured' }, 503);
    const base = (Deno.env.get('INSTACART_BASE_URL') || 'https://connect.instacart.com').replace(/\/+$/, '');
    if (base !== 'https://connect.instacart.com' && base !== 'https://connect.dev.instacart.tools') return json({ error: 'Retailer environment is not configured correctly' }, 503);
    const response = await fetch(base + request.endpoint, {
      method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request.body), signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      console.error('Instacart link creation failed:', response.status);
      if (response.status === 429) return json({ error: 'Retailer is busy. Try again later.' }, 429);
      if (response.status === 400) return json({ error: 'Retailer could not accept these grocery entries. Review item names and quantities.' }, 400);
      return json({ error: 'Retailer link is temporarily unavailable' }, 502);
    }
    const data = await response.json();
    const url = attributedInstacartUrl(data?.products_link_url);
    if (!url) return json({ error: 'Retailer returned an invalid link' }, 502);
    return json({ success: true, products_link_url: url, ingredients_count: request.count, instructions_count: request.instructionCount, requires_quantity_review: request.needsReview });
  } catch {
    console.error('Instacart link creation did not complete');
    return json({ error: 'Retailer link is temporarily unavailable. Try again.' }, 502);
  }
});
