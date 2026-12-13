// POST /functions/v1/consume  { code, kind?, appVersion? }
//   200 { ok: true,  used, max, label }
//   403 { ok: false, reason: "invalid" | "revoked" | "expired" | "exhausted", used?, max? }
//   400 / 405 / 500 { ok: false, reason: "bad_request" | "method" | "server" }
//
// Satu kuota dipakai setiap panggilan yang sukses. Logika hitung ada di SQL (public.consume_scan) supaya atomik.
// Service role key hanya ada di sini (env bawaan Supabase), tidak pernah ikut di exe checker.
import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false, autoRefreshToken: false } },
);

const CODE_RE = /^VDID-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
const KINDS = new Set(["quick", "full", "live", "cli"]);

/** Sama dengan UsageGate.Normalize di checker: huruf besar, buang spasi/strip, susun ulang jadi VDID-XXXX-XXXX-XXXX. */
export function normalize(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.startsWith("VDID")) s = s.slice(4);
  if (s.length !== 12) return "";
  return `VDID-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, reason: "method" }, 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, reason: "bad_request" }, 400);
  }
  // JSON valid tapi bukan object (null, angka, array) → body.code akan crash.
  if (typeof body !== "object" || body === null || Array.isArray(body)) return json({ ok: false, reason: "bad_request" }, 400);

  const code = normalize(body.code);
  if (!CODE_RE.test(code)) return json({ ok: false, reason: "invalid" }, 403);
  const kind = typeof body.kind === "string" && KINDS.has(body.kind) ? body.kind : null;
  const appVersion = typeof body.appVersion === "string" ? body.appVersion.slice(0, 40) : null;

  const { data, error } = await supabase.rpc("consume_scan", { p_code: code, p_kind: kind, p_app_version: appVersion });
  if (error) {
    console.error("consume_scan failed", error);
    return json({ ok: false, reason: "server" }, 500);
  }
  return json(data, data?.ok ? 200 : 403);
});
