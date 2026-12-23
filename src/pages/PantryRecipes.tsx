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
  leftoverUsed?: string[];
}

// Match ingredient names only. Do not assume quantities or substitutions.
export const rankPantryRecipes = (recipes: Recipe[], pantry: string[], missingLimit = 3): PantryMatch[] => {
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
    if (matched > 0 && missing.length <= missingLimit) matches.push({ recipe, missing, matched, total: names.length });
  }
  return matches.sort((a, b) => a.missing.length - b.missing.length ||
    (b.matched / b.total) - (a.matched / a.total) || a.recipe.name.localeCompare(b.recipe.name));
};


/** Accept explicit prepared ingredient names; do not treat cooked and raw items as interchangeable. */
export const parseLeftoverNames = (text: string): string[] => {
  const names: string[] = [];
  for (const piece of text.split(/[,;\n]+/)) {
    const name = piece.trim().slice(0, 80);
    if (name && !names.some(existing => ingredientMatch(existing, name))) names.push(name);
    if (names.length >= 12) break;
  }
  return names;
};

export const rankLeftoverRecipes = (recipes: Recipe[], leftovers: string[], pantry: string[]): (PantryMatch & { leftoverUsed: string[] })[] => {
  const focus = parseLeftoverNames(leftovers.join(', '));
  if (!focus.length) return [];
  return rankPantryRecipes(recipes, [...focus, ...pantry], 8)
    .map(match => ({ ...match, leftoverUsed: focus.filter(name => match.recipe.ingredients.some(ingredient => ingredientMatch(name, ingredient.item))) }))
    .filter(match => match.leftoverUsed.length > 0)
    .sort((a, b) => b.leftoverUsed.length - a.leftoverUsed.length || a.missing.length - b.missing.length || (b.matched / b.total) - (a.matched / a.total) || a.recipe.name.localeCompare(b.recipe.name));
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
  const [mode, setMode] = useState<'pantry' | 'leftovers'>('pantry');
  const [leftoverText, setLeftoverText] = useState('');
  const [includePantry, setIncludePantry] = useState(true);
  useEffect(() => { setLeftoverText(''); setIncludePantry(true); setMode('pantry'); setMaxMissing(2); setVisible(PAGE_SIZE); setQuery(''); }, [user?.id]);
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
  const leftovers = useMemo(() => parseLeftoverNames(leftoverText), [leftoverText]);
  const matches = useMemo<PantryMatch[]>(() => mode === 'leftovers' ? rankLeftoverRecipes(allRecipes, leftovers, includePantry ? currentPantry : []) : rankPantryRecipes(allRecipes, currentPantry), [allRecipes, currentPantry, mode, leftovers, includePantry]);
  const switchMode = (next: 'pantry' | 'leftovers') => { setMode(next); setVisible(PAGE_SIZE); setQuery(''); setMaxMissing(next === 'leftovers' ? 3 : 2); };
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return matches.filter(match => match.missing.length <= maxMissing && (!term ||
      [match.recipe.name, match.recipe.cuisine, ...match.missing].some(value => value?.toLowerCase().includes(term))));
  }, [matches, maxMissing, query]);
  const readyCount = matches.filter(match => match.missing.length === 0).length;

  const generateFromPantry = () => {
    // Only prefill the editable request; do not start a paid/limited generation here.
    const selected = mode === 'leftovers' ? leftovers : currentPantry;
    const names = [...new Set(selected)].slice(0, 15).join(', ').slice(0, 360);
    if (!names) return;
    const extras = includePantry && mode === 'leftovers' ? currentPantry.slice(0, 12).join(', ').slice(0, 220) : '';
    const pantryPrompt = mode === 'leftovers'
      ? 'Create a recipe to use these leftovers or ingredients: ' + names + '. Respect their stated prepared or cooked state; do not assume cooked items are raw. Clearly list any additional ingredients.' + (extras ? ' Other pantry ingredients: ' + extras + '.' : '')
      : 'Create a recipe using these ingredients I have: ' + names + '. Clearly list any additional ingredients needed.';
    navigate('/generate?ai=true', { state: { pantryPrompt } });
  };

  return (
    <main className="min-h-screen bg-[#faf8f4] pb-24 text-gray-900">
      <header className="bg-gradient-to-br from-[#174c3c] to-[#27674e] text-white px-5 pb-8 pt-[calc(env(safe-area-inset-top,0px)+1rem)]">
        <div className="max-w-5xl mx-auto">
          <button type="button" onClick={() => navigate('/pantry')} className="inline-flex gap-2 items-center rounded-lg px-2 py-2 text-sm hover:bg-white/10"><ArrowLeft size={18} /> My pantry</button>
          <h1 className="mt-4 text-3xl md:text-4xl font-bold tracking-tight">Cook with what you have</h1>
          <p className="text-white/90 mt-2">Find recipe matches and see what you're missing.</p>
          {mode === 'pantry' && !pantryLoading && !pantryError && <div className="mt-5 flex flex-wrap gap-3 text-sm font-medium"><span className="rounded-full bg-white/15 px-4 py-2">{currentPantry.length} pantry items</span><span className="rounded-full bg-white/15 px-4 py-2">{readyCount} full ingredient matches</span></div>}
        </div>
      </header>
      <div className="max-w-5xl mx-auto px-4 sm:px-6">
        <div className="my-5 grid grid-cols-2 gap-2 rounded-2xl bg-white p-1 border border-gray-200" aria-label="Recipe finder mode">
          <button type="button" aria-pressed={mode === 'pantry'} onClick={() => switchMode('pantry')} className={'rounded-xl py-3 text-sm font-semibold ' + (mode === 'pantry' ? 'bg-[#174c3c] text-white' : 'text-gray-700')}>My pantry</button>
          <button type="button" aria-pressed={mode === 'leftovers'} onClick={() => switchMode('leftovers')} className={'rounded-xl py-3 text-sm font-semibold ' + (mode === 'leftovers' ? 'bg-[#174c3c] text-white' : 'text-gray-700')}>Use leftovers</button>
        </div>
        {mode === 'leftovers' && <section className="my-5 bg-white rounded-2xl border border-emerald-100 p-5 space-y-3 shadow-sm">
          <h2 className="font-bold text-xl">What needs using up?</h2>
          <label htmlFor="leftover-ingredients" className="text-sm text-gray-600">Enter up to 12 ingredients, separated by commas. Include how they are prepared (for example, cooked rice or shredded chicken).</label>
          <textarea id="leftover-ingredients" value={leftoverText} onChange={event => { setLeftoverText(event.target.value); setVisible(PAGE_SIZE); }} maxLength={600} rows={3} placeholder="Cooked rice, roasted vegetables…" className="w-full rounded-xl border border-gray-200 bg-white px-3 py-3 text-gray-900 focus:ring-2 focus:ring-emerald-600" />
          {currentPantry.length > 0 && <div><p className="text-xs text-gray-600 mb-2">Quick add from pantry</p><div className="flex flex-wrap gap-2">{currentPantry.slice(0, 10).map(name => { const selected = leftovers.some(item => ingredientMatch(item, name)); return <button key={name} type="button" aria-pressed={selected} disabled={!selected && leftovers.length >= 12} onClick={() => { setLeftoverText((selected ? leftovers.filter(item => !ingredientMatch(item, name)) : [...leftovers, name]).join(', ')); setVisible(PAGE_SIZE); }} className={'text-xs px-3 py-2 rounded-full border ' + (selected ? 'bg-emerald-800 text-white' : 'text-emerald-800 border-emerald-200')}>{selected ? '✓ ' : '+ '}{name}</button>; })}</div></div>}
          <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={includePantry} onChange={event => { setIncludePantry(event.target.checked); setVisible(PAGE_SIZE); }} disabled={!currentPantry.length} /> Also use my pantry ingredients</label>
          {pantryError && <p className="text-xs text-gray-600">Pantry could not load. You can still use your entered ingredients.</p>}
          <p className="text-xs text-gray-600">Suggestions use ingredient names, not food freshness or quantities. Only use leftovers you know are safe; review the recipe's preparation instructions.</p>
        </section>}
        {((mode === 'pantry' && pantryLoading) || catalogLoading) ? (
          <div role="status" className="py-12 text-center text-gray-600">Finding recipes for your pantry…</div>
        ) : mode === 'pantry' && pantryError ? (
          <div className="rounded-2xl bg-white border border-gray-200 px-5 py-8 my-5 text-center"><h2 className="font-bold text-xl">Couldn't load your pantry</h2><p className="text-gray-600 mt-2">Your inventory hasn't been changed.</p><button onClick={() => setRetryKey(value => value + 1)} className="mt-4 bg-emerald-800 text-white rounded-xl px-5 py-3 font-semibold">Try again</button></div>
        ) : mode === 'pantry' && currentPantry.length === 0 ? (
          <div className="rounded-2xl bg-white border border-gray-200 px-5 py-8 my-5 text-center"><ShoppingBasket className="mx-auto text-emerald-700 mb-3" size={38}/><h2 className="font-bold text-xl">Your pantry is empty</h2><p className="text-gray-600 mt-2">Add ingredients you have to start finding matches.</p><button onClick={() => navigate('/pantry')} className="mt-4 bg-emerald-800 text-white rounded-xl px-5 py-3 font-semibold">Add pantry items</button></div>
        ) : (
          <>
            <section className="my-5 rounded-2xl bg-white p-5 border border-emerald-100 shadow-sm flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
              <div><p className="inline-flex gap-2 items-center text-sm text-emerald-800 font-semibold"><Sparkles size={18} /> AI recipe creator</p><h2 className="text-xl font-bold mt-1">{mode === 'leftovers' ? 'Create a leftover recipe' : 'Make something just for you'}</h2><p className="text-sm text-gray-600 mt-1">Prefill an editable AI request; no recipe is generated until you confirm.</p></div>
              <button onClick={generateFromPantry} disabled={mode === 'leftovers' && !leftovers.length} className="w-full sm:w-auto whitespace-nowrap bg-[#174c3c] hover:bg-[#225f48] text-white px-5 py-3 rounded-xl font-semibold disabled:opacity-50">{mode === 'leftovers' ? 'Create from leftovers' : 'Create from pantry'}</button>
            </section>
            {allRecipes.length === 0 ? (
              <div className="py-8 text-center"><p className="font-semibold">Recipe catalog unavailable</p><button onClick={() => void refetch({ force: true })} className="mt-3 rounded-lg border px-4 py-2">Retry loading recipes</button></div>
            ) : (
              <>
                <div className="relative"><Search size={19} className="absolute left-4 top-3.5 text-gray-500"/><input aria-label="Search pantry recipes" value={query} onChange={event => { setQuery(event.target.value); setVisible(PAGE_SIZE); }} placeholder="Search matched recipes" className="w-full rounded-xl bg-white border border-gray-200 pl-12 pr-4 py-3 focus:ring-2 focus:ring-emerald-600 focus:outline-none"/></div>
                <div className="flex gap-2 overflow-x-auto mt-4 pb-2" aria-label="Maximum missing ingredients">
                  {(mode === 'leftovers' ? [0, 1, 2, 3, 5, 8] : [0, 1, 2, 3]).map(amount => <button key={amount} type="button" aria-pressed={maxMissing === amount} onClick={() => { setMaxMissing(amount); setVisible(PAGE_SIZE); }} className={'shrink-0 rounded-full px-4 py-2 text-sm font-semibold ' + (maxMissing === amount ? 'bg-[#174c3c] text-white' : 'bg-white border border-gray-200 text-gray-700')}>{amount === 0 ? 'Full matches' : 'Up to ' + amount + ' missing'}</button>)}
                </div>
                <p className="mt-3 mb-4 text-sm text-gray-600">{filtered.length} matching recipes · Check quantities and ingredient suitability before cooking.</p>
                {filtered.length === 0 ? <div className="bg-white border border-gray-200 rounded-xl p-6 text-center"><ChefHat size={36} className="mx-auto text-emerald-700 mb-3"/><p className="font-semibold">{mode === 'leftovers' && !leftovers.length ? 'Enter leftovers to find recipes' : 'No matches with these filters'}</p><p className="text-gray-600 text-sm mt-1">{mode === 'leftovers' ? 'Try a more exact ingredient name, allow more missing ingredients, or create an editable AI request.' : 'Try allowing more missing ingredients or edit your pantry.'}</p></div> : (
                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5">
                    {filtered.slice(0, visible).map(({ recipe, missing, leftoverUsed }) => (
                      <button key={recipe.id} type="button" onClick={() => navigate('/recipe/' + encodeURIComponent(recipe.id), { state: { recipe } })} className="group rounded-2xl overflow-hidden border border-gray-200 bg-white text-left shadow-sm hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">
                        <div className="relative aspect-[4/3] bg-[#e5ede3] flex items-center justify-center overflow-hidden">
                          <ChefHat size={34} className="text-emerald-700 absolute"/>
                          {(recipe.imageUrl || recipe.image) && <img src={recipe.imageUrl || recipe.image} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" onError={event => { event.currentTarget.style.display = 'none'; }}/>} 
                          <span className={'absolute top-2 left-2 rounded-full text-xs font-semibold px-2 py-1 ' + (missing.length === 0 ? 'bg-emerald-800 text-white' : 'bg-amber-100 text-amber-900')}>{missing.length === 0 ? 'Full match' : missing.length + ' missing'}</span>
                        </div>
                        <div className="p-3"><h3 className="font-bold text-sm sm:text-base line-clamp-2">{recipe.name}</h3>{recipe.cookTime && <p className="flex gap-1 items-center text-xs text-gray-500 mt-2"><Clock size={14}/> {recipe.cookTime} cook</p>}{leftoverUsed?.length ? <p className="text-xs text-emerald-800 mt-2 font-medium">Uses: {leftoverUsed.join(', ')}</p> : null}{missing.length > 0 && <p className="text-xs leading-relaxed text-amber-900 mt-2">Need: {missing.join(', ')}</p>}</div>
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
