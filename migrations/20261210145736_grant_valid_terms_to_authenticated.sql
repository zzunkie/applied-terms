-- grant valid_terms to authenticated
-- The contracts check constraint calls valid_terms as the user saving the row, and new
-- functions in this schema are not executable by default.

grant execute on function public.valid_terms(jsonb) to authenticated;
