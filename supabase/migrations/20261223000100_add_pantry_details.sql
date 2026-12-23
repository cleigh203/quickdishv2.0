-- Optional structured pantry inventory; keep pantry_items (text[]) for existing app versions.
-- No existing pantry rows are changed. Profile access remains governed by the existing RLS policies.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pantry_details jsonb
  CHECK (pantry_details IS NULL OR jsonb_typeof(pantry_details) = 'array');

COMMENT ON COLUMN public.profiles.pantry_details IS
  'Structured pantry details (quantities, units, categories, user-entered dates, and barcodes).';
