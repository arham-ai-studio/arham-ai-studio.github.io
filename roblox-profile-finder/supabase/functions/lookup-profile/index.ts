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

// lookup-profile: username -> public Roblox profile (official API only).
// No password, cookie or token is ever accepted or used.
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (await rateLimited(req, "lookup-profile", 20))
    return json({ error: "rate_limited", message: "Too many tries. Please wait a minute." }, 429);

  let username = "";
  try { username = String((await req.json())?.username ?? "").trim(); } catch { /* handled below */ }
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username))
    return json({ error: "invalid_username", message: "Username must be 3 to 20 characters: letters, numbers and underscore only." }, 400);

  const supabase = db();
  const lower = username.toLowerCase();

  // Fresh cache (< 10 minutes) wins — no Roblox call needed.
  const { data: cached } = await supabase.from("profiles_cache")
    .select("*").eq("username_lower", lower).maybeSingle();
  if (cached && Date.now() - Date.parse(cached.fetched_at) < 10 * 60 * 1000) {
    return json({ id: cached.roblox_id, username: cached.username,
      displayName: cached.display_name, avatarUrl: cached.avatar_url ?? "", cached: true });
  }

  const lookupUser = async (excludeBanned: boolean) => {
    const res = await fetch("https://users.roblox.com/v1/usernames/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: excludeBanned }),
    });
    if (!res.ok) throw new Error("roblox_users_" + res.status);
    const data = await res.json();
    return data?.data?.[0] ?? null;
  };

  try {
    const user = await lookupUser(true);
    if (!user) {
      // Distinguish "banned" from "does not exist" without inventing data.
      const bannedCheck = await lookupUser(false);
      if (bannedCheck)
        return json({ error: "banned", message: "That account is not available." }, 403);
      return json({ error: "not_found", message: "We couldn't find that username." }, 404);
    }

    let avatarUrl = "";
    try {
      const res = await fetch(
        `https://thumbnails.roblox.com/v1/users/avatar?userIds=${user.id}&size=420x420&format=Png&isCircular=false`);
      if (res.ok) {
        const thumb = (await res.json())?.data?.[0];
        if (thumb?.state === "Completed" && thumb.imageUrl) avatarUrl = thumb.imageUrl;
      }
    } catch { /* avatar is best-effort; profile still returns */ }

    await supabase.from("profiles_cache").upsert({
      roblox_id: user.id,
      username: user.name,
      username_lower: user.name.toLowerCase(),
      display_name: user.displayName,
      avatar_url: avatarUrl || null,
      fetched_at: new Date().toISOString(),
    }, { onConflict: "roblox_id" });

    return json({ id: user.id, username: user.name,
      displayName: user.displayName, avatarUrl, cached: false });
  } catch {
    return json({ error: "api_error", message: "Roblox is not responding right now. Please try again." }, 502);
  }
});
