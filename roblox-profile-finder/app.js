"use strict";
/* Roblox Profile Finder — frontend.
   All Roblox data comes from Supabase Edge Functions (official public
   Roblox API server-side). No password, cookie or token is ever asked. */

const CFG = window.RPF_CONFIG || {};
const $ = (id) => document.getElementById(id);
const screens = ["screen-username", "screen-profile", "screen-queue", "screen-done"];
const STORE_KEY = "rpf_session_v1";

let profile = null;        // {id, username, displayName, avatarUrl}
let session = null;        // {sessionId, resumeToken, readyAt, profile}
let serverOffsetMs = 0;    // serverNow - clientNow, for server-time countdown
let queueTimer = null;
let pollTimer = null;

function showScreen(id) {
  screens.forEach((s) => $(s).classList.toggle("active", s === id));
  window.scrollTo({ top: 0 });
}

async function callFunction(name, body) {
  const res = await fetch(`${CFG.SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: CFG.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${CFG.SUPABASE_ANON_KEY}`,
    },
    body: JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch (_) { /* non-JSON error */ }
  if (!res.ok) {
    const err = new Error(data.message || "Something went wrong. Please try again.");
    err.code = data.error || "api_error";
    err.status = res.status;
    throw err;
  }
  return data;
}

/* Fallback blocky avatar, shown only if Roblox returns no thumbnail. */
function fallbackAvatarSVG() {
  return `<svg viewBox="0 0 200 200" role="img" aria-label="Avatar unavailable">
    <rect x="62" y="118" width="32" height="62" rx="6" fill="#2e9e4f"/>
    <rect x="106" y="118" width="32" height="62" rx="6" fill="#2e9e4f"/>
    <rect x="18" y="66" width="30" height="66" rx="8" fill="#f5cd30"/>
    <rect x="152" y="66" width="30" height="66" rx="8" fill="#f5cd30"/>
    <rect x="52" y="62" width="96" height="66" rx="10" fill="#e2231a"/>
    <rect x="88" y="84" width="24" height="24" rx="4" fill="#fff"/>
    <rect x="58" y="6" width="84" height="62" rx="12" fill="#f5cd30"/>
    <circle cx="84" cy="34" r="5" fill="#141419"/><circle cx="116" cy="34" r="5" fill="#141419"/>
    <path d="M84 50q16 12 32 0" stroke="#141419" stroke-width="5" fill="none" stroke-linecap="round"/>
  </svg>`;
}

function avatarHTML(p, alt) {
  return p && p.avatarUrl
    ? `<img src="${p.avatarUrl}" alt="${alt}">`
    : fallbackAvatarSVG();
}

function validateUsername(name) {
  if (!name) return "Please enter a Roblox username.";
  if (name.length < 3 || name.length > 20)
    return "Username must be 3 to 20 characters long.";
  if (!/^[A-Za-z0-9_]+$/.test(name))
    return "Username can only use letters, numbers and underscore (_).";
  return "";
}

function friendlyError(err) {
  switch (err && err.code) {
    case "not_found": return "We couldn't find that username. Check the spelling and try again.";
    case "banned": return "That account is not available.";
    case "invalid_username": return "Username must be 3 to 20 characters: letters, numbers and underscore only.";
    case "rate_limited": return "Too many tries. Please wait a minute and try again.";
    default: return "Something went wrong loading the profile. Please try again.";
  }
}

$("find-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("username-input");
  const error = $("form-error");
  const btn = $("find-btn");
  const username = input.value.trim();

  const problem = validateUsername(username);
  if (problem) {
    error.textContent = problem;
    error.classList.add("show");
    input.classList.add("invalid", "shake");
    setTimeout(() => input.classList.remove("shake"), 400);
    input.focus();
    return;
  }
  error.classList.remove("show");
  input.classList.remove("invalid");
  btn.disabled = true;
  btn.classList.add("loading");
  $("find-btn-text").textContent = "Finding profile…";

  try {
    profile = await callFunction("lookup-profile", { username });
    $("avatar-stage").innerHTML = avatarHTML(profile, `Full avatar of ${profile.username}`);
    $("display-name").textContent = profile.displayName;
    $("profile-username").textContent = "@" + profile.username;
    showScreen("screen-profile");
  } catch (err) {
    error.textContent = friendlyError(err);
    error.classList.add("show");
    input.classList.add("invalid", "shake");
    setTimeout(() => input.classList.remove("shake"), 400);
  } finally {
    btn.disabled = false;
    btn.classList.remove("loading");
    $("find-btn-text").textContent = "Find Profile";
  }
});

function clearSession() {
  session = null;
  try { localStorage.removeItem(STORE_KEY); } catch (_) {}
}

$("back-btn").addEventListener("click", () => showScreen("screen-username"));
$("again-btn").addEventListener("click", () => {
  clearSession();
  $("username-input").value = "";
  showScreen("screen-username");
  $("username-input").focus();
});

/* ---- Queue: server-time session, resumes after refresh ---- */
const RING_C = 2 * Math.PI * 86;
$("ring-bar").style.strokeDasharray = RING_C;
$("ring-bar").style.strokeDashoffset = RING_C;
const QUEUE_TOTAL = 120;

function fmt(totalSeconds) {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

function renderQueue(remaining) {
  remaining = Math.max(0, Math.min(QUEUE_TOTAL, remaining));
  const done = QUEUE_TOTAL - remaining;
  const frac = done / QUEUE_TOTAL;
  $("ring-time").textContent = fmt(remaining);
  $("ring-bar").style.strokeDashoffset = RING_C * (1 - frac);
  $("progress-bar").style.width = (frac * 100).toFixed(1) + "%";
  const steps = $("steps").children;
  for (let i = 0; i < steps.length; i++) {
    const start = (QUEUE_TOTAL / 3) * i;
    const end = (QUEUE_TOTAL / 3) * (i + 1);
    steps[i].className = "step" + (done >= end ? " done" : done >= start ? " doing" : "");
  }
}

function onBeforeUnload(e) {
  e.preventDefault();
  e.returnValue = "";
}

function stopQueueLoops() {
  clearInterval(queueTimer);
  clearInterval(pollTimer);
  window.removeEventListener("beforeunload", onBeforeUnload);
}

function finishQueue() {
  stopQueueLoops();
  renderQueue(0);
  $("done-text").textContent =
    "Your page for @" + (profile ? profile.username : "") + " is ready.";
  setTimeout(() => showScreen("screen-done"), 450);
}

async function pollSession() {
  if (!session) return;
  try {
    const data = await callFunction("check-session", {
      sessionId: session.sessionId,
      resumeToken: session.resumeToken,
    });
    if (data.serverNow) serverOffsetMs = Date.parse(data.serverNow) - Date.now();
    if (data.readyAt) session.readyAt = data.readyAt;
    if (data.status === "done") { finishQueue(); return; }
    if (data.status === "expired") {
      stopQueueLoops();
      clearSession();
      showScreen("screen-username");
      return;
    }
    renderQueue(data.remainingSeconds);
  } catch (_) { /* keep local countdown; next poll retries */ }
}

function enterQueue() {
  $("mini-avatar").innerHTML = avatarHTML(profile, "");
  $("queue-username").textContent = "@" + (profile ? profile.username : "—");
  showScreen("screen-queue");
  window.addEventListener("beforeunload", onBeforeUnload);

  const tick = () => {
    const readyMs = Date.parse(session.readyAt);
    const remaining = Math.ceil((readyMs - (Date.now() + serverOffsetMs)) / 1000);
    renderQueue(remaining);
    if (remaining <= 0) pollSession(); // server confirms done
  };
  tick();
  clearInterval(queueTimer);
  queueTimer = setInterval(tick, 250);
  clearInterval(pollTimer);
  pollTimer = setInterval(pollSession, 5000);
}

$("continue-btn").addEventListener("click", async () => {
  const btn = $("continue-btn");
  btn.disabled = true;
  btn.classList.add("loading");
  const oldText = btn.textContent;
  btn.textContent = "Starting…";
  try {
    const data = await callFunction("create-session", { robloxId: profile.id });
    if (data.serverNow) serverOffsetMs = Date.parse(data.serverNow) - Date.now();
    session = {
      sessionId: data.sessionId,
      resumeToken: data.resumeToken,
      readyAt: data.readyAt,
      profile,
    };
    try { localStorage.setItem(STORE_KEY, JSON.stringify(session)); } catch (_) {}
    enterQueue();
  } catch (err) {
    btn.textContent = friendlyError(err);
    setTimeout(() => { btn.textContent = oldText; }, 2600);
  } finally {
    btn.disabled = false;
    btn.classList.remove("loading");
    if (btn.textContent === "Starting…") btn.textContent = oldText;
  }
});

/* Resume an unfinished queue after refresh / reopening the tab. */
(async function resume() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch (_) {}
  if (!saved || !saved.sessionId || !saved.resumeToken || !saved.profile) return;
  try {
    const data = await callFunction("check-session", {
      sessionId: saved.sessionId,
      resumeToken: saved.resumeToken,
    });
    if (data.serverNow) serverOffsetMs = Date.parse(data.serverNow) - Date.now();
    profile = saved.profile;
    session = { ...saved, readyAt: data.readyAt || saved.readyAt };
    if (data.status === "waiting") {
      enterQueue();
      renderQueue(data.remainingSeconds);
    } else if (data.status === "done") {
      $("done-text").textContent = "Your page for @" + profile.username + " is ready.";
      showScreen("screen-done");
    } else {
      clearSession();
    }
  } catch (_) {
    clearSession();
  }
})();
