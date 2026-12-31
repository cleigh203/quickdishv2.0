import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseVerificationLink } from "@/lib/authSafety";

const AuthCallback = () => {
  const navigate = useNavigate();
  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>('verifying');
  const verification = useRef<Promise<string> | null>(null);

  useEffect(() => {
    let active = true;
    if (!verification.current) {
      verification.current = (async () => {
        const initial = parseVerificationLink(window.location.search, window.location.hash);
        if (initial.kind === 'invalid') throw new Error('Invalid link');
        // The SDK may already consume implicit/PKCE credentials during initialization.
        const initialized = await supabase.auth.initialize();
        if (initialized.error) throw initialized.error;
        if (initial.kind === 'otp') {
          const { data, error } = await supabase.auth.verifyOtp({ token_hash: initial.token_hash, type: initial.type });
          if (error || !data.session) throw new Error('Verification not confirmed');
        } else if (initial.kind === 'code' && new URLSearchParams(window.location.search).has('code')) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(initial.code);
          if (error || !data.session) throw new Error('Verification not confirmed');
        } else if (initial.kind === 'tokens' && new URLSearchParams(window.location.hash.slice(1)).has('access_token')) {
          const { data, error } = await supabase.auth.setSession({ access_token: initial.access_token, refresh_token: initial.refresh_token });
          if (error || !data.session) throw new Error('Verification not confirmed');
        }
        const { data, error } = await supabase.auth.getSession();
        if (error || !data.session) throw new Error('No verified session');
        return '/';
      })();
    }
    // Reuse the single exchange across effect replay; never expose response or credentials in logs.
    void verification.current.then(destination => {
      if (!active) return;
      setStatus('success');
      navigate(destination, { replace: true });
    }).catch(() => {
      if (!active) return;
      if (window.location.pathname === '/auth/callback') window.history.replaceState(window.history.state, '', window.location.pathname);
      setStatus('error');
    });
    return () => { active = false; };
  }, [navigate]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-green-50 to-emerald-100 dark:from-green-950 dark:to-emerald-900 flex items-center justify-center p-4">
      <Card className="w-full max-w-md shadow-2xl">
        <CardHeader className="text-center space-y-4">
          <div className="mx-auto w-20 h-20 rounded-full flex items-center justify-center bg-muted">
            {status === 'verifying' && (
              <Loader2 className="w-10 h-10 text-primary animate-spin" />
            )}
            {status === 'success' && (
              <div className="mx-auto w-20 h-20 rounded-full bg-green-100 dark:bg-green-900 flex items-center justify-center">
                <CheckCircle2 className="w-10 h-10 text-green-600 dark:text-green-400" />
              </div>
            )}
            {status === 'error' && (
              <div className="mx-auto w-20 h-20 rounded-full bg-red-100 dark:bg-red-900 flex items-center justify-center">
                <XCircle className="w-10 h-10 text-red-600 dark:text-red-400" />
              </div>
            )}
          </div>
          
          <CardTitle className="text-3xl font-bold">
            {status === 'verifying' && 'Verifying Email...'}
            {status === 'success' && 'Email Verified! 🎉'}
            {status === 'error' && 'Verification Failed'}
          </CardTitle>
        </CardHeader>

        <CardContent className="space-y-4 text-center">
          {status === 'verifying' && (
            <p className="text-muted-foreground">
              Please wait while we confirm your email address...
            </p>
          )}

          {status === 'success' && (
            <>
              <p className="text-muted-foreground">
                Your email has been verified successfully!
              </p>
              <p className="text-sm text-muted-foreground">
                Opening QuickDish...
              </p>
            </>
          )}

          {status === 'error' && (
            <>
              <p className="text-muted-foreground mb-4">
                This verification link is invalid or expired. Please sign in or request a new link.
              </p>
              <div className="space-y-2">
                <Button
                  onClick={() => navigate('/auth', { replace: true })}
                  variant="outline"
                  className="w-full"
                >
                  Back to Login
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default AuthCallback;



