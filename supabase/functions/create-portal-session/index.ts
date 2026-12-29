import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { handlePortal } from '../_shared/portal.ts';
serve(handlePortal);
