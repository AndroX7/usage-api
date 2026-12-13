// POST /functions/v1/generate  { count, label?, maxScans?, expiresAt? }   Authorization: Bearer <access token admin>
//   200 { ok: true, codes: ["VDID-…", …] }
//   401 { ok: false, reason: "unauthorized" }   token tidak ada / tidak valid
//   403 { ok: false, reason: "forbidden" }      login valid tapi bukan admin
//   400 / 405 / 500 { ok: false, reason: "bad_request" | "method" | "server" }
//
// Hanya satu user yang boleh: user ID Supabase Auth yang sama dengan secret ADMIN_USER_ID.
// Kalau secret belum di-set, semua request ditolak (fail closed).
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);
const ADMIN_USER_ID = Deno.env.get("ADMIN_USER_ID") ?? "";

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405);
  if (!ADMIN_USER_ID) {
    console.error("ADMIN_USER_ID belum di-set");
    return json({ ok: false, reason: "server" }, 500);
  }

  // Validasi token ke Auth server (bukan cuma decode), lalu cocokkan dengan satu-satunya admin.
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const { data: auth, error: authError } = token ? await supabase.auth.getUser(token) : { data: null, error: true };
  if (authError || !auth?.user) return json({ ok: false, reason: "unauthorized" }, 401);
  if (auth.user.id !== ADMIN_USER_ID) return json({ ok: false, reason: "forbidden" }, 403);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, reason: "bad_request" }, 400);
  }

  const count = body.count ?? 1;
  const maxScans = body.maxScans ?? 20;
  const label = typeof body.label === "string" ? body.label.slice(0, 200) : null;
  const expiresAt = typeof body.expiresAt === "string" ? new Date(body.expiresAt) : null;
  if (
    !Number.isInteger(count) || (count as number) < 1 || (count as number) > 1000 ||
    !Number.isInteger(maxScans) || (maxScans as number) < 0 ||
    (expiresAt && isNaN(expiresAt.getTime()))
  ) {
    return json({ ok: false, reason: "bad_request" }, 400);
  }

  const { data, error } = await supabase.rpc("create_scan_codes", {
    p_count: count,
    p_label: label,
    p_max_scans: maxScans,
    p_expires_at: expiresAt?.toISOString() ?? null,
  });
  if (error) {
    console.error("create_scan_codes failed", error);
    return json({ ok: false, reason: "server" }, 500);
  }
  return json({ ok: true, codes: data }, 200);
});
