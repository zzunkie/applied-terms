-- cap extractions with a trigger
-- A policy on extractions can't count rows of extractions (Postgres refuses the recursion),
-- so the daily cap moves to a trigger: the 11th extraction logged by one user within 24
-- hours is refused with SQLSTATE PT429, which the /api server turns into a 429.

drop policy "extractions_insert" on public.extractions;
create policy "extractions_insert" on public.extractions for insert to authenticated
  with check (owner_id = (select auth.uid()));

create function public.extractions_daily_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select count(*) from public.extractions e
      where e.owner_id = new.owner_id and e.created_at > now() - interval '24 hours') >= 10 then
    raise exception 'daily extraction limit reached' using errcode = 'PT429';
  end if;
  return new;
end
$$;
revoke execute on function public.extractions_daily_cap() from public;

create trigger extractions_daily_cap before insert on public.extractions
  for each row execute function public.extractions_daily_cap();
