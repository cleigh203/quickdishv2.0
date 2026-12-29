import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { handleSupabaseError, retryOperation } from '@/utils/errorHandling';

interface SavedRecipe {
  id: string;
  recipe_id: string;
  notes: string | null;
  rating: number | null;
  times_cooked: number;
  saved_at: string;
}

const EMPTY_SAVED_RECIPES: SavedRecipe[] = [];

export const useSavedRecipes = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [savedRecipeState, setSavedRecipes] = useState<SavedRecipe[]>([]);
  const userId = user?.id ?? null;
  const activeUserRef = useRef<string | null>(userId);
  activeUserRef.current = userId;
  const generationRef = useRef(0);
  const [savedOwner, setSavedOwner] = useState<string | null>(null);
  const savedRecipes = userId && savedOwner === userId ? savedRecipeState : EMPTY_SAVED_RECIPES;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchInProgressRef = useState({ current: false })[0];
  const saveInProgressRef = useState<{ current: Set<string> }>({ current: new Set() })[0];
  const debounceTimerRef = useState<{ current: NodeJS.Timeout | null }>({ current: null })[0];


  // Reset account-scoped state on every identity change; never reuse a guest's
  // initial fetch flag or display results from a previous account.
  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setSavedRecipes([]);
    setSavedOwner(userId);
    setError(null);
    fetchInProgressRef.current = false;
    saveInProgressRef.current.clear();
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

    if (!userId) {
      setLoading(false);
      return;
    }

    void fetchSavedRecipes();
    const channel = supabase.channel(`saved-recipes-changes-${userId}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'saved_recipes', filter: `user_id=eq.${userId}`
      }, () => {
        if (activeUserRef.current !== userId || generationRef.current !== generation) return;
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = setTimeout(() => {
          if (!fetchInProgressRef.current && saveInProgressRef.current.size === 0) void fetchSavedRecipes();
        }, 500);
      }).subscribe();

    return () => {
      generationRef.current += 1;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  const loadFromLocalStorage = () => {
    // COMMENTED OUT: No localStorage recipe storage - only database for logged-in users
    /*
    try {
      const saved = localStorage.getItem('favorites');
      const favoriteIds: string[] = saved ? JSON.parse(saved) : [];
      const recipes: SavedRecipe[] = favoriteIds.map(id => ({
        id: `local-${id}`,
        recipe_id: id,
        notes: null,
        rating: null,
        times_cooked: 0,
        saved_at: new Date().toISOString(),
      }));
      setSavedRecipes(recipes);
    } catch (error) {
      console.error('Failed to load from localStorage:', error);
      setSavedRecipes([]);
    }
    */
    setSavedRecipes([]);
  };

  const fetchSavedRecipes = async () => {
    if (!user || activeUserRef.current !== user.id || fetchInProgressRef.current) return;
    const accountId = user.id;
    const generation = generationRef.current;
    const isCurrent = () => activeUserRef.current === accountId && generationRef.current === generation;

    try {
      fetchInProgressRef.current = true;
      setLoading(true);
      setError(null);
      
      // Longer timeout - 10 seconds (only for genuine issues)
      const timeoutPromise = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Request timed out')), 10000)
      );

      const fetchPromise = retryOperation(async () => {
        const rows: SavedRecipe[] = [];
        const pageSize = 200;
        for (let offset = 0; ; offset += pageSize) {
          const result = await supabase.from('saved_recipes')
            .select('id, recipe_id, notes, rating, times_cooked, saved_at')
            .eq('user_id', accountId)
            .order('saved_at', { ascending: false }).order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
          if (result.error) throw result.error;
          if (!isCurrent()) return [];
          const page = (result.data || []) as SavedRecipe[];
          rows.push(...page);
          if (page.length < pageSize) return rows;
        }
      }, 2, 1000);

      const data = await Promise.race([fetchPromise, timeoutPromise]) as SavedRecipe[];
      if (!isCurrent()) return;

      // COMMENTED OUT: No localStorage merging - only database storage
      // Merge with any locally saved favorites (acts as a fallback if DB insert fails)
      const merged: SavedRecipe[] = data || [];
      /*
      try {
        const local = localStorage.getItem('favorites');
        const localIds: string[] = local ? JSON.parse(local) : [];
        const localEntries: SavedRecipe[] = localIds.map(id => ({
          id: `local-${id}`,
          recipe_id: id,
          notes: null,
          rating: null,
          times_cooked: 0,
          saved_at: new Date().toISOString(),
        }));
        const seen = new Set(merged.map(r => r.recipe_id));
        for (const entry of localEntries) {
          if (!seen.has(entry.recipe_id)) {
            merged.push(entry);
            seen.add(entry.recipe_id);
          }
        }
      } catch {}
      */

      setSavedRecipes(merged);
      setError(null); // Clear any previous errors on success
    } catch (err: any) {
      if (!isCurrent()) return;
      console.error('Error fetching saved recipes:', err);
      
      if (err.message === 'Request timed out') {
        setError('Saved recipes could not load. Please refresh to try again.');
      } else {
        const errorInfo = handleSupabaseError(err);
        setError(errorInfo.description);
      }
    } finally {
      if (isCurrent()) {
        setLoading(false);
        fetchInProgressRef.current = false;
      }
    }
  };

  const saveRecipe = async (recipeId: string) => {
    if (!user) {
      toast({
        title: "Sign in required",
        description: "Please sign in to save recipes",
        variant: "destructive",
      });
      return { success: false, message: 'Authentication required' };
    }

    const accountId = user.id;
    const generation = generationRef.current;
    const isCurrent = () => activeUserRef.current === accountId && generationRef.current === generation;
    if (!isCurrent()) return { success: false, message: 'Account changed' };

    // Prevent duplicate save attempts
    if (saveInProgressRef.current.has(recipeId)) {
      return { success: false, message: 'Save in progress' };
    }

    try {
      // Check if already saved
      const existing = savedRecipes.find(r => r.recipe_id === recipeId);
      if (existing) {
        toast({
          title: "Already saved",
          description: "This recipe is already in your favorites",
        });
        return { success: false, message: 'Already saved' };
      }

      saveInProgressRef.current.add(recipeId);

      // Ensure user profile exists before saving (fixes foreign key constraint error)
      try {
        const { data: existingProfile, error: profileError } = await supabase
          .from('profiles')
          .select('id')
          .eq('id', user.id)
          .single();

        if (profileError && (profileError.code === 'PGRST116' || profileError.message?.includes('No rows returned'))) {
          // Profile doesn't exist - create it
          const { error: createError } = await supabase
            .from('profiles')
            .insert({
              id: user.id,
              display_name: user.email?.split('@')[0] || null,
              pantry_items: [],
              has_completed_onboarding: false,
            });

          if (createError && createError.code !== '23505') {
            // Ignore duplicate key errors (race condition)
            throw createError;
          }
        }
      } catch (profileErr: any) {
        // Log but don't fail - profile might be created by trigger
        if (import.meta.env.DEV) {
          console.log('Profile check/creation:', profileErr);
        }
      }

      if (!isCurrent()) return { success: false, message: 'Account changed' };

      // Optimistically update local state immediately
      const newRecipe: SavedRecipe = {
        id: `temp-${recipeId}`,
        recipe_id: recipeId,
        notes: null,
        rating: null,
        times_cooked: 0,
        saved_at: new Date().toISOString(),
      };
      setSavedRecipes(prev => [newRecipe, ...prev]);

      // Add 8-second timeout for insert
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Save timed out')), 8000)
      );

      const insertPromise = retryOperation(async () => {
        const result = await supabase
          .from('saved_recipes')
          .insert({
            user_id: user.id,
            recipe_id: recipeId,
          });
        
        if (result.error) throw result.error;
        return result;
      });

      await Promise.race([insertPromise, timeoutPromise]);
      if (isCurrent()) {
        toast({ title: "Saved!", description: "Recipe added to favorites" });
        void fetchSavedRecipes();
      }

      // COMMENTED OUT: No localStorage mirroring - only database storage
      // Mirror to localStorage as a safety net (does not affect server truth)
      /*
      try {
        const saved = localStorage.getItem('favorites');
        const favorites: string[] = saved ? JSON.parse(saved) : [];
        if (!favorites.includes(recipeId)) {
          favorites.push(recipeId);
          localStorage.setItem('favorites', JSON.stringify(favorites));
        }
      } catch {}
      */

      // Realtime subscription will update with actual DB data
      
      return { success: true };
    } catch (error: any) {
      if (!isCurrent()) return { success: false, message: 'Account changed' };
      console.error('Failed to save recipe:', error);
      
      // Rollback optimistic update on error
      setSavedRecipes(prev => prev.filter(r => r.recipe_id !== recipeId));
      
      // Always tell the user when a save could not be confirmed.
      if (error.message === 'Save timed out') {
        toast({ title: 'Save not confirmed', description: 'Refresh your saved recipes before trying again.', variant: 'destructive' });
        void fetchSavedRecipes();
      } else {
        // Show more specific error messages
        let errorMessage = "Try again?";
        if (error.code === '23505') {
          // Unique constraint violation - already saved
          errorMessage = "This recipe is already in your favorites";
        } else if (error.code === '23503') {
          // Foreign key constraint - profile doesn't exist
          errorMessage = "Please refresh the page and try again";
        } else if (error.code === '42501') {
          // Permission denied (RLS)
          errorMessage = "Permission denied. Please refresh and try again.";
        } else if (error.message) {
          errorMessage = error.message;
        }
        
        toast({
          title: "Couldn't save recipe",
          description: errorMessage,
          variant: "destructive",
        });
      }
      return { success: false, message: error.message || 'Failed to save' };
    } finally {
      if (isCurrent()) saveInProgressRef.current.delete(recipeId);
    }
  };

  const unsaveRecipe = async (recipeId: string) => {
    if (!user) {
      // COMMENTED OUT: No localStorage for guests - require authentication
      // Guest mode - use localStorage
      /*
      try {
        const saved = localStorage.getItem('favorites');
        const favorites: string[] = saved ? JSON.parse(saved) : [];
        const updated = favorites.filter(id => id !== recipeId);
        localStorage.setItem('favorites', JSON.stringify(updated));
        loadFromLocalStorage();
        return { success: true };
      } catch (error) {
        console.error('Failed to remove from localStorage:', error);
        return { success: false, message: 'Failed to remove' };
      }
      */
      return { success: false, message: 'Authentication required' };
    }

    const accountId = user.id;
    const generation = generationRef.current;
    const isCurrent = () => activeUserRef.current === accountId && generationRef.current === generation;
    if (!isCurrent()) return { success: false, message: 'Account changed' };

    // Prevent duplicate unsave attempts
    if (saveInProgressRef.current.has(recipeId)) {
      return { success: false, message: 'Operation in progress' };
    }

    // Store previous state for rollback
    const previousRecipe = savedRecipes.find(r => r.recipe_id === recipeId);
    // COMMENTED OUT: No localStorage rollback - only database storage
    // Store previous localStorage for rollback (logged-in users mirror favorites for resilience)
    /*
    const previousLocalFavorites = (() => {
      try {
        const saved = localStorage.getItem('favorites');
        return saved ? JSON.parse(saved) as string[] : [];
      } catch {
        return [] as string[];
      }
    })();
    */

    try {
      saveInProgressRef.current.add(recipeId);

      // Optimistically remove from local state immediately
      setSavedRecipes(prev => prev.filter(r => r.recipe_id !== recipeId));

      // COMMENTED OUT: No localStorage mirroring - only database storage
      // Also remove from localStorage mirror immediately so it isn't merged back on refetch
      /*
      try {
        const saved = localStorage.getItem('favorites');
        const favorites: string[] = saved ? JSON.parse(saved) : [];
        const updated = favorites.filter(id => id !== recipeId);
        localStorage.setItem('favorites', JSON.stringify(updated));
      } catch {}
      */

      // Add 8-second timeout for delete
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Delete timed out')), 8000)
      );

      const deletePromise = retryOperation(async () => {
        const result = await supabase
          .from('saved_recipes')
          .delete()
          .eq('user_id', user.id)
          .eq('recipe_id', recipeId);
        
        if (result.error) throw result.error;
        return result;
      });

      await Promise.race([deletePromise, timeoutPromise]);
      if (isCurrent()) {
        toast({ title: "Removed", description: "Recipe removed from favorites" });
        void fetchSavedRecipes();
      }

      // Realtime subscription will confirm the deletion
      
      return { success: true };
    } catch (err: any) {
      if (!isCurrent()) return { success: false, message: 'Account changed' };
      console.error('Error removing recipe:', err);
      
      // Rollback optimistic update on error
      setSavedRecipes(prev => previousRecipe && !prev.some(r => r.recipe_id === previousRecipe.recipe_id) ? [previousRecipe, ...prev] : prev);
      // COMMENTED OUT: No localStorage rollback - only database storage
      // Rollback localStorage mirror if we changed it
      /*
      try {
        localStorage.setItem('favorites', JSON.stringify(previousLocalFavorites));
      } catch {}
      */
      
      const errorInfo = handleSupabaseError(err);
      if (err.message === 'Delete timed out') {
        toast({ title: 'Removal not confirmed', description: 'Refresh your saved recipes before trying again.', variant: 'destructive' });
        void fetchSavedRecipes();
      } else {
        toast({
          title: errorInfo.title,
          description: errorInfo.description,
          variant: "destructive",
        });
      }
      return { success: false, message: errorInfo.description };
    } finally {
      if (isCurrent()) saveInProgressRef.current.delete(recipeId);
    }
  };

  const isSaved = (recipeId: string): boolean => {
    return savedRecipes.some(r => r.recipe_id === recipeId);
  };

  const updateRecipeNotes = async (recipeId: string, notes: string) => {
    if (!user) {
      toast({
        title: "Sign in required",
        description: "Please sign in to save notes",
        variant: "destructive",
      });
      return { success: false, message: 'Must be logged in' };
    }

    try {
      const { error } = await retryOperation(async () => {
        const result = await supabase
          .from('saved_recipes')
          .update({ notes })
          .eq('user_id', user.id)
          .eq('recipe_id', recipeId);
        
        if (result.error) throw result.error;
        return result;
      });

      if (error) throw error;

      await fetchSavedRecipes();
      return { success: true };
    } catch (err: any) {
      console.error('Error updating notes:', err);
      const errorInfo = handleSupabaseError(err);
      return { success: false, message: errorInfo.description };
    }
  };

  const updateRecipeRating = async (recipeId: string, rating: number) => {
    if (!user) return { success: false, message: 'Must be logged in' };

    try {
      const { error } = await supabase
        .from('saved_recipes')
        .update({ rating })
        .eq('user_id', user.id)
        .eq('recipe_id', recipeId);

      if (error) throw error;

      await fetchSavedRecipes();
      return { success: true };
    } catch (err: any) {
      console.error('Error updating rating:', err);
      return { success: false, message: err.message };
    }
  };

  const incrementTimesCooked = async (recipeId: string) => {
    if (!user) return { success: false, message: 'Must be logged in' };

    try {
      const saved = savedRecipes.find(r => r.recipe_id === recipeId);
      if (!saved) return { success: false, message: 'Recipe not saved' };

      const { error } = await supabase
        .from('saved_recipes')
        .update({ times_cooked: (saved.times_cooked || 0) + 1 })
        .eq('user_id', user.id)
        .eq('recipe_id', recipeId);

      if (error) throw error;

      await fetchSavedRecipes();
      return { success: true };
    } catch (err: any) {
      console.error('Error incrementing times cooked:', err);
      return { success: false, message: err.message };
    }
  };

  return {
    savedRecipes,
    loading,
    error,
    saveRecipe,
    unsaveRecipe,
    isSaved,
    updateRecipeNotes,
    updateRecipeRating,
    incrementTimesCooked,
    refetch: fetchSavedRecipes,
  };
};
