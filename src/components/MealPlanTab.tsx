import { useState, useMemo, useEffect, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useSmartNavigation } from "@/hooks/useSmartNavigation";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ShoppingCart, Clock, ChefHat, Trash2, Calendar } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { useMealPlan } from "@/hooks/useMealPlan";
import { useSavedRecipes } from "@/hooks/useSavedRecipes";
import { useShoppingList } from "@/hooks/useShoppingList";
import { useRecipes } from "@/contexts/RecipesContext";
import { useGeneratedRecipes } from "@/hooks/useGeneratedRecipes";
import { useVerifiedRecipes } from "@/hooks/useVerifiedRecipes";
import { toast } from "@/hooks/use-toast";
import { format, isToday, isTomorrow, isPast, addDays, startOfDay } from "date-fns";
import { useAuth } from "@/contexts/AuthContext";
import { filterShoppingListByPantry, ingredientMatch } from "@/utils/pantryUtils";
import { LoadingScreen } from "@/components/LoadingScreen";
import { supabase } from "@/integrations/supabase/client";

import type { Recipe } from "@/types/recipe";
import { useAllRecipes } from "@/hooks/useAllRecipes";

interface DinnerPlanDraft { date: string; recipe: Recipe }
interface ExistingMeal { scheduled_date: string; meal_type: string; recipe_id: string }

interface DinnerPlanOptions { preferBudget?: boolean; pantry?: string[]; dietaryPreferences?: string[] }
const normalizeDietaryLabel = (label: string) => label.trim().toLowerCase().replace(/[\s_]+/g, '-');
const distinctIngredients = (names: string[]): string[] => {
  const result: string[] = [];
  for (const name of names) {
    if (typeof name === 'string' && name.trim() && !result.some(known => ingredientMatch(known, name))) result.push(name.trim());
  }
  return result;
};
const recipeIngredientNames = (recipe: Recipe) => distinctIngredients(recipe.ingredients.map(ingredient => ingredient?.item).filter((name): name is string => typeof name === 'string'));
export const missingDinnerIngredients = (recipes: Recipe[], pantry: string[]) => distinctIngredients(recipes.flatMap(recipeIngredientNames).filter(name => !pantry.some(item => ingredientMatch(item, name))));

export const suggestDinnerWeek = (recipes: Recipe[], existing: ExistingMeal[], today = new Date(), random = Math.random, options: DinnerPlanOptions = {}): DinnerPlanDraft[] => {
  const dates = Array.from({ length: 7 }, (_, offset) => format(addDays(startOfDay(today), offset), 'yyyy-MM-dd'));
  const occupied = new Set(existing.filter(meal => meal.meal_type?.toLowerCase() === 'dinner').map(meal => meal.scheduled_date));
  const alreadyPlanned = new Set(existing.filter(meal => dates.includes(meal.scheduled_date)).map(meal => meal.recipe_id));
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const preferences = (options.dietaryPreferences || []).map(normalizeDietaryLabel).filter(Boolean);
  const candidates = recipes.filter(recipe => {
    if (!recipe.id || !recipe.name?.trim() || alreadyPlanned.has(recipe.id) || seenIds.has(recipe.id) || seenNames.has(recipe.name.trim().toLowerCase()) || !recipe.ingredients?.length || !recipe.instructions?.length) return false;
    const tags = Array.isArray(recipe.tags) ? recipe.tags.filter(tag => typeof tag === 'string') : [];
    if (!Array.isArray(recipe.ingredients) || !Array.isArray(recipe.instructions) || !recipeIngredientNames(recipe).length) return false;
    const dietaryTags = tags.map(normalizeDietaryLabel);
    if (!preferences.every(preference => dietaryTags.includes(preference))) return false;
    const labels = [recipe.category || '', ...tags].join(' ');
    if (!/\b(dinner|lunch|main|entree|entrée)\b/i.test(labels) || /\b(dessert|beverage|drink|snack|breakfast)\b/i.test(labels)) return false;
    seenIds.add(recipe.id);
    seenNames.add(recipe.name.trim().toLowerCase());
    return true;
  });
  for (let index = candidates.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [candidates[index], candidates[other]] = [candidates[other], candidates[index]];
  }
  const openDates = dates.filter(date => !occupied.has(date));
  if (!options.preferBudget) return openDates.slice(0, candidates.length).map((date, index) => ({ date, recipe: candidates[index] }));
  const pantry = options.pantry || [];
  const remaining = candidates.map(recipe => ({ recipe, missing: missingDinnerIngredients([recipe], pantry) }));
  const plannedIngredients: string[] = [];
  return openDates.slice(0, remaining.length).map(date => {
    let bestIndex = 0;
    let bestScore = Infinity;
    remaining.forEach((candidate, index) => {
      const newCount = candidate.missing.filter(name => !plannedIngredients.some(known => ingredientMatch(known, name))).length;
      const score = newCount * 1000 + candidate.missing.length;
      if (score < bestScore) { bestScore = score; bestIndex = index; }
    });
    const [selected] = remaining.splice(bestIndex, 1);
    plannedIngredients.push(...selected.missing);
    return { date, recipe: selected.recipe };
  });
};


export const MealPlanTab = () => {
  const navigate = useNavigate(); // For non-recipe navigation
  const location = useLocation();
  const { user } = useAuth();
  const { recipes: allRecipes } = useRecipes();
  const { mealPlans, addMealPlan, deleteMealPlan, clearAllMealPlans, loading: mealPlansLoading, refreshMealPlans } = useMealPlan();
  const { allRecipes: recipeCatalog, isLoading: dinnerCatalogLoading } = useAllRecipes(Boolean(user));
  const [dinnerDraft, setDinnerDraft] = useState<DinnerPlanDraft[]>([]);
  const [savingDraft, setSavingDraft] = useState(false);
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [preferBudget, setPreferBudget] = useState(false);
  const [usePreferences, setUsePreferences] = useState(true);
  const [draftPantry, setDraftPantry] = useState<string[]>([]);
  const [appliedPreferences, setAppliedPreferences] = useState<string[]>([]);
  const draftLock = useRef(false);
  const currentOwner = useRef(user?.id);
  currentOwner.current = user?.id;
  useEffect(() => { setDinnerDraft([]); setSavingDraft(false); setLoadingDraft(false); setPreferBudget(false); setUsePreferences(true); setDraftPantry([]); setAppliedPreferences([]); }, [user?.id]);
  const { incrementTimesCooked } = useSavedRecipes();
  const { appendItems, loading: shoppingLoading, saving: shoppingSaving, syncError: shoppingSyncError, forceSync: refreshShoppingList } = useShoppingList();
  const [skipPantryMatches, setSkipPantryMatches] = useState(false);
  const [addingGroceries, setAddingGroceries] = useState(false);
  const [lastGroceryBatch, setLastGroceryBatch] = useState('');
  const groceryLock = useRef(false);
  useEffect(() => { setSkipPantryMatches(false); setAddingGroceries(false); setLastGroceryBatch(''); }, [user?.id]);
  const { generatedRecipes } = useGeneratedRecipes();
  const { verifiedRecipes } = useVerifiedRecipes();
  const [mealToDelete, setMealToDelete] = useState<{ id: string; name: string; date: string; type: string } | null>(null);
  const [showClearDialog, setShowClearDialog] = useState(false);
  const [keepPastMeals, setKeepPastMeals] = useState(true);

  // Combine all recipe sources
  const allAvailableRecipes = useMemo(() => {
    return [...new Map([...allRecipes, ...recipeCatalog, ...generatedRecipes, ...verifiedRecipes].map(recipe => [recipe.id, recipe] as const)).values()];
  }, [allRecipes, recipeCatalog, generatedRecipes, verifiedRecipes]);

  // Map of recipe_id (TEXT) -> basic recipe info (from Supabase)
  // recipe_id can be either a UUID from recipes table or an AI recipe ID like "ai-123-abc"
  const [dbRecipesById, setDbRecipesById] = useState<Record<string, { id: string; recipe_id: string; name: string; image_url: string | null; cook_time: string | null }>>({});

  useEffect(() => {
    const fetchDbRecipes = async () => {
      if (!mealPlans || mealPlans.length === 0) return;
      const recipeIds = Array.from(new Set(mealPlans.map(m => m.recipe_id).filter(Boolean)));
      // Skip if we already have them all
      const missing = recipeIds.filter(id => !dbRecipesById[id as string]);
      if (missing.length === 0) return;

      // Separate regular recipe IDs (UUIDs) from AI recipe IDs (starting with "ai-")
      const regularRecipeIds = missing.filter(id => !id.startsWith('ai-'));
      const aiRecipeIds = missing.filter(id => id.startsWith('ai-'));

      const next: Record<string, any> = { ...dbRecipesById };

      // Fetch regular recipes from recipes table
      if (regularRecipeIds.length > 0) {
        // Try by recipe_id first (TEXT field), then by id (UUID)
        const { data: recipesByRecipeId, error: error1 } = await supabase
          .from('recipes')
          .select('id, recipe_id, name, image_url, cook_time')
          .in('recipe_id', regularRecipeIds);

        if (!error1 && recipesByRecipeId) {
          recipesByRecipeId.forEach((r) => {
            // Use recipe_id as the key (since meal_plans.recipe_id stores recipe_id TEXT)
            next[r.recipe_id] = r;
          });
        }

        // Also try by id (UUID) in case recipe_id doesn't match
        const { data: recipesById, error: error2 } = await supabase
          .from('recipes')
          .select('id, recipe_id, name, image_url, cook_time')
          .in('id', regularRecipeIds);

        if (!error2 && recipesById) {
          recipesById.forEach((r) => {
            // Use id as the key if it matches the meal plan recipe_id
            if (regularRecipeIds.includes(r.id)) {
              next[r.id] = r;
            }
            // Also use recipe_id as key
            if (r.recipe_id) {
              next[r.recipe_id] = r;
            }
          });
        }
      }

      // Fetch AI recipes from generated_recipes table
      if (aiRecipeIds.length > 0) {
        if (user) {
          const { data: aiRecipes, error: aiError } = await supabase
            .from('generated_recipes')
            .select('recipe_id, name, image_url, cook_time')
            .in('recipe_id', aiRecipeIds)
            .eq('user_id', user.id);

          if (!aiError && aiRecipes) {
            aiRecipes.forEach((r) => {
              // Use recipe_id as the key (AI recipe ID format: "ai-123-abc")
              next[r.recipe_id] = {
                id: r.recipe_id, // AI recipes don't have a separate id, use recipe_id
                recipe_id: r.recipe_id,
                name: r.name,
                image_url: r.image_url || null,
                cook_time: r.cook_time || null
              };
            });
          } else if (aiError) {
            console.error('❌ Error fetching AI recipes:', aiError);
          }
        }
      }

      setDbRecipesById(next);
    };
    fetchDbRecipes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mealPlans, user]);

  const sortedMealPlans = useMemo(() => {
    return [...mealPlans].sort((a, b) => 
      new Date(a.scheduled_date).getTime() - new Date(b.scheduled_date).getTime()
    );
  }, [mealPlans]);

  const upcomingMeals = useMemo(() => {
    const today = startOfDay(new Date());
    const nextWeek = addDays(today, 7);
    
    const filtered = sortedMealPlans.filter(meal => {
      const mealDate = startOfDay(new Date(meal.scheduled_date + 'T00:00:00'));
      const isUpcoming = mealDate >= today && mealDate < nextWeek;
      return isUpcoming;
    });
    
    return filtered;
  }, [sortedMealPlans]);

  const groceryBatch = upcomingMeals.map(meal => meal.id).sort().join('|') + (skipPantryMatches ? '|skip' : '|all');

  const handleAddToShoppingList = async () => {
    if (!user || groceryLock.current) return;
    groceryLock.current = true;
    setAddingGroceries(true);
    const owner = user.id;
    try {
      const ingredients: { item: string; amount: string; recipes: string[] }[] = [];
      let missingRecipes = 0;
      for (const meal of upcomingMeals) {
        const recipe = allAvailableRecipes.find(r => r.id === (dbRecipesById[meal.recipe_id]?.recipe_id || meal.recipe_id));
        const valid = recipe?.ingredients?.filter(ingredient => typeof ingredient.item === 'string' && ingredient.item.trim()) || [];
        if (!recipe || !valid.length) { missingRecipes++; continue; }
        for (const ingredient of valid) {
          ingredients.push({ item: ingredient.item.trim(), amount: (ingredient.amount || '') + ' ' + (ingredient.unit || ''), recipes: [recipe.name] });
        }
      }
      if (!ingredients.length) {
        toast({ title: 'No ingredients available', description: 'Recipe ingredients are still unavailable. Try again after your recipes load.' });
        return;
      }
      let itemsToAdd = ingredients.map(item => ({ ...item, amount: item.amount.trim() }));
      let filteredCount = 0;
      if (skipPantryMatches) {
        // Use this account's current pantry names. Names alone cannot verify available quantities.
        const { data, error } = await supabase.from('profiles').select('pantry_items').eq('id', owner).single();
        if (currentOwner.current !== owner) return;
        if (error || !data) {
          toast({ title: 'Pantry unavailable', description: 'Retry, or uncheck the pantry filter to include all ingredients.', variant: 'destructive' });
          return;
        }
        const pantry = (data.pantry_items || []).filter(name => typeof name === 'string' && name.trim()).map((name, index) => ({ id: String(index), name, quantity: 1, unit: 'unit', category: 'other' as const, addedDate: new Date().toISOString() }));
        const { filtered } = filterShoppingListByPantry(itemsToAdd.map((item, index) => ({ ...item, id: index, checked: false })), pantry);
        filteredCount = itemsToAdd.length - filtered.length;
        itemsToAdd = filtered.map(item => ({ item: item.item, amount: item.amount || '', recipes: item.recipes || [] }));
      }
      if (!itemsToAdd.length) {
        toast({ title: 'Ingredients match pantry names', description: 'Check your available quantities, or disable the pantry filter before adding.' });
        return;
      }
      if (currentOwner.current !== owner) return;
      if (await appendItems(itemsToAdd) && currentOwner.current === owner) {
        setLastGroceryBatch(groceryBatch);
        toast({ title: 'Groceries added', description: 'Your existing list was kept. ' + (filteredCount ? filteredCount + ' ingredient entries matched pantry names. ' : '') + (missingRecipes ? missingRecipes + ' planned meals had unavailable ingredients. ' : '') + 'Review quantities before shopping.' });
      }
    } catch (error) {
      if (currentOwner.current === owner) toast({ title: 'Groceries not added', description: 'Please check your connection and try again.', variant: 'destructive' });
    } finally {
      groceryLock.current = false;
      if (currentOwner.current === owner) setAddingGroceries(false);
    }
  };

  const handleMarkAsCooked = async (recipeId: string, mealPlanId: string) => {
    await incrementTimesCooked(recipeId);
    await deleteMealPlan(mealPlanId);
    // Page automatically refreshes when changes are made
    toast({
      title: "Success",
      description: "Marked as cooked!",
    });
  };

  const handleDeleteMeal = async () => {
    if (mealToDelete) {
      await deleteMealPlan(mealToDelete.id);
      toast({
        title: "Success",
        description: "Removed from meal plan",
      });
      setMealToDelete(null);
    }
  };

  // Export upcoming meals to ICS
  const exportCalendarICS = () => {
    if (upcomingMeals.length === 0) {
      toast({ title: 'No upcoming meals', description: 'Add meals to your plan first.' });
      return;
    }
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//QuickDish//MealPlan//EN'
    ];
    upcomingMeals.forEach(meal => {
      const db = dbRecipesById[meal.recipe_id];
      const recipe = allAvailableRecipes.find(r => r.id === (db?.recipe_id || meal.recipe_id));
      const name = (recipe?.name || db?.name || 'Meal').replace(/\r?\n/g, ' ');
      const dt = new Date(meal.scheduled_date + 'T00:00:00');
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dt.getUTCDate()).padStart(2, '0');
      const dtstamp = `${y}${m}${d}`;
      lines.push(
        'BEGIN:VEVENT',
        `UID:${meal.id}@quickdish`,
        `DTSTAMP:${dtstamp}T000000Z`,
        `DTSTART;VALUE=DATE:${dtstamp}`,
        `SUMMARY:${name} (${meal.meal_type})`,
        'END:VEVENT'
      );
    });
    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'quickdish-mealplan.ics';
    a.click();
    URL.revokeObjectURL(url);
  };

  // Print-friendly meal plan
  const printMealPlan = () => {
    const w = window.open('', '_blank');
    if (!w) return;
    const rows = sortedMealPlans.map(meal => {
      const db = dbRecipesById[meal.recipe_id];
      const recipe = allAvailableRecipes.find(r => r.id === (db?.recipe_id || meal.recipe_id));
      const name = recipe?.name || db?.name || '';
      const date = new Date(meal.scheduled_date + 'T00:00:00');
      const dateText = date.toLocaleDateString();
      const type = meal.meal_type;
      return `<tr><td>${dateText}</td><td>${type}</td><td>${name}</td></tr>`;
    }).join('');
    w.document.write(`
      <html><head><title>QuickDish Meal Plan</title>
      <style>
        @media print {
          @page {
            margin: 1in;
          }
          .back-button {
            display: none;
          }
        }
        body {
          font-family: system-ui, Segoe UI, Arial;
          margin: 0;
          padding: 40px 20px;
          padding-top: 80px;
          display: flex;
          flex-direction: column;
          align-items: center;
        }
        .back-button {
          position: fixed;
          top: 60px;
          left: 20px;
          background: #047857;
          color: white;
          border: none;
          padding: 0;
          border-radius: 50%;
          width: 48px;
          height: 48px;
          font-size: 24px;
          font-weight: 600;
          cursor: pointer;
          z-index: 1000;
          box-shadow: 0 2px 8px rgba(0,0,0,0.2);
          display: flex;
          align-items: center;
          justify-content: center;
          line-height: 1;
        }
        .back-button:hover {
          background: #065f46;
        }
        .back-button:active {
          transform: scale(0.98);
        }
        h2 {
          text-align: center;
          margin: 100px 0 30px 0;
          font-size: 24px;
          font-weight: bold;
        }
        table {
          border-collapse: collapse;
          width: 100%;
          max-width: 800px;
        }
        td, th {
          border: 1px solid #ddd;
          padding: 8px;
        }
        th {
          background: #f3f4f6;
          text-align: left;
        }
      </style>
      </head><body>
      <button class="back-button" onclick="handleBack()" aria-label="Back to App">←</button>
      <h2>QuickDish Meal Plan</h2>
      <table>
        <thead><tr><th>Date</th><th>Meal</th><th>Recipe</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <script>
        function handleBack() {
          // Navigate back to meal plan page
          try {
            if (window.opener && !window.opener.closed) {
              // If opened from parent, navigate the parent window to meal plan page
              window.opener.location.href = window.location.origin + '/saved?tab=mealplan';
              window.close();
            } else {
              // Navigate current window to saved recipes page (meal plan tab)
              window.location.href = window.location.origin + '/saved?tab=mealplan';
            }
          } catch (e) {
            // If accessing opener fails, navigate current window
            window.location.href = window.location.origin + '/saved?tab=mealplan';
          }
        }
        window.onload=() => window.print()
      </script>
      </body></html>
    `);
    w.document.close();
  };

  // Open a prefilled Google Calendar event for a single meal
  const addMealToGoogleCalendar = async (meal: { id: string; recipe_id: string; scheduled_date: string; meal_type: string }) => {
    const db = dbRecipesById[meal.recipe_id];
    const recipe = allAvailableRecipes.find(r => r.id === (db?.recipe_id || meal.recipe_id));
    const name = recipe?.name || db?.name || 'Meal';
    const origin = window.location.origin;
    const navId = recipe?.id || db?.recipe_id || '';
    const link = `${origin}/recipe/${navId}`;

    const start = new Date(meal.scheduled_date + 'T00:00:00');
    const end = new Date(start);
    end.setDate(end.getDate() + 1); // all-day event end date is exclusive

    // Generate .ics file content
    const formatICSDate = (d: Date) => {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const da = String(d.getUTCDate()).padStart(2, '0');
      return `${y}${m}${da}`;
    };

    const formatICSDateTime = (d: Date) => {
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const da = String(d.getUTCDate()).padStart(2, '0');
      const h = String(d.getUTCHours()).padStart(2, '0');
      const min = String(d.getUTCMinutes()).padStart(2, '0');
      const s = String(d.getUTCSeconds()).padStart(2, '0');
      return `${y}${m}${da}T${h}${min}${s}Z`;
    };

    const now = new Date();
    const dtstart = formatICSDate(start);
    const dtend = formatICSDate(end);
    const dtstamp = formatICSDateTime(now);
    const summary = `${name} (${meal.meal_type})`.replace(/,/g, '\\,').replace(/;/g, '\\;');
    const description = `Planned via QuickDish\\n${link}`.replace(/,/g, '\\,').replace(/;/g, '\\;');

    const icsContent = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//QuickDish//MealPlan//EN',
      'BEGIN:VEVENT',
      `UID:${meal.id}@quickdish`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${dtstart}`,
      `DTEND;VALUE=DATE:${dtend}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${description}`,
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    // Use Google Calendar URL - opens directly in calendar app on mobile
    const formatGoogleCalendarDate = (date: Date) => {
      return date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
    };

    const startStr = formatGoogleCalendarDate(start);
    const endStr = formatGoogleCalendarDate(end);
    const googleCalendarUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(summary)}&dates=${startStr}/${endStr}&details=${encodeURIComponent(description)}&location=${encodeURIComponent(link)}`;

    try {
      // Open Google Calendar URL - on mobile this will open in the native calendar app
      window.open(googleCalendarUrl, '_blank');
      
      toast({
        title: "Opening calendar",
        description: "Add the event to your calendar",
      });
    } catch (error) {
      console.error('Error opening calendar:', error);
      toast({
        title: "Error",
        description: "Failed to open calendar. Please try again.",
        variant: "destructive",
      });
    }
  };

  const handleClearAll = async () => {
    await clearAllMealPlans(keepPastMeals);
    // Page automatically refreshes when changes are made
    toast({
      title: "Success",
      description: "Meal plan cleared",
    });
    setShowClearDialog(false);
    setKeepPastMeals(true);
  };

  const formatDate = (dateString: string) => {
    // Force local timezone by appending time component
    const date = new Date(dateString + 'T00:00:00');
    if (isToday(date)) return `Today - ${format(date, 'MMM d')}`;
    if (isTomorrow(date)) return `Tomorrow - ${format(date, 'MMM d')}`;
    return format(date, 'EEEE - MMM d');
  };

  const getMealTypeColor = (type: string) => {
    const colors = {
      breakfast: 'bg-emerald-700/20 text-emerald-700',
      lunch: 'bg-emerald-700/20 text-emerald-700',
      dinner: 'bg-emerald-700/20 text-emerald-700',
      snack: 'bg-emerald-700/20 text-emerald-700',
    };
    return colors[type as keyof typeof colors] || 'bg-emerald-700/20 text-emerald-700';
  };

  // Reload meal plan whenever we navigate back to this page
  useEffect(() => {
    refreshMealPlans();
  }, [location.pathname, refreshMealPlans]);

  const makeDinnerDraft = async () => {
    if (!user || draftLock.current) return;
    const owner = user.id;
    draftLock.current = true;
    setLoadingDraft(true);
    try {
      let pantry: string[] = [];
      let dietaryPreferences: string[] = [];
      if (preferBudget || usePreferences) {
        const { data, error } = await supabase.from('profiles').select('pantry_items, dietary_preferences').eq('id', owner).single();
        if (error || !data) throw new Error('Profile unavailable');
        if (preferBudget) pantry = (data.pantry_items || []).filter(name => typeof name === 'string' && name.trim());
        if (usePreferences) dietaryPreferences = (data.dietary_preferences || []).filter(name => typeof name === 'string' && name.trim());
      }
      if (currentOwner.current !== owner) return;
      const suggested = suggestDinnerWeek(recipeCatalog, mealPlans, new Date(), Math.random, { preferBudget, pantry, dietaryPreferences });
      setDraftPantry(pantry);
      setAppliedPreferences(dietaryPreferences);
      setDinnerDraft(suggested);
      if (!suggested.length) toast({ title: 'No new dinners to suggest', description: dietaryPreferences.length ? 'No open dates or recipes matching every saved dietary label. You can update your preferences or turn off label matching.' : 'Your next seven days may already be filled, or the catalog has no eligible recipes.' });
    } catch {
      if (currentOwner.current === owner) toast({ title: 'Unable to prepare suggestions', description: 'Please retry. Your existing meals and previous suggestions are unchanged.', variant: 'destructive' });
    } finally {
      draftLock.current = false;
      if (currentOwner.current === owner) setLoadingDraft(false);
    }
  };

  const saveDinnerDraft = async () => {
    if (!user || draftLock.current || !dinnerDraft.length) return;
    const owner = user.id;
    draftLock.current = true;
    setSavingDraft(true);
    const remaining: DinnerPlanDraft[] = [];
    let added = 0;
    let skipped = 0;
    try {
      const occupied = new Set(mealPlans.filter(meal => meal.meal_type?.toLowerCase() === 'dinner').map(meal => meal.scheduled_date));
      for (const entry of dinnerDraft) {
        if (currentOwner.current !== owner) break;
        if (occupied.has(entry.date)) { skipped++; continue; }
        if (entry.date < format(new Date(), 'yyyy-MM-dd')) { skipped++; continue; }
        try {
          const success = await addMealPlan(entry.recipe.id, entry.date, 'dinner');
          if (success) { added++; occupied.add(entry.date); }
          else remaining.push(entry);
        } catch {
          remaining.push(entry);
        }
      }
      if (currentOwner.current === owner) {
        setDinnerDraft(remaining);
        await refreshMealPlans();
        toast({ title: added ? 'Dinner plan updated' : 'No new dinners added', description: added + ' added' + (skipped ? ', ' + skipped + ' skipped (existing or past date)' : '') + (remaining.length ? ', ' + remaining.length + ' not confirmed; review and retry.' : '.') });
      }
    } finally {
      draftLock.current = false;
      if (currentOwner.current === owner) setSavingDraft(false);
    }
  };

  const weeklyPlanner = (
    <Card className="border-emerald-200 bg-gradient-to-br from-emerald-50 to-white text-left">
      <CardContent className="p-4 sm:p-5">
        <h3 className="font-bold text-lg flex items-center gap-2"><Calendar className="w-5 h-5 text-emerald-700"/> Plan the next 7 dinners</h3>
        <p className="text-sm text-muted-foreground mt-1">Get recipe suggestions for open dinner dates. Review before adding. Existing meals stay unchanged.</p>
        <div className="mt-3 space-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-emerald-700 w-4 h-4" checked={preferBudget} disabled={loadingDraft || savingDraft} onChange={event => { setPreferBudget(event.target.checked); setDinnerDraft([]); }} />Budget-friendly: use pantry and reuse ingredients</label>
          {preferBudget && <p className="text-xs text-muted-foreground ml-6">Prioritizes fewer new ingredient names, not live prices. Check available amounts.</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-emerald-700 w-4 h-4" checked={usePreferences} disabled={loadingDraft || savingDraft} onChange={event => { setUsePreferences(event.target.checked); setDinnerDraft([]); }} />Match saved dietary preferences</label>
          {usePreferences && <p className="text-xs text-muted-foreground ml-6">Matches recipe labels only. Always verify ingredients and cross-contact for allergies.</p>}
        </div>
        <Button type="button" variant="outline" onClick={makeDinnerDraft} disabled={savingDraft || loadingDraft || dinnerCatalogLoading} className="mt-3">{dinnerCatalogLoading ? 'Loading recipes…' : loadingDraft ? 'Preparing suggestions…' : dinnerDraft.length ? 'Try different recipes' : 'Suggest dinners'}</Button>
        {dinnerDraft.length > 0 && (
          <div className="mt-4 space-y-3">
            {preferBudget && <p className="text-sm text-emerald-800 font-medium">{missingDinnerIngredients(dinnerDraft.map(entry => entry.recipe), draftPantry).length} distinct ingredient names not matched in your saved pantry. Check quantities before shopping.</p>}
            {usePreferences && <p className="text-xs text-muted-foreground">{appliedPreferences.length ? 'Matched labels: ' + appliedPreferences.join(', ') : 'No dietary preferences saved yet.'}</p>}
            <ul className="rounded-xl border border-emerald-100 bg-white divide-y divide-emerald-100">
              {dinnerDraft.map(entry => <li key={entry.date} className="p-3 flex items-center gap-3"><span className="text-xs font-semibold text-emerald-800 shrink-0">{format(new Date(entry.date + 'T00:00:00'), 'EEE, MMM d')}</span><span className="text-sm font-medium flex-1">{entry.recipe.name}</span><button type="button" aria-label={'Remove ' + entry.recipe.name + ' from proposal'} disabled={savingDraft || loadingDraft} onClick={() => setDinnerDraft(draft => draft.filter(item => item.date !== entry.date))} className="text-muted-foreground p-1"><Trash2 className="w-4 h-4"/></button></li>)}
            </ul>
            <p className="text-xs text-muted-foreground">Review ingredients and dietary needs before confirming.</p>
            <div className="flex flex-wrap gap-2"><Button type="button" onClick={saveDinnerDraft} disabled={savingDraft || loadingDraft}>{savingDraft ? 'Saving meals…' : 'Add ' + dinnerDraft.length + ' dinners'}</Button><Button type="button" variant="ghost" disabled={savingDraft || loadingDraft} onClick={() => setDinnerDraft([])}>Cancel suggestions</Button></div>
          </div>
        )}
      </CardContent>
    </Card>
  );

  // Show loading screen while data is being fetched
  if (mealPlansLoading) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-emerald-50 via-white to-emerald-50 flex items-center justify-center">
        <div className="text-center">
          <div className="text-4xl mb-4">📅</div>
          <div className="text-lg font-semibold text-gray-700">Loading meal plan...</div>
        </div>
      </div>
    );
  }

  if (sortedMealPlans.length === 0) {
    return (
      <div className="space-y-6 px-4 py-6">
        {weeklyPlanner}
        <div className="flex flex-col items-center justify-center py-8 text-center">
        <Calendar className="w-16 h-16 text-muted-foreground mb-4" />
        <h3 className="text-xl font-semibold mb-2">No meals planned yet</h3>
        <p className="text-muted-foreground mb-6">Browse recipes and add them to your meal plan</p>
        <Button onClick={() => navigate('/generate')} className="bg-primary hover:bg-primary/90">
          Browse Recipes
        </Button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6 pb-24">
        {weeklyPlanner}
        {upcomingMeals.length > 0 && (
          <Card className="border-primary/20">
            <CardContent className="p-4">
              <div className="mb-3">
                <h3 className="font-semibold">This Week's Meals</h3>
                <p className="text-sm text-muted-foreground">{upcomingMeals.length} meals planned</p>
              </div>
              <label className="flex items-center gap-2 mb-3 text-sm text-muted-foreground">
                <input type="checkbox" checked={skipPantryMatches} onChange={event => setSkipPantryMatches(event.target.checked)} disabled={addingGroceries} />
                Skip pantry name matches (check quantities)
              </label>
              {shoppingSyncError && <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-destructive" role="status">Shopping list needs to reconnect. <Button variant="outline" size="sm" onClick={() => refreshShoppingList()} disabled={shoppingLoading || shoppingSaving}>Retry sync</Button></div>}
              {lastGroceryBatch === groceryBatch && <p className="mb-2 text-sm text-muted-foreground" role="status">This plan was added. Adding again increases quantities.</p>}
              <div className="flex gap-2 flex-wrap">
                <Button 
                  onClick={handleAddToShoppingList} 
                  className="flex-1 bg-primary hover:bg-primary/90"
                  size="sm"
                  disabled={!user || shoppingLoading || shoppingSaving || addingGroceries || dinnerCatalogLoading || Boolean(shoppingSyncError)}
                >
                  {addingGroceries ? (
                    <>
                      <div className="w-4 h-4 mr-2 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Adding groceries...
                    </>
                  ) : (
                    <>
                      <ShoppingCart className="w-4 h-4 mr-2" />
                      {lastGroceryBatch === groceryBatch ? 'Add groceries again' : 'Add to Shopping List'}
                    </>
                  )}
                </Button>
                <Button 
                  variant="outline" 
                  size="sm"
                  onClick={() => printMealPlan()}
                  className="flex-1 sm:flex-none"
                >
                  Print Plan
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1 sm:flex-none text-destructive border-destructive hover:bg-destructive hover:text-destructive-foreground"
                  onClick={() => setShowClearDialog(true)}
                >
                  Clear All
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

      <div className="space-y-3">
        {sortedMealPlans.map(meal => {
          // Try local/static sources first, otherwise fall back to DB recipe by UUID
          const db = dbRecipesById[meal.recipe_id];
          const recipe = allAvailableRecipes.find(r => r.id === (db?.recipe_id || meal.recipe_id));
          const displayName = recipe?.name || db?.name;
          const displayImage = recipe?.image || db?.image_url || undefined;
          const cookTime = recipe?.cookTime || db?.cook_time || '';
          const navigateId = recipe?.id || db?.recipe_id; // use external id for routing
          if (!displayName || !navigateId) return null;

          // Use startOfDay for proper local timezone comparison
          const mealDate = startOfDay(new Date(meal.scheduled_date + 'T00:00:00'));
          const today = startOfDay(new Date());
          const isPastMeal = mealDate < today;

          return (
            <Card 
              key={meal.id} 
              className={`relative border-0 cursor-pointer transition-opacity ${isPastMeal ? 'opacity-60' : ''}`}
              onClick={() => {
                const recipeToNavigate = recipe || db;
                if (recipeToNavigate && navigateId) {
                  navigate(`/recipe/${navigateId}`, {
                    state: { recipe: recipeToNavigate }
                  });
                }
              }}
            >
              <CardContent className="p-4">
                <div className="flex gap-4">
                  <div className="relative w-24 h-24 flex-shrink-0">
                    <img 
                      src={displayImage || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect fill="%23f3f4f6" width="96" height="96"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="%239ca3af" font-size="12" font-family="system-ui">AI Recipe</text></svg>'} 
                      alt={displayName}
                      className="w-full h-full object-cover rounded-lg"
                      loading="eager"
                      {...({ fetchpriority: "high" } as any)}
                      decoding="sync"
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        const target = e.target as HTMLImageElement;
                        target.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect fill="%23f3f4f6" width="96" height="96"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="%239ca3af" font-size="12" font-family="system-ui">AI Recipe</text></svg>';
                      }}
                    />
                    {(recipe?.isAiGenerated || meal.recipe_id?.startsWith('ai-')) && (
                      <div className="absolute top-1 left-1 bg-purple-500 text-white text-xs px-1.5 py-0.5 rounded-full flex items-center gap-1 shadow-md">
                        <span>🤖</span>
                        <span>AI</span>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0 pr-10">
                    <p className="text-sm text-muted-foreground mb-1">{formatDate(meal.scheduled_date)}</p>
                    <h3 className="font-semibold mb-2 line-clamp-1">{displayName}</h3>
                    <div className="flex items-center gap-2 mb-2">
                      <Badge className={getMealTypeColor(meal.meal_type)}>
                        <ChefHat className="w-3 h-3 mr-1" />
                        {meal.meal_type.charAt(0).toUpperCase() + meal.meal_type.slice(1)}
                      </Badge>
                      <span className="text-sm text-muted-foreground flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {cookTime}
                      </span>
                    </div>
                    {isPastMeal ? (
                      <Button
                        size="sm"
                        variant="link"
                        className="p-0 h-auto text-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleMarkAsCooked(navigateId, meal.id);
                        }}
                      >
                        Mark as Cooked
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="link"
                        className="p-0 h-auto text-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          addMealToGoogleCalendar(meal);
                        }}
                      >
                        <Calendar className="w-3 h-3 mr-1" />
                        Add to Google Calendar
                      </Button>
                    )}
                  </div>
                  {!isPastMeal && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="absolute top-4 right-4 text-destructive hover:text-destructive hover:bg-destructive/10 h-8 w-8 p-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        setMealToDelete({
                          id: meal.id,
                          name: recipe.name,
                          date: formatDate(meal.scheduled_date),
                          type: meal.meal_type
                        });
                      }}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      </div>

      {/* Individual Meal Delete Confirmation */}
      <AlertDialog 
        open={!!mealToDelete} 
        onOpenChange={(open) => {
          if (!open) setMealToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove from meal plan?</AlertDialogTitle>
            <AlertDialogDescription>
              {mealToDelete && (
                <>Remove <strong>{mealToDelete.name}</strong> from {mealToDelete.date} ({mealToDelete.type})?</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setMealToDelete(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteMeal}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Clear All Meals Confirmation */}
      <AlertDialog 
        open={showClearDialog} 
        onOpenChange={(open) => {
          if (!open) {
            setShowClearDialog(false);
            setKeepPastMeals(true);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear your entire meal plan?</AlertDialogTitle>
            <AlertDialogDescription className="space-y-4">
              <p>This will remove all planned meals. This can't be undone.</p>
              <div className="flex items-center space-x-2">
                <Checkbox 
                  id="keep-past" 
                  checked={keepPastMeals}
                  onCheckedChange={(checked) => setKeepPastMeals(checked as boolean)}
                />
                <Label htmlFor="keep-past" className="text-sm font-normal cursor-pointer">
                  Keep past meals (only clear future meals)
                </Label>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => {
              setShowClearDialog(false);
              setKeepPastMeals(true);
            }}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleClearAll}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Clear All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

