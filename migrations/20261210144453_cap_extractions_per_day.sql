-- cap extractions per day
-- Each order form the /api server reads with Bedrock is logged here first, as the caller.
-- The insert policy now also refuses the 11th log row in 24 hours, so the cap holds no
-- matter what calls the API.

drop policy "extractions_insert" on public.extractions;
create policy "extractions_insert" on public.extractions for insert to authenticated
  with check (owner_id = (select auth.uid())
    and (select count(*) from public.extractions e
         where e.owner_id = (select auth.uid()) and e.created_at > now() - interval '24 hours') < 10);
