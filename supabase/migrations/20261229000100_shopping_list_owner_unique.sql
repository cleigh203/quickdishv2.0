-- One current shopping list per account. Never delete or merge existing data implicitly.
-- This deliberately fails closed if historical duplicates exist: audit and reconcile
-- them with the owner in staging before deploying. No row is changed by this migration.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.shopping_lists GROUP BY user_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate shopping lists exist; reconcile existing lists before applying the one-list-per-account invariant';
  END IF;
END $$;
CREATE UNIQUE INDEX shopping_lists_one_per_owner ON public.shopping_lists (user_id);
