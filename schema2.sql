-- Cases and the parties that need to know. Clocks are computed from aware_at.
create table if not exists public.cases (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 3 and 80),
  aware_at timestamptz not null default now(),
  done jsonb not null default '{}',          -- milestone key -> ISO time it was met
  locked boolean not null default false,     -- reference cases cannot be edited from the site
  created_at timestamptz not null default now()
);
create table if not exists public.case_parties (
  case_id uuid not null references public.cases on delete cascade,
  repo text not null references public.checks(repo),
  status text not null default 'identified' check (status in ('identified','notified','acknowledged','fixed')),
  updated_at timestamptz not null default now(),
  primary key (case_id, repo)
);
alter table public.cases enable row level security;
alter table public.case_parties enable row level security;
create policy "anyone can read cases" on public.cases for select using (true);
create policy "anyone can read parties" on public.case_parties for select using (true);
alter publication supabase_realtime add table public.cases;
alter publication supabase_realtime add table public.case_parties;

-- Sealed finding: only a SHA-256 commitment and the server time it arrived. The finding never leaves the reporter.
alter table public.cases add column if not exists commitment text check (commitment ~ '^[0-9a-f]{64}$');
alter table public.cases add column if not exists sealed_at timestamptz;

-- Did the fix ship? A PR or commit per party, and what GitHub says about it.
alter table public.case_parties add column if not exists fix_url text;
alter table public.case_parties add column if not exists fix_state text;   -- open | closed | merged | released
alter table public.case_parties add column if not exists fix_tag text;
alter table public.case_parties add column if not exists fix_checked_at timestamptz;

-- What the finding would fetch by channel, in USD. The case owner's own estimate.
alter table public.cases add column if not exists value jsonb not null default '{}';

-- Evidence per milestone: { key: { url, source, verified } }. Verified means the time came from GitHub, not from a person.
alter table public.cases add column if not exists evidence jsonb not null default '{}';
