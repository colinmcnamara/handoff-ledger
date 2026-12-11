-- Comms log and timeline in one table. Channel TYPE and outcome only: no addresses, no message bodies, no free text.
create table if not exists public.case_events (
  id bigint generated always as identity primary key,
  case_id uuid not null references public.cases on delete cascade,
  repo text not null,
  channel text not null check (channel in ('private advisory','security contact','email','slack','public issue','pull request','in person','other')),
  outcome text not null check (outcome in ('sent','bounced','no reply yet','acknowledged','no private channel')),
  at timestamptz not null default now()
);
create index if not exists case_events_case on public.case_events (case_id, at desc);
alter table public.case_events enable row level security;
create policy "anyone can read events" on public.case_events for select using (true);
alter publication supabase_realtime add table public.case_events;

-- Supply chain edge: this party cannot ship until another party on the same case has shipped.
alter table public.case_parties add column if not exists waits_on text;

-- Who opened the case. Set from a verified Supabase Auth session; only that user can change the case.
alter table public.cases add column if not exists owner uuid;
