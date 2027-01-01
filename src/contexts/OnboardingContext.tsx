import { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';

interface OnboardingContextType {
  hasSeenOnboarding: boolean;
  showOnboarding: () => void;
  completeOnboarding: () => void;
  skipOnboarding: () => void;
  isOnboardingActive: boolean;
  currentStep: number;
  setCurrentStep: (step: number) => void;
  totalSteps: number;
}

type OnboardingState = { scope: string | null; seen: boolean; active: boolean; step: number };
const initial = (scope: string | null): OnboardingState => ({ scope, seen: true, active: false, step: 0 });
const OnboardingContext = createContext<OnboardingContextType | undefined>(undefined);

export const OnboardingProvider = ({ children }: { children: ReactNode }) => {
  const { user, loading } = useAuth();
  const userId = user?.id;
  const scope = loading ? null : userId ? 'user:' + userId : 'guest';
  const onAuthPage = useLocation().pathname.startsWith('/auth');
  const [stored, setStored] = useState<OnboardingState>(() => initial(null));
  const state = stored.scope === scope ? stored : initial(scope);
  const current = useRef({ scope, onAuthPage });
  const generation = useRef(0);
  if (current.current.scope !== scope) generation.current += 1;
  current.current = { scope, onAuthPage };
  const capturedGeneration = generation.current;
  const revision = useRef(0);

  useEffect(() => {
    const rev = ++revision.current;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && revision.current === rev && current.current.scope === scope && !current.current.onAuthPage;
    if (scope && !onAuthPage) {
      const check = async () => {
        try {
          let completed: boolean;
          if (userId) {
            const { data, error } = await supabase.from('profiles').select('has_completed_onboarding').eq('id', userId).abortSignal(controller.signal).maybeSingle();
            if (error || !data) return;
            completed = data.has_completed_onboarding === true;
          } else {
            try { completed = localStorage.getItem('hasSeenOnboarding') === 'true'; }
            catch { completed = false; }
          }
          if (isCurrent()) setStored({ scope, seen: completed, active: !completed, step: 0 });
        } catch { /* an unavailable profile must not trigger onboarding for another account */ }
      };
      void check();
    }
    return () => { controller.abort(); ++revision.current; };
  }, [scope, userId, onAuthPage]);

  const canAct = () => scope !== null && generation.current === capturedGeneration && current.current.scope === scope && !current.current.onAuthPage;
  const showOnboarding = () => {
    if (!canAct()) return;
    ++revision.current;
    setStored({ scope, seen: state.seen, active: true, step: 0 });
  };
  const completeOnboarding = async () => {
    if (!canAct()) return;
    const rev = ++revision.current;
    setStored({ scope, seen: true, active: false, step: 0 });
    if (!userId) {
      try { localStorage.setItem('hasSeenOnboarding', 'true'); } catch { /* storage unavailable */ }
      return;
    }
    try {
      const { data, error } = await supabase.from('profiles').update({ has_completed_onboarding: true }).eq('id', userId).select('id').maybeSingle();
      if (error || !data) throw new Error('Onboarding preference not saved');
    } catch {
      if (canAct() && revision.current === rev) toast.error('Tutorial preference could not be saved. You can try again later.');
    }
  };
  const setCurrentStep = (step: number) => {
    if (canAct() && Number.isInteger(step) && step >= 0 && step < 8) setStored(prev => prev.scope === scope ? { ...prev, step } : prev);
  };

  return (
    <OnboardingContext.Provider value={{
      hasSeenOnboarding: state.seen,
      showOnboarding,
      completeOnboarding,
      skipOnboarding: completeOnboarding,
      isOnboardingActive: scope !== null && !onAuthPage && state.active,
      currentStep: state.step,
      setCurrentStep,
      totalSteps: 8,
    }}>
      {children}
    </OnboardingContext.Provider>
  );
};

export const useOnboarding = () => {
  const context = useContext(OnboardingContext);
  if (!context) throw new Error('useOnboarding must be used within OnboardingProvider');
  return context;
};
