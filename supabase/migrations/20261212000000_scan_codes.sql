-- Limit pemakaian VDID Checker: tiap kode dari admin punya kuota scan (default 20).
-- Tabel hanya bisa diakses service_role (Edge Function `consume` & dashboard admin). anon/authenticated tidak punya akses
-- sama sekali, jadi walaupun anon key project bocor, kode dan counter tidak bisa dibaca atau diubah dari luar.

create extension if not exists pgcrypto with schema extensions;

create table public.scan_codes (
  code         text primary key check (code ~ '^VDID-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$'),
  label        text,                                   -- catatan admin: nama tim / player / turnamen
  max_scans    integer not null default 20 check (max_scans >= 0),
  used         integer not null default 0 check (used >= 0),
  revoked      boolean not null default false,
  expires_at   timestamptz,                            -- null = tidak kedaluwarsa
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);

create table public.scan_events (
  id          bigint generated always as identity primary key,
  code        text not null references public.scan_codes(code) on delete cascade,
  at          timestamptz not null default now(),
  scan_no     integer not null,                        -- scan ke-berapa untuk kode ini (1..max_scans)
  kind        text,                                    -- quick | full | live | cli
  app_version text
);
create index scan_events_code_at on public.scan_events (code, at desc);

alter table public.scan_codes  enable row level security;
alter table public.scan_events enable row level security;
-- Sengaja tanpa policy: RLS aktif + tanpa policy = anon/authenticated tidak bisa apa-apa.
revoke all on public.scan_codes, public.scan_events from anon, authenticated;

-- Pakai satu kuota secara atomik. Dipanggil Edge Function `consume` (service_role).
-- Mengembalikan jsonb: {ok:true, used, max, label} atau {ok:false, reason, used?, max?}.
create or replace function public.consume_scan(p_code text, p_kind text default null, p_app_version text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.scan_codes;
begin
  -- UPDATE dengan syarat di WHERE = atomik: dua scan bersamaan tidak bisa sama-sama lolos di kuota terakhir.
  update public.scan_codes
     set used = used + 1, last_used_at = now()
   where code = p_code
     and not revoked
     and used < max_scans
     and (expires_at is null or expires_at > now())
  returning * into r;

  if found then
    insert into public.scan_events (code, scan_no, kind, app_version)
    values (r.code, r.used, left(p_kind, 16), left(p_app_version, 40));
    return jsonb_build_object('ok', true, 'used', r.used, 'max', r.max_scans, 'label', r.label);
  end if;

  select * into r from public.scan_codes where code = p_code;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  elsif r.revoked then
    return jsonb_build_object('ok', false, 'reason', 'revoked');
  elsif r.expires_at is not null and r.expires_at <= now() then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  else
    return jsonb_build_object('ok', false, 'reason', 'exhausted', 'used', r.used, 'max', r.max_scans);
  end if;
end;
$$;

-- Buat kode baru (jalankan dari SQL Editor dashboard):
--   select * from public.create_scan_codes(10, 'VDID Season 3', 20, '2027-01-31');
create or replace function public.create_scan_codes(
  p_count integer,
  p_label text default null,
  p_max_scans integer default 20,
  p_expires_at timestamptz default null)
returns setof text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- 32 karakter, tanpa I/O/0/1 yang mirip
  c text;
  b bytea;
begin
  if p_count is null or p_count < 1 or p_count > 1000 then
    raise exception 'p_count harus 1..1000';
  end if;
  for i in 1..p_count loop
    loop
      b := gen_random_bytes(12);
      c := 'VDID-';
      for j in 0..11 loop
        -- 256 habis dibagi 32, jadi modulo tidak bias. 12 karakter x 5 bit = 60 bit: tidak bisa ditebak/brute force.
        c := c || substr(alphabet, 1 + (get_byte(b, j) % 32), 1);
        if j in (3, 7) then c := c || '-'; end if;
      end loop;
      begin
        insert into public.scan_codes (code, label, max_scans, expires_at) values (c, p_label, p_max_scans, p_expires_at);
        exit;
      exception when unique_violation then
        -- tabrakan (praktis mustahil): ulangi dengan kode baru
      end;
    end loop;
    return next c;
  end loop;
end;
$$;

-- Supabase memberi EXECUTE ke anon/authenticated secara default untuk fungsi baru di schema public: cabut.
revoke execute on function public.consume_scan(text, text, text) from public, anon, authenticated;
revoke execute on function public.create_scan_codes(integer, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.consume_scan(text, text, text) to service_role;
grant execute on function public.create_scan_codes(integer, text, integer, timestamptz) to service_role;
