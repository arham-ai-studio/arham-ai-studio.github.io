// Shared helpers (duplicated into each function so every function is a
// single self-contained file that can be pasted into the Supabase
// dashboard editor or deployed with the CLI).
import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function db() {
  // Server-side only key. New Supabase projects may expose it as
  // SUPABASE_SECRET_KEY / SUPABASE_SECRET_KEYS instead of the legacy name.
  // Prefer the new secret key: the deprecated SUPABASE_SERVICE_ROLE_KEY
  // may still be present but no longer grants service-role access.
  let key = "";
  try {
    const dict = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    key = String(dict.default ?? Object.values(dict)[0] ?? "");
  } catch { /* fall through to legacy names below */ }
  if (!key) key = Deno.env.get("SUPABASE_SECRET_KEY") ||
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  return createClient(Deno.env.get("SUPABASE_URL")!, key);
}

async function sha256(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Basic per-IP rate limit: `limit` requests per minute per bucket.
async function rateLimited(req: Request, bucket: string, limit: number) {
  try {
    const ip = (req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
    const ipHash = await sha256(ip);
    const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
    const supabase = db();
    const { data } = await supabase.from("rate_limits")
      .select("count").eq("ip_hash", ipHash).eq("bucket", bucket)
      .eq("window_start", windowStart).maybeSingle();
    const count = (data?.count ?? 0) + 1;
    await supabase.from("rate_limits").upsert(
      { ip_hash: ipHash, bucket, window_start: windowStart, count },
      { onConflict: "ip_hash,bucket,window_start" },
    );
    return count > limit;
  } catch {
    return false; // never block real users because the limiter itself failed
  }
}

// check-session: remaining seconds + status, decided by server time only.
// A session is marked done only when server time passes ready_at.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (await rateLimited(req, "check-session", 120))
    return json({ error: "rate_limited", message: "Too many checks. Please wait a minute." }, 429);

  let sessionId = "", resumeToken = "";
  try {
    const body = await req.json();
    sessionId = String(body?.sessionId ?? "");
    resumeToken = String(body?.resumeToken ?? "");
  } catch { /* handled below */ }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(sessionId) || !uuid.test(resumeToken))
    return json({ error: "not_found", message: "Session not found." }, 404);

  const supabase = db();
  const { data: session } = await supabase.from("sessions")
    .select("*").eq("id", sessionId).eq("resume_token", resumeToken).maybeSingle();
  if (!session) return json({ error: "not_found", message: "Session not found." }, 404);

  const now = Date.now();
  const readyMs = Date.parse(session.ready_at);
  let status = session.status;

  if (status === "waiting" && now > readyMs + 60 * 60 * 1000) status = "expired";
  else if (status === "waiting" && now >= readyMs) status = "done";
  if (status !== session.status)
    await supabase.from("sessions").update({ status }).eq("id", session.id);

  return json({
    status,
    robloxId: session.roblox_id,
    readyAt: session.ready_at,
    serverNow: new Date(now).toISOString(),
    remainingSeconds: Math.max(0, Math.ceil((readyMs - now) / 1000)),
  });
});
