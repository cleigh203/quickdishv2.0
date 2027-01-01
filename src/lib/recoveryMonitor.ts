// Eagerly register before the lazy recovery page loads so the SDK's recovery event is not missed.
import { supabase } from '@/integrations/supabase/client';
import { createRecoveryTracker } from '@/lib/passwordRecovery';
export const recoveryTracker = createRecoveryTracker();
const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
  recoveryTracker.observe(event, session, window.location.pathname === '/auth/reset-password');
});
if (import.meta.hot) import.meta.hot.dispose(() => subscription.unsubscribe());
