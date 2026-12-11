-- Encrypted artifacts (patches, samples) that cannot go through GitHub. The browser encrypts before upload;
-- Supabase Storage only ever holds ciphertext. Private bucket, 2 MB cap.
insert into storage.buckets (id, name, public, file_size_limit) values ('artifacts', 'artifacts', false, 2097152) on conflict (id) do nothing;
-- A signed-in user may write only inside a folder named after their own user id.
create policy "own folder upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'artifacts' and (storage.foldername(name))[1] = auth.uid()::text);
-- Ciphertext is readable by anyone holding the path; it is useless without the key, which never reaches the server.
create policy "read ciphertext" on storage.objects for select using (bucket_id = 'artifacts');

create table if not exists public.case_files (
  id bigint generated always as identity primary key,
  case_id uuid not null references public.cases on delete cascade,
  path text not null unique,
  name text not null check (name ~ '^[A-Za-z0-9 ._-]{1,80}$'),
  size int not null check (size between 1 and 2200000),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
alter table public.case_files enable row level security;
create policy "anyone can read file records" on public.case_files for select using (true);
alter publication supabase_realtime add table public.case_files;

-- After the event: uploads are off. Re-create the "own folder upload" policy above to turn them back on.
-- drop policy if exists "own folder upload" on storage.objects;
