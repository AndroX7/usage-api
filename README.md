# VDID usage API (Supabase)

Limit pemakaian VDID Checker: setiap kode scan dari admin punya kuota (default 20). Checker memanggil API ini setiap
kali scan **dimulai**; kalau kode salah/habis atau API tidak bisa dihubungi, scan tidak jalan.

```
VDIDChecker.exe ──POST {code, kind, appVersion}──▶ Edge Function `consume` ──rpc──▶ Postgres consume_scan()
                ◀──────── {ok, used, max} ────────                (service role)       (UPDATE atomik + log)
```

- Exe **tidak** membawa kredensial apa pun. Satu-satunya rahasia yang dipegang pemain adalah kodenya sendiri.
- Tabel hanya bisa diakses `service_role` (RLS aktif tanpa policy, hak anon/authenticated dicabut), jadi anon key
  yang bocor pun tidak bisa membaca atau mengubah kode.
- Kode: `VDID-XXXX-XXXX-XXXX`, 60 bit acak dari alfabet tanpa karakter mirip (I/O/0/1). Tidak bisa ditebak.

| File | Isi |
|---|---|
| `supabase/migrations/20261212000000_scan_codes.sql` | Tabel `scan_codes`, `scan_events`, fungsi `consume_scan`, `create_scan_codes`. |
| `supabase/functions/consume/index.ts` | Endpoint HTTP yang dipanggil checker. |
| `supabase/functions/generate/index.ts` | Endpoint admin untuk membuat kode (hanya satu user). |
| `supabase/config.toml` | `verify_jwt = false` untuk kedua function (`consume` tanpa JWT; `generate` memvalidasi token sendiri). |

## Setup (sekali)

1. Buat project di <https://supabase.com/dashboard> (free tier cukup). Catat **Project ref** (Settings → General).
2. Install Supabase CLI (`brew install supabase/tap/supabase`), lalu dari folder ini:

   ```bash
   cd usage-api
   supabase login
   supabase link --project-ref <ref>
   supabase db push                      # buat tabel & fungsi
   supabase functions deploy consume     # deploy endpoint (verify_jwt=false dari config.toml)
   ```

3. Tes endpoint:

   ```bash
   curl -s -X POST https://<ref>.supabase.co/functions/v1/consume \
     -H 'content-type: application/json' -d '{"code":"VDID-AAAA-AAAA-AAAA"}'
   # → {"ok":false,"reason":"invalid"}
   ```

4. Build checker dengan URL-nya:

   ```bash
   cd ../violence-district-script-checker/windows-checker
   USAGE_API_URL=https://<ref>.supabase.co/functions/v1/consume ./build-gui-release.sh <path-dotnet>
   ```

   `BUILD_INFO.txt` di zip menulis URL yang ditanam. Build tanpa `USAGE_API_URL` tidak punya limit dan menampilkan
   chip **USAGE LIMIT OFF**.

## Kelola kode (Dashboard → SQL Editor)

```sql
-- buat 10 kode, 20 scan per kode, berlaku sampai akhir Januari
select * from create_scan_codes(10, 'VDID Season 3', 20, '2027-01-31');

-- satu kode untuk satu player, tanpa kedaluwarsa
select * from create_scan_codes(1, 'Team Alpha - player1');

-- lihat sisa kuota
select code, label, used, max_scans, revoked, expires_at, last_used_at from scan_codes order by created_at desc;

-- riwayat scan satu kode (cocokkan dengan "Code … · scan N/20" di layar pemain)
select scan_no, at, kind, app_version from scan_events where code = 'VDID-…' order by at desc;

-- tambah kuota / reset / cabut
update scan_codes set max_scans = max_scans + 10 where code = 'VDID-…';
update scan_codes set used = 0 where code = 'VDID-…';
update scan_codes set revoked = true where code = 'VDID-…';
```

Tabel juga bisa diedit langsung dari **Table Editor**.

## Endpoint generate (khusus admin)

`POST /functions/v1/generate` membuat kode baru tanpa buka SQL Editor. Hanya **satu** user Supabase Auth yang boleh
memanggilnya: user ID yang di-set sebagai secret `ADMIN_USER_ID`. User lain dapat 403, tanpa token 401, dan kalau
secret belum di-set semua request ditolak.

Setup sekali:

1. Dashboard → Authentication → Users → **Add user** (email + password). Salin **User UID**-nya.
2. Authentication → Sign In / Providers → matikan **Allow new users to sign up**, supaya tidak ada orang lain yang bisa
   daftar (endpoint tetap aman tanpa ini, tapi lebih rapi).
3. Deploy:

   ```bash
   supabase secrets set ADMIN_USER_ID=<user-uid>
   supabase functions deploy generate
   ```

Kalau deploy lewat Dashboard (bukan CLI), `config.toml` tidak terbaca: matikan **Enforce JWT Verification** di
kedua function secara manual. Untuk `generate` ini aman karena token tetap divalidasi di dalam function.

Pakai (`<anon-key>` = publishable key `sb_publishable_…` atau legacy anon key di Settings → API Keys; key ini memang
publik, yang menentukan akses adalah token login):

```bash
TOKEN=$(curl -s -X POST "https://<ref>.supabase.co/auth/v1/token?grant_type=password" \
  -H "apikey: <anon-key>" -H 'content-type: application/json' \
  -d '{"email":"admin@…","password":"…"}' | jq -r .access_token)

curl -s -X POST https://<ref>.supabase.co/functions/v1/generate \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"count":5,"label":"VDID Season 3","maxScans":20,"expiresAt":"2027-01-31"}'
# → {"ok":true,"codes":["VDID-…", …]}
```

Token berlaku 1 jam; login ulang kalau dapat 401.

## Respons API

| Status | Body | Pesan di checker |
|---|---|---|
| 200 | `{"ok":true,"used":3,"max":20,"label":"…"}` | scan jalan, tampil `scan 3/20` |
| 403 | `{"ok":false,"reason":"invalid"}` | Scan code not recognised |
| 403 | `{"ok":false,"reason":"revoked"}` | disabled by the admin |
| 403 | `{"ok":false,"reason":"expired"}` | has expired |
| 403 | `{"ok":false,"reason":"exhausted","used":20,"max":20}` | no scans left (20/20 used) |
| 400/405/500 / timeout 12 dtk | | Can't reach / server problem → scan tidak jalan |

## Batasan

- Counter ada di server, jadi tidak bisa di-reset dari PC pemain (hapus file, reinstall, VM tidak berpengaruh).
- Pemain yang mem-patch exe, atau memalsukan respons API lewat MITM dengan root CA sendiri, masih bisa melewati cek
  di sisi client. Yang menangkapnya adalah admin: nomor scan di layar harus cocok dengan `scan_events`.
  Kalau ini jadi masalah, langkah berikutnya: respons ditandatangani server (ECDSA) dan diverifikasi exe.
- Tidak ada rate limit per IP. Kode 60 bit tidak bisa di-brute force, jadi rate limit belum perlu.
