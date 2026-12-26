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

// create-session: starts the 2-minute queue in the database.
// ready_at is server time + 120 seconds; the browser countdown follows it.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (await rateLimited(req, "create-session", 10))
    return json({ error: "rate_limited", message: "Too many tries. Please wait a minute." }, 429);

  let robloxId = 0;
  try { robloxId = Number((await req.json())?.robloxId); } catch { /* handled below */ }
  if (!Number.isInteger(robloxId) || robloxId <= 0)
    return json({ error: "invalid_profile", message: "Please find a profile first." }, 400);

  const supabase = db();
  // Only profiles that were actually looked up can enter the queue.
  const { data: profile } = await supabase.from("profiles_cache")
    .select("roblox_id").eq("roblox_id", robloxId).maybeSingle();
  if (!profile)
    return json({ error: "invalid_profile", message: "Please find a profile first." }, 400);

  const now = new Date();
  const readyAt = new Date(now.getTime() + 120 * 1000);
  const { data, error } = await supabase.from("sessions").insert({
    roblox_id: robloxId, status: "waiting",
    started_at: now.toISOString(), ready_at: readyAt.toISOString(),
  }).select("id, resume_token, ready_at").single();
  if (error) return json({ error: "api_error", message: "Could not start. Please try again." }, 500);

  return json({
    sessionId: data.id,
    resumeToken: data.resume_token,
    readyAt: data.ready_at,
    serverNow: now.toISOString(),
    remainingSeconds: 120,
  });
});
