import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search, Sparkles, ShoppingBasket, ChefHat, Clock } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { useAllRecipes } from '@/hooks/useAllRecipes';
import { Recipe } from '@/types/recipe';
import { ingredientMatch } from '@/utils/pantryUtils';

interface PantryMatch {
  recipe: Recipe;
  missing: string[];
  matched: number;
  total: number;
}

// Match ingredient names only. Do not assume quantities or substitutions.
export const rankPantryRecipes = (recipes: Recipe[], pantry: string[]): PantryMatch[] => {
  if (!pantry.length) return [];
  const matches: PantryMatch[] = [];
  for (const recipe of recipes) {
    if (!recipe.id || !Array.isArray(recipe.ingredients)) continue;
    const names = [...new Map(recipe.ingredients
      .map(ingredient => typeof ingredient?.item === 'string' ? ingredient.item.trim() : '')
      .filter(Boolean)
      .map(name => [name.toLowerCase(), name] as const)).values()];
    if (!names.length || recipe.ingredients.some(ingredient => typeof ingredient?.item !== 'string' || !ingredient.item.trim())) continue;
    const missing = names.filter(name => !pantry.some(item => ingredientMatch(item, name)));
    const matched = names.length - missing.length;
    if (matched > 0 && missing.length <= 3) matches.push({ recipe, missing, matched, total: names.length });
  }
  return matches.sort((a, b) => a.missing.length - b.missing.length ||
    (b.matched / b.total) - (a.matched / a.total) || a.recipe.name.localeCompare(b.recipe.name));
};

const PAGE_SIZE = 24;

const PantryRecipes = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { allRecipes, isLoading: catalogLoading, refetch } = useAllRecipes(Boolean(user));
  const [pantryItems, setPantryItems] = useState<string[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [pantryLoading, setPantryLoading] = useState(true);
  const [pantryError, setPantryError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [query, setQuery] = useState('');
  const [maxMissing, setMaxMissing] = useState(2);
  const [visible, setVisible] = useState(PAGE_SIZE);

  useEffect(() => {
    let active = true;
    setOwner(null);
    setPantryItems([]);
    setPantryError(false);
    setPantryLoading(true);
    const load = async () => {
      if (!user) { if (active) setPantryLoading(false); return; }
      try {
        const { data, error } = await supabase.from('profiles').select('pantry_items').eq('id', user.id).single();
        if (error) throw error;
        if (!active) return;
        setPantryItems((data?.pantry_items || []).filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()));
        setOwner(user.id);
      } catch {
        if (active) setPantryError(true);
      } finally {
        if (active) setPantryLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [user?.id, retryKey]);

  const currentPantry = owner === user?.id ? pantryItems : [];
  const matches = useMemo(() => rankPantryRecipes(allRecipes, currentPantry), [allRecipes, currentPantry]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return matches.filter(match => match.missing.length <= maxMissing && (!term ||
      [match.recipe.name, match.recipe.cuisine, ...match.missing].some(value => value?.toLowerCase().includes(term))));
  }, [matches, maxMissing, query]);
  const readyCount = matches.filter(match => match.missing.length === 0).length;

  const generateFromPantry = () => {
    // Only prefill the editable request; do not start a paid/limited generation here.
    const names = [...new Set(currentPantry)].slice(0, 15).join(', ').slice(0, 360);
    if (!names) return;
    navigate('/generate?ai=true', { state: { pantryPrompt: 'Create a recipe using these ingredients I have: ' + names + '. Clearly list any additional ingredients needed.' } });
  };

  return (
    <main className="min-h-screen bg-[#faf8f4] pb-24 text-gray-900">
      <header className="bg-gradient-to-br from-[#174c3c] to-[#27674e] text-white px-5 pb-8 pt-[calc(env(safe-area-inset-top,0px)+1rem)]">
        <div className="max-w-5xl mx-auto">
          <button type="button" onClick={() => navigate('/pantry')} className="inline-flex gap-2 items-center rounded-lg px-2 py-2 text-sm hover:bg-white/10"><ArrowLeft size={18} /> My pantry</button>
          <h1 className="mt-4 text-3xl md:text-4xl font-bold tracking-tight">Cook with what you have</h1>
          <p className="text-white/90 mt-2">Find recipe matches and see what you're missing.</p>
          {!pantryLoading && !pantryError && <div className="mt-5 flex flex-wrap gap-3 text-sm font-medium"><span className="rounded-full bg-white/15 px-4 py-2">{currentPantry.length} pantry items</span><span className="rounded-full bg-white/15 px-4 py-2">{readyCount} full ingredient matches</span></div>}
        </div>
      </header>
      <div className="max-w-5xl mx-auto px-4 sm:px-6">
        {(pantryLoading || catalogLoading) ? (
          <div role="status" className="py-12 text-center text-gray-600">Finding recipes for your pantry…</div>
        ) : pantryError ? (
          <div className="rounded-2xl bg-white border border-gray-200 px-5 py-8 my-5 text-center"><h2 className="font-bold text-xl">Couldn't load your pantry</h2><p className="text-gray-600 mt-2">Your inventory hasn't been changed.</p><button onClick={() => setRetryKey(value => value + 1)} className="mt-4 bg-emerald-800 text-white rounded-xl px-5 py-3 font-semibold">Try again</button></div>
        ) : currentPantry.length === 0 ? (
          <div className="rounded-2xl bg-white border border-gray-200 px-5 py-8 my-5 text-center"><ShoppingBasket className="mx-auto text-emerald-700 mb-3" size={38}/><h2 className="font-bold text-xl">Your pantry is empty</h2><p className="text-gray-600 mt-2">Add ingredients you have to start finding matches.</p><button onClick={() => navigate('/pantry')} className="mt-4 bg-emerald-800 text-white rounded-xl px-5 py-3 font-semibold">Add pantry items</button></div>
        ) : (
          <>
            <section className="my-5 rounded-2xl bg-white p-5 border border-emerald-100 shadow-sm flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
              <div><p className="inline-flex gap-2 items-center text-sm text-emerald-800 font-semibold"><Sparkles size={18} /> AI recipe creator</p><h2 className="text-xl font-bold mt-1">Make something just for you</h2><p className="text-sm text-gray-600 mt-1">Prefill a recipe request with ingredients from your pantry.</p></div>
              <button onClick={generateFromPantry} className="w-full sm:w-auto whitespace-nowrap bg-[#174c3c] hover:bg-[#225f48] text-white px-5 py-3 rounded-xl font-semibold">Create from pantry</button>
            </section>
            {allRecipes.length === 0 ? (
              <div className="py-8 text-center"><p className="font-semibold">Recipe catalog unavailable</p><button onClick={() => void refetch({ force: true })} className="mt-3 rounded-lg border px-4 py-2">Retry loading recipes</button></div>
            ) : (
              <>
                <div className="relative"><Search size={19} className="absolute left-4 top-3.5 text-gray-500"/><input aria-label="Search pantry recipes" value={query} onChange={event => { setQuery(event.target.value); setVisible(PAGE_SIZE); }} placeholder="Search matched recipes" className="w-full rounded-xl bg-white border border-gray-200 pl-12 pr-4 py-3 focus:ring-2 focus:ring-emerald-600 focus:outline-none"/></div>
                <div className="flex gap-2 overflow-x-auto mt-4 pb-2" aria-label="Maximum missing ingredients">
                  {[0, 1, 2, 3].map(amount => <button key={amount} type="button" aria-pressed={maxMissing === amount} onClick={() => { setMaxMissing(amount); setVisible(PAGE_SIZE); }} className={'shrink-0 rounded-full px-4 py-2 text-sm font-semibold ' + (maxMissing === amount ? 'bg-[#174c3c] text-white' : 'bg-white border border-gray-200 text-gray-700')}>{amount === 0 ? 'Full matches' : 'Up to ' + amount + ' missing'}</button>)}
                </div>
                <p className="mt-3 mb-4 text-sm text-gray-600">{filtered.length} matching recipes · Check quantities and ingredient suitability before cooking.</p>
                {filtered.length === 0 ? <div className="bg-white border border-gray-200 rounded-xl p-6 text-center"><ChefHat size={36} className="mx-auto text-emerald-700 mb-3"/><p className="font-semibold">No matches with these filters</p><p className="text-gray-600 text-sm mt-1">Try allowing more missing ingredients or edit your pantry.</p></div> : (
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5">
                    {filtered.slice(0, visible).map(({ recipe, missing }) => (
                      <button key={recipe.id} type="button" onClick={() => navigate('/recipe/' + encodeURIComponent(recipe.id), { state: { recipe } })} className="group rounded-2xl overflow-hidden border border-gray-200 bg-white text-left shadow-sm hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">
                        <div className="relative aspect-[4/3] bg-[#e5ede3] flex items-center justify-center overflow-hidden">
                          <ChefHat size={34} className="text-emerald-700 absolute"/>
                          {(recipe.imageUrl || recipe.image) && <img src={recipe.imageUrl || recipe.image} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" onError={event => { event.currentTarget.style.display = 'none'; }}/>} 
                          <span className={'absolute top-2 left-2 rounded-full text-xs font-semibold px-2 py-1 ' + (missing.length === 0 ? 'bg-emerald-800 text-white' : 'bg-amber-100 text-amber-900')}>{missing.length === 0 ? 'Full match' : missing.length + ' missing'}</span>
                        </div>
                        <div className="p-3"><h3 className="font-bold text-sm sm:text-base line-clamp-2">{recipe.name}</h3>{recipe.cookTime && <p className="flex gap-1 items-center text-xs text-gray-500 mt-2"><Clock size={14}/> {recipe.cookTime} cook</p>}{missing.length > 0 && <p className="text-xs leading-relaxed text-amber-900 mt-2">Need: {missing.join(', ')}</p>}</div>
                      </button>
                    ))}
                  </div>
                )}
                {filtered.length > visible && <button onClick={() => setVisible(value => value + PAGE_SIZE)} className="my-6 w-full rounded-xl bg-white border border-gray-200 px-4 py-3 text-emerald-800 font-semibold">Show more recipes</button>}
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
};

export default PantryRecipes;
