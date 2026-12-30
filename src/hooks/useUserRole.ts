import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

type UserRole = 'admin' | 'moderator' | 'user' | null;
export const useUserRole = () => {
  const { user } = useAuth();
  const owner = user?.id ?? null;
  const ref = useRef({ owner });
  if (ref.current.owner !== owner) ref.current = { owner };
  const scope = ref.current;
  const [state, setState] = useState<{ scope: typeof scope; role: UserRole; loading: boolean }>({ scope, role: null, loading: Boolean(owner) });
  useEffect(() => {
    if (!owner) { setState({ scope, role: null, loading: false }); return; }
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    setState({ scope, role: null, loading: true });
    void (async () => {
      try {
        const { data, error } = await supabase.from('user_roles').select('role').eq('user_id', owner).abortSignal(controller.signal);
        if (!active || ref.current !== scope) return;
        const role = error || controller.signal.aborted || !Array.isArray(data) ? null : data.some(row => row.role === 'admin') ? 'admin' : data.some(row => row.role === 'moderator') ? 'moderator' : 'user';
        setState({ scope, role, loading: false });
      } catch { if (active && ref.current === scope) setState({ scope, role: null, loading: false }); }
      finally { clearTimeout(timer); }
    })();
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [owner, scope]);
  const role = state.scope === scope ? state.role : null;
  return { role, isAdmin: role === 'admin', isModerator: role === 'moderator', isUser: role === 'user', isLoading: state.scope === scope ? state.loading : Boolean(owner) };
};
