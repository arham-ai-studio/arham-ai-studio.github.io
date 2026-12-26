# Roblox Profile Finder

Mobile-first website that loads a **public** Roblox profile by username:
enter username → see the full avatar and display name → 2-minute queue →
done screen. The queue runs on server time and resumes after a refresh.

**Safety rules baked in**

- Official public Roblox API only, called from the server (Edge Functions).
- No password, login form, cookie or token is ever asked for or used.
- No Robux or free-reward claims.
- "Not affiliated with Roblox Corporation." is shown on every screen.
- The Supabase service role key lives only inside Edge Functions.
  The frontend ships only the public anon/publishable key, and Row Level
  Security blocks all direct table access with it.

## How it works

```
Browser (GitHub Pages)
  │  POST /functions/v1/lookup-profile   { username }
  │  POST /functions/v1/create-session   { robloxId }
  │  POST /functions/v1/check-session    { sessionId, resumeToken }
  ▼
Supabase Edge Functions  ──►  users.roblox.com / thumbnails.roblox.com
  │
  ▼
Postgres: profiles_cache (10-min cache) · sessions (queue) · rate_limits
```

The browser never calls Roblox directly (CORS), and never touches the
database tables. `ready_at` is set by the server (`started_at + 2 minutes`);
the resume token in `localStorage` lets a refreshed page rejoin the same
session instead of restarting the timer. Each Edge Function rate-limits
per IP (hashed IPs only).

## Setup

### 1. Create the Supabase project
Create a free project at [supabase.com](https://supabase.com) (no card needed).

### 2. Run the SQL
Open **SQL Editor** in the Supabase dashboard, paste
[`supabase/migrations/20261226000000_init.sql`](supabase/migrations/20261226000000_init.sql)
and click **Run**. This creates `profiles_cache`, `sessions` and
`rate_limits` with Row Level Security enabled and no public policies.

### 3. Deploy the Edge Functions
Dashboard way: **Edge Functions → Deploy a new function**, name it exactly
`lookup-profile`, paste [`supabase/functions/lookup-profile/index.ts`](supabase/functions/lookup-profile/index.ts),
deploy. Repeat for `create-session` and `check-session`.

CLI way:

```bash
supabase link --project-ref YOUR-PROJECT-REF
supabase functions deploy lookup-profile
supabase functions deploy create-session
supabase functions deploy check-session
```

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to Edge
Functions automatically — do not copy the service role key anywhere else.

### 4. Add the public config
In [`config.js`](config.js), set your project URL and the **anon /
publishable** key (Supabase dashboard → Project Settings → API).
Never put the service role key in this file or in GitHub.

### 5. Enable GitHub Pages
Push to GitHub. The included workflow
([`.github/workflows/pages.yml`](.github/workflows/pages.yml)) deploys the
static site to GitHub Pages on every push to `main`
(Settings → Pages → Source: **GitHub Actions**).

## Files

| File | Purpose |
|---|---|
| `index.html` | The 4 screens (username → profile → queue → done) |
| `app.js` | Frontend logic, server-time countdown, resume-on-refresh |
| `config.js` | Supabase URL + public anon key (no secrets) |
| `supabase/migrations/…_init.sql` | Tables, indexes, RLS |
| `supabase/functions/lookup-profile` | Username → id, display name, full avatar |
| `supabase/functions/create-session` | Starts the 2-minute queue |
| `supabase/functions/check-session` | Remaining seconds + status |
