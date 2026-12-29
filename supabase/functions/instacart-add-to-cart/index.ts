import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// Legacy, unverified API integration. Never claim a cart change or expose provider data.
// The supported shopping flow is instacart-create-list, followed by customer checkout.
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
serve((req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers });
  return new Response(JSON.stringify({ error: 'Direct retailer search and cart changes are unavailable. Use the QuickDish shopping list link to shop on Instacart.' }), { status: 501, headers });
});
