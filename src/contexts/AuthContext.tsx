import { createContext, useContext, useEffect, useState, useRef, useCallback, ReactNode } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useNavigate } from 'react-router-dom';
import { handleSupabaseError } from '@/utils/errorHandling';
import { useQueryClient } from '@tanstack/react-query';
import { getVerifiedSubscription } from '@/utils/stripe';
import { initializeDefaultPantryItems } from '@/utils/defaultPantryItems';
import { purgeLegacyPassword } from '@/lib/authSafety';
import '@/lib/recoveryMonitor';

// Helper to get Sentry (only in production with DSN)
const getSentry = async () => {
  if (import.meta.env.PROD && import.meta.env.VITE_SENTRY_DSN) {
    try {
      return await import('@sentry/react');
    } catch (e) {
      return null;
    }
  }
  return null;
};

interface AuthActionError { message: string; code?: string; email?: string }

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isPremium: boolean;
  checkSubscription: () => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<{ error: AuthActionError | null; requiresConfirmation?: boolean }>;
  signIn: (email: string, password: string) => Promise<{ error: AuthActionError | null }>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<{ error: AuthActionError | null }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [isPremium, setIsPremium] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => { try { purgeLegacyPassword(localStorage); } catch { /* Storage may be disabled. */ } }, []);
  const identityRef = useRef<string | null>(null);
  const premiumRequest = useRef(0);
  const setIdentity = useCallback((session: Session | null) => {
    const owner = session?.user.id ?? null;
    if (identityRef.current !== owner) {
      identityRef.current = owner;
      premiumRequest.current++;
      setIsPremium(false);
      queryClient.clear();
    }
    setUser(session?.user ?? null);
    setSession(session);
  }, [queryClient]);
  const checkSubscription = useCallback(async () => {
    const owner = identityRef.current;
    const request = ++premiumRequest.current;
    if (!owner) { setIsPremium(false); return; }
    try {
      const result = await getVerifiedSubscription(owner);
      if (identityRef.current === owner && premiumRequest.current === request) setIsPremium(result.isPremium);
    } catch {
      if (identityRef.current === owner && premiumRequest.current === request) setIsPremium(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let sawAuthEvent = false;
    // Supabase auth events take precedence over an older getSession response.
    // Keep the listener synchronous; provider calls happen in separate effects.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!active) return;
      sawAuthEvent = true;
      setIdentity(nextSession);
      setLoading(false);
      // The SDK can emit SIGNED_OUT while rejecting an expired callback. Let public auth screens handle errors and scrub their own URLs.
      if (event === 'SIGNED_OUT' && !['/auth', '/', '/auth/callback', '/auth/reset-password'].includes(window.location.pathname)) {
        navigate('/auth', { replace: true });
      }
    });
    void supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (!active || sawAuthEvent) return;
      setIdentity(initialSession);
      setLoading(false);
    }).catch(() => {
      if (active && !sawAuthEvent) { setIdentity(null); setLoading(false); }
    });
    return () => { active = false; subscription.unsubscribe(); };
  }, [navigate, setIdentity]);

  const userId = user?.id ?? null;
  useEffect(() => {
    let active = true;
    void getSentry().then(Sentry => {
      if (!active || identityRef.current !== userId || !Sentry) return;
      Sentry.setUser(userId ? { id: userId } : null);
      Sentry.setTag('premium', isPremium ? 'true' : 'false');
    });
    return () => { active = false; };
  }, [userId, isPremium]);

  useEffect(() => {
    if (!userId || identityRef.current !== userId) return;
    void initializeDefaultPantryItems(userId, supabase).catch(() => {
      if (import.meta.env.DEV) console.warn('Default pantry initialization was not confirmed');
    });
  }, [userId]);

  const signUp = async (email: string, password: string, displayName: string) => {
    try {
      // Sign up WITHOUT redirect URL to avoid 404 errors
      // If email confirmation is enabled, Supabase will use the default redirect
      // If disabled, user will be signed in immediately
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: displayName,
            full_name: displayName
          }
          // NO emailRedirectTo - let Supabase handle it with default settings
        }
      });
      
      if (error) {
        const errorInfo = handleSupabaseError(error);
        return { error: { ...error, message: errorInfo.description } };
      }
      
      return { error: null, requiresConfirmation: !data.session };
    } catch (error) {
      const errorInfo = handleSupabaseError(error);
      return { error: { message: errorInfo.description } };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      // Validate Supabase is configured
      if (!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) {
        console.error('Supabase not configured - missing environment variables');
        return { 
          error: { 
            message: 'Authentication service is not configured. Please contact support.',
            code: 'CONFIG_ERROR'
          } 
        };
      }

      // Password-based sign-in doesn't need redirect URL
      // Only OAuth and email confirmation flows need it
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      
      if (error) {
        if (error.code === 'email_not_confirmed') return { error: { message: 'Please verify your email address before signing in.', code: 'EMAIL_NOT_VERIFIED' } };
        // User-friendly error message
        return { error: { message: 'Invalid email or password. Please try again.' } };
      }
      
      // Check if email is verified
      if (data.user && !data.user.email_confirmed_at) {
        // Sign them out immediately
        await supabase.auth.signOut();
        return { 
          error: { 
            message: 'Please verify your email address before signing in. Check your inbox for the confirmation link.',
            code: 'EMAIL_NOT_VERIFIED',
            email: email
          } 
        };
      }
      
      return { error: null };
    } catch (error) {
      const errorInfo = handleSupabaseError(error);
      return { error: { message: errorInfo.description } };
    }
  };

  const signOut = async () => {
    try {
      // 1. Sign out from Supabase
      await supabase.auth.signOut();
      
      // 2. Clear React Query cache
      queryClient.clear();
      
      // 3. Reset all context state
      setIdentity(null);
      setIsPremium(false);
      setLoading(false);
      
      // 4. Clear ALL localStorage (including Supabase's own storage)
      localStorage.clear();
      
      // 5. Clear sessionStorage
      sessionStorage.clear();
      
      // 7. Clear IndexedDB (Supabase uses this for session storage)
      if (window.indexedDB) {
        try {
          const databases = await window.indexedDB.databases();
          await Promise.all(
            databases
              .filter(db => db.name)
              .map(db => {
                return new Promise<void>((resolve, reject) => {
                  const deleteReq = window.indexedDB.deleteDatabase(db.name!);
                  deleteReq.onsuccess = () => resolve();
                  deleteReq.onerror = () => reject(deleteReq.error);
                  deleteReq.onblocked = () => resolve(); // Still resolve if blocked
                });
              })
          );
        } catch (error) {
          console.error('Local browser storage cleanup could not be confirmed');
        }
      }
      
      // 7. Force a hard page refresh to ensure all state is cleared
      window.location.href = '/auth';
    } catch (error) {
      console.error('Sign-out could not be confirmed');
      // Even on error, clear everything and force refresh
      queryClient.clear();
      setIdentity(null);
      setIsPremium(false);
      localStorage.clear();
      sessionStorage.clear();
      window.location.href = '/auth';
    }
  };

  const resetPassword = async (email: string) => {
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/auth/reset-password`,
      });
      
      if (error) {
        const errorInfo = handleSupabaseError(error);
        return { error: { ...error, message: errorInfo.description } };
      }
      
      return { error: null };
    } catch (error) {
      const errorInfo = handleSupabaseError(error);
      return { error: { message: errorInfo.description } };
    }
  };

  // Refresh premium status periodically (every 5 minutes) to catch subscription changes
  useEffect(() => {
    if (!userId) return;
    
    // Check subscription on initial load
    checkSubscription();
    
    // Refresh every 5 minutes to catch subscription changes
    const interval = setInterval(() => {
      checkSubscription();
    }, 5 * 60 * 1000); // 5 minutes
    
    return () => clearInterval(interval);
  }, [userId, checkSubscription]);

  const value = {
    user,
    session,
    loading,
    isPremium,
    checkSubscription,
    signUp,
    signIn,
    signOut,
    resetPassword,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
