import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

interface RatingData {
  averageRating: number;
  totalRatings: number;
}
const empty: RatingData = { averageRating: 0, totalRatings: 0 };

export const useRecipeRating = (recipeId: string) => {
  const { user } = useAuth();
  const owner = user?.id ?? null;
  const scopeRef = useRef({ recipeId, owner });
  if (scopeRef.current.recipeId !== recipeId || scopeRef.current.owner !== owner) scopeRef.current = { recipeId, owner };
  const scope = scopeRef.current;
  const [state, setState] = useState({ scope, data: empty, loading: true });
  const requestRef = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const fetchRatings = useCallback(async () => {
    if (!mounted.current || scopeRef.current !== scope) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setState({ scope, data: empty, loading: true });
    const current = () => mounted.current && scopeRef.current === scope && requestRef.current === controller && !controller.signal.aborted;
    try {
      const { data, error } = await supabase.from('recipe_ratings').select('rating').eq('recipe_id', recipeId).abortSignal(controller.signal);
      if (error) throw error;
      const ratings = (data || []).map(r => r.rating).filter(r => Number.isFinite(r) && r >= 1 && r <= 5);
      const result = ratings.length ? { averageRating: Math.round((ratings.reduce((sum, r) => sum + r, 0) / ratings.length) * 10) / 10, totalRatings: ratings.length } : empty;
      if (current()) setState({ scope, data: result, loading: false });
    } catch {
      if (current()) setState({ scope, data: empty, loading: false });
    }
  }, [recipeId, scope]);
  useEffect(() => {
    mounted.current = true;
    void fetchRatings();
    return () => { mounted.current = false; requestRef.current?.abort(); };
  }, [fetchRatings]);
  return { ...(state.scope === scope ? state.data : empty), isLoading: state.scope !== scope || state.loading, refetch: fetchRatings };
};
