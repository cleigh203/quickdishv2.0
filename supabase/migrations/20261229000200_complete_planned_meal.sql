-- Atomically complete an owned plan. SECURITY INVOKER retains all RLS constraints.
CREATE FUNCTION public.complete_planned_meal(p_meal_plan_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  owner_id uuid := auth.uid();
  completed_recipe text;
BEGIN
  IF owner_id IS NULL THEN RETURN false; END IF;
  DELETE FROM public.meal_plans
  WHERE id = p_meal_plan_id AND user_id = owner_id
  RETURNING recipe_id INTO completed_recipe;
  IF NOT FOUND THEN RETURN false; END IF;
  -- Unsaved recipes can still be cooked. Only existing favorites have a cook counter.
  UPDATE public.saved_recipes SET times_cooked = times_cooked + 1
  WHERE user_id = owner_id AND recipe_id = completed_recipe;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.complete_planned_meal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_planned_meal(uuid) TO authenticated;
