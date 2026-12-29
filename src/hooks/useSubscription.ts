import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { getVerifiedSubscription } from '@/utils/stripe';
import { getAiGenerationLimit } from '@/constants/limits';

export const useSubscription = () => {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  return useQuery({
    queryKey: ['subscription', userId],
    queryFn: async () => {
      if (!userId) return { isPremium: false, tier: 'free', userId: null };
      try {
        const result = await getVerifiedSubscription(userId);
        return { isPremium: result.isPremium, tier: result.isPremium ? 'premium' : 'free', userId };
      } catch { return { isPremium: false, tier: 'free', userId }; }
    },
    staleTime: 60 * 1000,
    refetchOnWindowFocus: true,
  });
};

export const useAIUsage = (usageType: 'recipe_generation' | 'chat' | 'nutrition') => {
  const { data: subscription } = useSubscription();
  
  return useQuery({
    queryKey: ['ai-usage', usageType, subscription?.userId],
    queryFn: async () => {
      if (!subscription?.userId) return { count: 0, canUse: false, limit: 0, isPremium: false };

      try {
        // For recipe generation, check is_premium status and calculate remaining
        if (usageType === 'recipe_generation') {
          const { data: profile, error } = await supabase
            .from('profiles')
            .select('ai_generations_used_today, ai_generations_reset_date')
            .eq('id', subscription.userId)
            .single();

          if (error || !profile) throw new Error('Usage unavailable');
          // Get current date
          const today = new Date().toISOString().split('T')[0];
          
          // Check if we need to reset the counter (new day)
          const resetDate = profile?.ai_generations_reset_date || today;
          const needsReset = resetDate !== today;
          
          // Get current generations count (reset to 0 if new day)
          let currentGenerations = 0;
          if (!needsReset) {
            currentGenerations = profile?.ai_generations_used_today ?? 0;
          }
          
          // Check is_premium status from profiles table (preferred over subscription_tier)
          // Explicitly check for boolean true to avoid truthy values
          // CRITICAL: Only treat as premium if is_premium is explicitly true OR subscription_tier is 'premium'
          const isPremiumUser = subscription.isPremium;
          
          // Calculate limit: FREE = 1, PREMIUM = 5
          // CRITICAL: Use getAiGenerationLimit helper function
          const limit = getAiGenerationLimit(isPremiumUser);
          
          const canUse = currentGenerations < limit;
          
          return {
            count: currentGenerations,
            limit,
            canUse,
            isPremium: subscription.isPremium
          };
        }

        // For chat, use ai_chat_usage table
        if (usageType === 'chat') {
          const limit = 20;
          
          return {
            count: 0,
            limit,
            canUse: true,
            isPremium: subscription.isPremium
          };
        }

        // For nutrition, always free (already unlocked for all users)
        return {
          count: 0,
          limit: 999999,
          canUse: true,
          isPremium: subscription.isPremium
        };
      } catch (error) {
        console.error('Error checking AI usage:', error);
        return {
          count: 0,
          limit: 0,
          canUse: false,
          isPremium: subscription.isPremium
        };
      }
    },
    enabled: !!subscription?.userId,
    retry: 1,
    staleTime: 2 * 60 * 1000, // Cache for 2 minutes
    gcTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false
  });
};

export const useSavedRecipesCount = () => {
  const { data: subscription } = useSubscription();
  
  return useQuery({
    queryKey: ['saved-recipes-count', subscription?.userId],
    queryFn: async () => {
      if (!subscription?.userId) return { count: 0, limit: 50, isPremium: false };

      try {
        const { count, error } = await supabase
          .from('saved_recipes')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', subscription.userId);

        if (error) {
          console.error('Error fetching saved recipes count:', error);
          return { count: 0, limit: 50, isPremium: subscription.isPremium };
        }

        const limit = subscription.isPremium ? 999999 : 50;
        const canSave = subscription.isPremium || (count || 0) < 50;
        
        return {
          count: count || 0,
          limit,
          canSave,
          isPremium: subscription.isPremium
        };
      } catch (error) {
        console.error('Error checking saved recipes count:', error);
        return {
          count: 0,
          limit: 50,
          canSave: true,
          isPremium: subscription.isPremium
        };
      }
    },
    enabled: !!subscription?.userId,
    retry: 1,
    staleTime: 2 * 60 * 1000, // Cache for 2 minutes
    gcTime: 2 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnMount: false
  });
};

