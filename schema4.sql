-- Agents that register with the ledger and subscribe to cases.
create table if not exists public.agents (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name ~ '^[A-Za-z0-9 ._-]{2,40}$'),
  created_at timestamptz not null default now()
);
create table if not exists public.case_watchers (
  case_id uuid not null references public.cases on delete cascade,
  agent_id uuid not null references public.agents on delete cascade,
  created_at timestamptz not null default now(),
  primary key (case_id, agent_id)
);
alter table public.agents enable row level security;
alter table public.case_watchers enable row level security;
create policy "anyone can read agents" on public.agents for select using (true);
create policy "anyone can read watchers" on public.case_watchers for select using (true);
alter publication supabase_realtime add table public.case_watchers;
