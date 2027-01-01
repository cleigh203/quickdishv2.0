import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { z } from 'zod';
import { Lock } from 'lucide-react';
import { parseRecoveryLink } from '@/lib/passwordRecovery';
import { recoveryTracker } from '@/lib/recoveryMonitor';
const logo = '/logo.png';

const passwordSchema = z.object({
  password: z.string().min(6, 'Password must be at least 6 characters').max(100, 'Password too long'),
  confirmPassword: z.string(),
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

const ResetPassword = () => {
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<'checking' | 'ready' | 'invalid' | 'updated'>('checking');
  const active = useRef(false), busy = useRef(false);
  const verification = useRef<Promise<boolean> | null>(null);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    active.current = true;
    let current = true;
    if (!verification.current) verification.current = (async () => {
      try {
        const link = parseRecoveryLink(window.location.search, window.location.hash);
        if (link.kind === 'invalid') { recoveryTracker.clear(); return false; }
        const initialized = await supabase.auth.initialize();
        if (initialized.error) { recoveryTracker.clear(); return false; }
        if (link.kind === 'otp') {
          const { data, error } = await supabase.auth.verifyOtp({token_hash: link.tokenHash, type:'recovery'});
          if (error || !data.session) { recoveryTracker.clear(); return false; }
        }
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) return false;
        return await recoveryTracker.waitFor(data.session);
      } catch { recoveryTracker.clear(); return false; }
    })();
    void verification.current.then(valid => {
      if (!current) return;
      if (window.location.pathname === '/auth/reset-password') window.history.replaceState(window.history.state, '', window.location.pathname);
      setStatus(valid ? 'ready' : 'invalid');
    });
    return () => { current = false; active.current = false; };
  }, []);

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (status !== 'ready' || busy.current || !active.current) return;
    busy.current = true; setLoading(true);
    try {
      const validated = passwordSchema.parse({ password, confirmPassword });
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (!active.current) return;
      if (sessionError || !session || !recoveryTracker.matches(session)) { setStatus('invalid'); return; }
      const { data, error } = await supabase.auth.updateUser({ password: validated.password });
      if (!active.current || !recoveryTracker.matches(session)) return;
      if (error || data.user?.id !== session.user.id) throw new Error('Password update unconfirmed');
      recoveryTracker.clear(); setStatus('updated'); setPassword(''); setConfirmPassword('');
      toast({ title: 'Password updated', description: 'Please sign in with your new password.' });
      const result = await supabase.auth.signOut({scope:'local'});
      if (!active.current) return;
      if (!result.error) navigate('/auth', {replace:true});
      else toast({ title:'Password changed', description:'Sign out from your profile before signing in again.' });
    } catch (error) {
      if (active.current) toast({title: 'Reset failed', description: error instanceof z.ZodError ? error.issues[0]?.message ?? 'Check your password.' : 'Please request a new recovery link or try again.', variant:'destructive'});
    } finally { busy.current = false; if (active.current) setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-50 to-emerald-100 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <img 
              src={logo} 
              alt="Quick Dish" 
              className="h-20 w-20 object-contain"
              loading="eager"
              fetchPriority="high"
              decoding="sync"
              crossOrigin="anonymous"
              referrerPolicy="no-referrer"
            />
          </div>
          <CardTitle>Set New Password</CardTitle>
          <CardDescription>{status === 'ready' ? 'Enter your new password below' : status === 'checking' ? 'Verifying your recovery link…' : status === 'updated' ? 'Your password was updated.' : 'This recovery link is invalid or expired. Request a new link to reset your password.'}</CardDescription>
        </CardHeader>
        <CardContent>
          {status === 'ready' ? <form onSubmit={handleResetPassword} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="password">New Password</Label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  disabled={loading}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="pl-9"
                  required
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="confirmPassword">Confirm New Password</Label>
              <div className="relative">
                <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  disabled={loading}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="pl-9"
                  required
                />
              </div>
            </div>

            <Button type="submit" className="w-full" disabled={loading}>
              {loading ? 'Updating...' : 'Update Password'}
            </Button>

            <p className="text-center text-sm text-muted-foreground">
              Remember your password?{' '}
              <button
                type="button"
                onClick={() => navigate('/auth')}
                className="text-primary hover:underline"
              >
                Sign in
              </button>
            </p>
          </form> : status !== 'checking' && <Button className="w-full" onClick={() => navigate('/auth', {replace:true})}>{status === 'updated' ? 'Continue' : 'Back to sign in'}</Button>}
        </CardContent>
      </Card>
    </div>
  );
};

export default ResetPassword;
