// POST /functions/v1/generate  { count?, label?, maxScans?, expiresAt? }   Authorization: Bearer <access token admin>
//   200 { ok: true, codes: ["VDID-…", …] }
//   401 { ok: false, reason: "unauthorized" }   token tidak ada / tidak valid / kedaluwarsa
//   403 { ok: false, reason: "forbidden" }      login valid tapi bukan admin
//   400 / 405 / 500 { ok: false, reason: "bad_request" | "method" | "server" }
//
// Hanya satu user yang boleh: user ID Supabase Auth yang sama dengan secret ADMIN_USER_ID.
// Kalau secret belum di-set, semua request ditolak (fail closed).
// Token divalidasi di sini lewat Auth server (verify_jwt = false di config.toml, karena flag gateway itu tidak
// kompatibel dengan JWT signing keys baru Supabase).
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
const ADMIN_USER_ID = Deno.env.get("ADMIN_USER_ID")?.trim() ?? "";

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405);
  if (!ADMIN_USER_ID) {
    console.error("ADMIN_USER_ID belum di-set");
    return json({ ok: false, reason: "server" }, 500);
  }

  // Validasi token ke Auth server (bukan cuma decode), lalu cocokkan dengan satu-satunya admin.
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return json({ ok: false, reason: "unauthorized" }, 401);
  const { data: auth, error: authError } = await supabase.auth.getUser(token);
  if (authError || !auth.user) return json({ ok: false, reason: "unauthorized" }, 401);
  if (auth.user.id !== ADMIN_USER_ID) return json({ ok: false, reason: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, reason: "bad_request" }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return json({ ok: false, reason: "bad_request" }, 400);

  const count = body.count ?? 1;
  const maxScans = body.maxScans ?? 20;
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 200) : null;
  let expiresAt: string | null = null;
  if (body.expiresAt != null) {
    const d = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
    if (!d || isNaN(d.getTime())) return json({ ok: false, reason: "bad_request" }, 400);
    expiresAt = d.toISOString();
  }
  // Batas sama dengan create_scan_codes (count 1..1000) dan muat di kolom integer.
  if (!isInt(count, 1, 1000) || !isInt(maxScans, 0, 1_000_000)) return json({ ok: false, reason: "bad_request" }, 400);

  const { data, error } = await supabase.rpc("create_scan_codes", {
    p_count: count,
    p_label: label,
    p_max_scans: maxScans,
    p_expires_at: expiresAt,
  });
  if (error) {
    console.error("create_scan_codes failed", error);
    return json({ ok: false, reason: "server" }, 500);
  }
  return json({ ok: true, codes: data }, 200);
});
