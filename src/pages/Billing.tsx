import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getVerifiedSubscription, manageBilling } from "@/utils/stripe";
import { supabase } from "@/integrations/supabase/client";
import PricingPlans from "@/components/PricingPlans";

export default function Billing() {
  const [status, setStatus] = useState<string>('free');
  const [loading, setLoading] = useState(false);
  const [billingError, setBillingError] = useState('');

  useEffect(() => {
    const fetchStatus = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      try {
        const result = await getVerifiedSubscription(user.id);
        setStatus(result.status ?? 'pending verification');
      } catch { setStatus('unavailable'); }
    };
    fetchStatus();
  }, []);

  const handleManage = async () => {
    try {
      setLoading(true);
      setBillingError('');
      await manageBilling();
    } catch { setBillingError('Unable to open billing. Please try again or contact support.'); } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container mx-auto max-w-3xl p-4 space-y-8">
      <Card>
        <CardHeader>
          <CardTitle>Subscription</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="text-sm">Current status: <span className="font-medium">{status}</span></div>
          <Button onClick={handleManage} disabled={loading}>
            {loading ? 'Opening…' : 'Manage Billing'}
          </Button>
        </CardContent>
      </Card>

      {billingError && <p role="alert" className="text-sm text-destructive">{billingError}</p>}
      <PricingPlans />
    </div>
  );
}

