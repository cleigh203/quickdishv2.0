import { useState } from "react";
import { checkout } from "@/utils/stripe";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/contexts/AuthContext";

export const PricingPlans = () => {
  const { user } = useAuth();

  const { toast } = useToast();
  const [opening, setOpening] = useState(false);
  const handleSubscribe = async () => {
    if (!user) { toast({ title: 'Sign in required', variant: 'destructive' }); return; }
    if (opening) return;
    setOpening(true);
    try { await checkout(); }
    catch { toast({ title: 'Unable to open checkout', description: 'Please try again or contact support.', variant: 'destructive' }); }
    finally { setOpening(false); }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      <Card className="border-muted">
        <CardHeader>
          <CardTitle className="text-xl">Free</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold">$0<span className="text-base font-normal">/mo</span></div>
          <ul className="mt-4 text-sm space-y-2">
            <li>Basic features</li>
            <li>Community recipes</li>
          </ul>
        </CardContent>
      </Card>

      <Card className="border-primary">
        <CardHeader>
          <CardTitle className="text-xl">Premium</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-bold">$2.99<span className="text-base font-normal">/mo</span></div>
          <ul className="mt-4 text-sm space-y-2">
            <li>Premium features</li>
            <li>Advanced AI tools</li>
          </ul>
          <Button className="mt-6 w-full" onClick={handleSubscribe} disabled={opening}>
            Subscribe
          </Button>
        </CardContent>
      </Card>
    </div>
  );
};

export default PricingPlans;

