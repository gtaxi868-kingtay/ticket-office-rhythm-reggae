"use strict";
/* ============================================================================
   G PASS — cloud PWA client.
   Talks to Supabase ONLY through RPC functions (anon key + session token).
   No table access, no secrets on the client. Ticket codes and verify codes
   are issued and checked server-side.
   ========================================================================== */
const CFG = window.TO_CONFIG || {};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "TT$" + Number(n || 0).toLocaleString("en-TT", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

let session = null;        // { token, grace, tenant:{...}, member:{id,name,role} }
let eventsCache = [];
let activeEventId = null;
let flyerDataUrl = "";     // pending flyer in the event form (data URL or "" = remove on save when editing)
let flyerTouched = false;

function toast(msg, ms = 2600) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(toast._h); toast._h = setTimeout(() => t.classList.add("hidden"), ms);
}
function showErr(id, msg) {
  const e = $(id); if (!e) return;
  if (msg) { e.textContent = msg; e.classList.remove("hidden"); }
  else e.classList.add("hidden");
}

/* The store this page serves: ?s=<slug> wins, then the deployment
   default in config.js, else "" = the public home (events directory). */
const ACTIVE_SLUG = (() => {
  const fromUrl = new URLSearchParams(location.search).get("s");
  return (fromUrl || CFG.TENANT_SLUG || "").trim().toLowerCase();
})();

/* ---------------- RPC ---------------- */
async function rpc(fn, args = {}) {
  if (!CFG.SUPABASE_URL || !CFG.ANON_KEY) {
    throw new Error("This app is not configured yet. Your provider needs to finish setting it up.");
  }
  let res;
  try {
    res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": CFG.ANON_KEY,
        "Authorization": "Bearer " + CFG.ANON_KEY
      },
      body: JSON.stringify(args)
    });
  } catch (e) {
    throw new Error("No connection. Check your signal and try again.");
  }
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) {
    const m = (data && (data.message || data.hint)) || ("Server error " + res.status);
    if (/not_signed_in|session_expired/.test(m)) { forceSignOut("Your session ended. Sign in again."); }
    throw new Error(m);
  }
  return data;
}
const authed = (fn, args = {}) => rpc(fn, { p_token: session.token, ...args });

/* ---------------- session storage ---------------- */
function saveSession() {
  if (session) localStorage.setItem("to_session", JSON.stringify(session));
  else localStorage.removeItem("to_session");
}
function loadSession() {
  try { session = JSON.parse(localStorage.getItem("to_session") || "null"); } catch (e) { session = null; }
}
function forceSignOut(msg) {
  session = null; saveSession();
  $("app").classList.add("hidden");
  $("loginScreen").classList.remove("hidden");
  if (msg) toast(msg);
  bootLogin();
}

/* ---------------- login screen ---------------- */
let selectedMember = null;

async function bootLogin() {
  /* Resolve the skin on the root before this screen paints (and
     before the RPC below answers): a known skin is kept, an
     unknown or corrupt one lands on Show Stopper, never the
     light :root ground. Same rule as resolveSkin/pre-paint. */
  applySkin(document.documentElement.dataset.skin);
  showErr("loginError", "");
  $("pinBox").classList.add("hidden");
  $("claimForm").classList.add("hidden");
  $("recoverForm").classList.add("hidden");
  $("recoveryBox").classList.add("hidden");
  $("teamPicker").innerHTML = "<p class='muted'>Loading your team…</p>";
  let info;
  try { info = await rpc("public_team", { p_slug: ACTIVE_SLUG }); }
  catch (e) { $("teamPicker").innerHTML = ""; showErr("loginError", e.message); return; }
  if (!info.ok) { $("teamPicker").innerHTML = ""; showErr("loginError", info.message); return; }
  if (info.business_name) { $("loginBiz").textContent = info.business_name; document.title = info.business_name + " — Tickets"; }
  if (!info.claimed) {
    $("loginSub").textContent = "First time here? The owner sets up this account.";
    $("teamPicker").innerHTML = "";
    $("claimForm").classList.remove("hidden");
    return;
  }
  $("loginSub").textContent = "Who's working?";
  $("teamPicker").innerHTML = (info.members || []).map((m) =>
    `<button class="member-card" data-member="${esc(m.name)}">
       <span class="avatar">${esc((m.name || "?").trim().charAt(0).toUpperCase())}</span>
       <span>${esc(m.name)}</span>
       <span class="role-pill ${esc(m.role)}">${esc(m.role)}</span>
     </button>`).join("") ||
    "<p class='muted'>No team members yet. The owner signs in first.</p>";
  $("teamPicker").querySelectorAll("[data-member]").forEach((b) =>
    b.addEventListener("click", () => {
      selectedMember = b.getAttribute("data-member");
      $("pinForName").textContent = selectedMember;
      showErr("pinError", "");
      $("pinInput").value = "";
      $("pinBox").classList.remove("hidden");
      $("pinInput").focus();
    }));
}

async function doLogin() {
  showErr("pinError", "");
  let r;
  try { r = await rpc("login", { p_slug: ACTIVE_SLUG, p_name: selectedMember, p_pin: $("pinInput").value.trim() }); }
  catch (e) { showErr("pinError", e.message); return; }
  if (!r.ok) { showErr("pinError", r.message || "Could not sign in."); return; }
  session = r; saveSession(); enterApp();
}

async function doClaim(ev) {
  ev.preventDefault();
  showErr("claimError", "");
  const pin = $("claimPin").value.trim(), pin2 = $("claimPin2").value.trim();
  if (pin !== pin2) { showErr("claimError", "The two PINs do not match."); return; }
  let r;
  try {
    r = await rpc("claim_tenant", {
      p_slug: ACTIVE_SLUG, p_claim_code: $("claimCode").value.trim(),
      p_owner_name: $("claimName").value.trim(), p_pin: pin
    });
  } catch (e) { showErr("claimError", e.message); return; }
  if (!r.ok) { showErr("claimError", r.message || "Could not set up the account."); return; }
  session = r; saveSession();
  $("claimForm").classList.add("hidden");
  $("recoveryCode").textContent = r.recovery_code || "";
  $("recoveryBox").classList.remove("hidden");
}

async function doRecover(ev) {
  ev.preventDefault();
  showErr("recoverError", "");
  let r;
  try {
    r = await rpc("recover_owner_pin", {
      p_slug: ACTIVE_SLUG, p_recovery_code: $("recoverCode").value.trim(),
      p_new_pin: $("recoverPin").value.trim()
    });
  } catch (e) { showErr("recoverError", e.message); return; }
  if (!r.ok) { showErr("recoverError", r.message || "That recovery code is not right."); return; }
  toast("Owner PIN reset. Sign in with your new PIN.", 3400);
  bootLogin();
}

/* ---------------- app shell / navigation ---------------- */
const SCREEN_TITLES = {
  dashboard: "Dashboard", issue: "Issue tickets", tickets: "Tickets & sales",
  door: "Door check-in", cashup: "Cash-up", events: "Events",
  settings: "Settings & team", audit: "Activity log", help: "Help & install"
};
let currentScreen = "dashboard";

function role() { return session ? session.member.role : ""; }
function applyRoles() {
  const r = role();
  document.querySelectorAll("[data-role]").forEach((el) => {
    const allowed = el.getAttribute("data-role").split(",").includes(r);
    el.classList.toggle("hidden", !allowed);
  });
}

function go(screen) {
  if (role() === "door" && !["door", "help"].includes(screen)) screen = "door";
  if (role() === "seller" && ["cashup", "events", "settings", "audit"].includes(screen)) screen = "dashboard";
  currentScreen = screen;
  document.querySelectorAll(".screen").forEach((s) => s.classList.add("hidden"));
  $("screen-" + screen).classList.remove("hidden");
  $("screenName").textContent = SCREEN_TITLES[screen] || "";
  $("menu").classList.add("hidden");
  window.scrollTo({ top: 0 });
  if (screen === "dashboard") renderDashboard();
  if (screen === "issue") renderIssue();
  if (screen === "tickets") renderTicketsScreen();
  if (screen === "door") renderDoor();
  if (screen === "cashup") renderCashup();
  if (screen === "events") renderEvents();
  if (screen === "settings") renderSettings();
  if (screen === "audit") renderAudit();
}

function enterApp() {
  $("loginScreen").classList.add("hidden");
  $("app").classList.remove("hidden");
  if (session && session.tenant) applySkin(session.tenant.theme || "showstopper");
  $("bizName").textContent = session.tenant.business_name || "G Pass";
  $("menuUser").textContent = "Signed in as " + session.member.name + " • " +
    session.member.role.charAt(0).toUpperCase() + session.member.role.slice(1);
  $("graceBanner").classList.toggle("hidden", !session.grace);
  applyRoles();
  refreshEvents().then(() => go(role() === "door" ? "door" : "dashboard"));
}

async function refreshEvents() {
  try {
    const r = await authed("list_events", {});
    if (r.ok) {
      eventsCache = r.events || [];
      if (!eventsCache.find((e) => e.id === activeEventId)) {
        activeEventId = eventsCache.length ? eventsCache[0].id : null;
      }
    }
  } catch (e) { /* dashboard shows its own error state */ }
}
const activeEvent = () => eventsCache.find((e) => e.id === activeEventId) || null;

function fillEventSelect(sel, includeAllLabel) {
  sel.innerHTML = eventsCache.map((e) =>
    `<option value="${e.id}" ${e.id === activeEventId ? "selected" : ""}>${esc(e.name)}</option>`).join("");
  sel.onchange = () => { activeEventId = sel.value; syncEventSelects(); go(currentScreen); };
}
function syncEventSelects() {
  ["issueEvent", "ticketsEvent", "doorEvent", "cashEvent"].forEach((id) => {
    const s = $(id); if (s && s.value !== activeEventId) s.value = activeEventId || "";
  });
}

/* ---------------- dashboard ---------------- */
function heroCardHTML(e) {
  const sub = [e.presenter, fmtDate(e.event_date), e.venue].filter(Boolean).join(" • ");
  const poster = e.flyer_url
    ? `<img class="poster" src="${esc(e.flyer_url)}" alt="${esc(e.name)} flyer" loading="lazy" decoding="async">`
    : `<div class="hero-fallback"><h3>${esc(e.name)}</h3><p>${esc(sub)}</p></div>`;
  return `<div class="hero-card" data-hero="${e.id}">${poster}
    <div class="hero-meta"><div class="ev-name">${esc(e.name)}</div>
    <div class="ev-sub">${esc([fmtDate(e.event_date), e.start_time, e.venue].filter(Boolean).join(" • "))}</div></div></div>`;
}
function fmtDate(d) {
  if (!d) return "";
  const dt = new Date(d + "T12:00:00");
  return dt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

async function renderDashboard() {
  const c = $("heroCarousel"), dots = $("heroDots");
  if (!eventsCache.length) {
    c.innerHTML = `<div class="hero-card add-card" data-add="1"><span class="plus">+</span>Create your first event</div>`;
    dots.innerHTML = "";
    $("analyticsBox").innerHTML = "<div class='card'><p class='muted'>No events yet. " +
      (role() === "owner" ? "Tap the card above to create one." : "Ask the owner to create an event.") + "</p></div>";
    bindHero();
    return;
  }
  c.innerHTML = eventsCache.map(heroCardHTML).join("") +
    (role() === "owner" ? `<div class="hero-card add-card" data-add="1"><span class="plus">+</span>Add event</div>` : "");
  dots.innerHTML = eventsCache.map((e, i) => `<span data-dot="${i}" class="${e.id === activeEventId ? "on" : ""}"></span>`).join("") +
    (role() === "owner" ? `<span data-dot="${eventsCache.length}">+</span>` : "");
  bindHero();
  // scroll the active event into view
  const idx = eventsCache.findIndex((e) => e.id === activeEventId);
  if (idx > 0) c.scrollTo({ left: idx * (c.clientWidth * 0.86 + 14) });
  await renderAnalytics();
}

function bindHero() {
  const c = $("heroCarousel");
  c.querySelectorAll("[data-hero]").forEach((card) => {
    let sx = 0;
    card.addEventListener("pointerdown", (e) => { sx = e.clientX; });
    card.addEventListener("pointerup", (e) => {
      if (Math.abs(e.clientX - sx) > 10) return; // it was a swipe, not a tap
      activeEventId = card.getAttribute("data-hero"); syncEventSelects(); openSheet(activeEvent());
    });
  });
  const add = c.querySelector("[data-add]");
  if (add) add.addEventListener("click", () => { go("events"); setTimeout(() => $("evName").focus(), 60); });
  c.onscroll = () => {
    const w = c.clientWidth * 0.86 + 14;
    const i = Math.round(c.scrollLeft / w);
    if (eventsCache[i] && eventsCache[i].id !== activeEventId) {
      activeEventId = eventsCache[i].id; syncEventSelects(); renderAnalytics();
      $("heroDots").querySelectorAll("[data-dot]").forEach((d, di) =>
        d.classList.toggle("on", di === i));
    }
  };
}

async function renderAnalytics() {
  const box = $("analyticsBox");
  const e = activeEvent();
  if (!e) { box.innerHTML = ""; return; }
  let a;
  try { a = await authed("analytics", { p_event_id: e.id }); }
  catch (err) { box.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`; return; }
  if (!a.ok) { box.innerHTML = `<div class="card"><p class="muted">${esc(a.message || "")}</p></div>`; return; }
  if (a.door_view) {
    box.innerHTML = `<div class="stat-grid">
      <div class="stat"><div class="num">${a.checked_in}</div><div class="lbl">Checked in</div></div>
      <div class="stat"><div class="num">${a.sold}</div><div class="lbl">Tickets sold</div></div></div>`;
    return;
  }
  if (!a.sold && !a.voided) {
    box.innerHTML = `<div class="card"><p class="muted">No tickets sold yet — tap the event card above to start selling.</p></div>`;
    return;
  }
  const capPct = e.capacity ? Math.min(100, Math.round((a.sold / e.capacity) * 100)) : null;
  const paidPct = a.gross > 0 ? Math.round((a.paid_in / a.gross) * 100) : 0;
  const inPct = a.sold > 0 ? Math.round((a.checked_in / a.sold) * 100) : 0;
  const paidW = a.gross > 0 ? (a.paid_in / a.gross) * 100 : 0;
  const target = e.target_amount ? Number(e.target_amount) : null;
  const targetHtml = target ? (() => {
    const pct = Math.min(100, Math.round((a.gross / target) * 100));
    const avg = a.sold > 0 ? a.gross / a.sold : Math.min(...(e.types || []).filter((t) => !t.is_addon).map((t) => Number(t.price)).concat([100]));
    const left = Math.max(0, Math.ceil((target - a.gross) / Math.max(avg, 1)));
    return `<div class="card"><div class="lbl muted">Break-even target — ${money(a.gross)} of ${money(target)} (${pct}%)</div>
      <div class="bar"><div style="width:${pct}%"></div></div>
      <div class="muted tiny" style="margin-top:6px">${a.gross >= target ? "Target reached. Everything from here is profit." : "About " + left + " more ticket" + (left === 1 ? "" : "s") + " at the current average covers the target."}</div></div>`;
  })() : "";
  box.innerHTML = targetHtml + `
    <div class="stat-grid">
      <div class="stat"><div class="num">${a.sold}</div><div class="lbl">Sold</div></div>
      <div class="stat"><div class="num">${money(a.gross)}</div><div class="lbl">Gross</div></div>
      <div class="stat"><div class="num">${money(a.paid_in)}</div><div class="lbl">Paid in</div></div>
      <div class="stat"><div class="num">${money(a.owed)}</div><div class="lbl">Still owed (${a.unpaid_count})</div></div>
      <div class="stat"><div class="num">${a.checked_in}</div><div class="lbl">Checked in</div></div>
      ${e.capacity ? `<div class="stat"><div class="num">${Math.max(0, e.capacity - a.sold)}</div><div class="lbl">Remaining</div></div>` : ""}
    </div>
    <div class="card">
      ${capPct !== null ? `<div class="lbl muted">Capacity sold — ${capPct}%</div><div class="bar"><div style="width:${capPct}%"></div></div>` :
        `<div class="lbl muted">Collected — ${paidPct}% of gross</div><div class="bar"><div style="width:${paidPct}%"></div></div>`}
      <div class="lbl muted" style="margin-top:10px">Checked in — ${inPct}%</div>
      <div class="bar"><div style="width:${inPct}%"></div></div>
      <div class="lbl muted" style="margin-top:12px">Paid vs unpaid</div>
      <div class="stack"><div class="paid" style="width:${paidW}%"></div><div class="unpaid" style="width:${100 - paidW}%"></div></div>
      <div class="muted tiny">Paid ${money(a.paid_in)} • Unpaid ${money(a.owed)}</div>
    </div>
    ${a.by_seller && a.by_seller.length ? `<div class="card"><h3>Sales by seller</h3>` +
      a.by_seller.map((s) => `<div class="breakdown-row"><span>${esc(s.seller)}</span><strong>${s.tickets} • ${money(s.gross)}</strong></div>`).join("") + `</div>` : ""}
    ${a.by_tier && a.by_tier.length ? `<div class="card"><h3>Sales by ticket type</h3>` +
      a.by_tier.map((s) => `<div class="breakdown-row"><span>${esc(s.tier)}</span><strong>${s.tickets} • ${money(s.gross)}</strong></div>`).join("") + `</div>` : ""}
    <p class="muted tiny" style="margin:8px 4px">Live from the shared system — every phone on the team sees these same numbers.</p>`;
}

/* ---------------- event options sheet ---------------- */
let sheetEvent = null;
function openSheet(e) {
  if (!e) return;
  sheetEvent = e;
  $("sheetTitle").textContent = e.name;
  applyRoles();
  $("sheet").classList.remove("hidden");
}
function closeSheet() { $("sheet").classList.add("hidden"); }

/* ---------------- issue ---------------- */
let issueQty = 1;
function renderIssue() {
  $("issueSeller").textContent = session.member.name;
  fillEventSelect($("issueEvent"));
  fillIssueTypes();
  updateIssueTotal();
}
function fillIssueTypes() {
  const e = activeEvent();
  const sel = $("issueType");
  sel.innerHTML = e ? (e.types || []).filter((t) => t.is_active).map((t) =>
    `<option value="${t.id}">${esc(t.name)} — ${money(t.price)}</option>`).join("") : "";
  sel.onchange = updateIssueTotal;
}
function issueUnitPrice() {
  const e = activeEvent(); if (!e) return 0;
  const t = (e.types || []).find((x) => x.id === $("issueType").value);
  return t ? Number(t.price) : 0;
}
function updateIssueTotal() { $("qtyVal").textContent = issueQty; $("issueTotal").textContent = money(issueUnitPrice() * issueQty); }

async function doIssue() {
  showErr("issueError", "");
  const e = activeEvent();
  if (!e) { showErr("issueError", "Create an event first."); return; }
  if (!$("issueType").value) { showErr("issueError", "This event has no ticket type yet — the owner adds one under Events."); return; }
  if (session.grace) { showErr("issueError", "Selling is paused — this account's licence has ended."); return; }
  const btn = $("issueBtn"); btn.disabled = true; btn.textContent = "Issuing…";
  let r;
  try {
    r = await authed("issue_ticket", {
      p_event_id: e.id, p_type_id: $("issueType").value,
      p_buyer_name: $("issueBuyer").value.trim(), p_buyer_phone: $("issuePhone").value.trim(),
      p_qty: issueQty, p_paid: $("issuePaid").checked
    });
  } catch (err) { showErr("issueError", err.message); btn.disabled = false; btn.textContent = "Generate tickets"; return; }
  btn.disabled = false; btn.textContent = "Generate tickets";
  if (!r.ok) { showErr("issueError", r.message || "Could not issue tickets."); return; }
  const evFull = { ...e, ...(r.event || {}) };
  $("issuedBox").innerHTML = `<div class="card"><h3>Tickets issued</h3>` +
    r.tickets.map((t) =>
      `<div class="breakdown-row"><span class="mono">${esc(t.code)}</span>
       <button class="btn small" data-view="${esc(t.code)}">View ticket</button></div>`).join("") +
    (session.tenant.owner_whatsapp ? "" :
      `<p class="muted tiny">Tip: the owner can set an Owner WhatsApp number in Settings.</p>`) +
    `</div>`;
  $("issuedBox").querySelectorAll("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = r.tickets.find((x) => x.code === b.getAttribute("data-view"));
      openTicket(evFull, { ...t, buyer_name: $("issueBuyer").value.trim(), seller_name: session.member.name, paid: $("issuePaid").checked });
    }));
  $("issueBuyer").value = ""; $("issuePhone").value = "";
  toast(r.tickets.length + " ticket" + (r.tickets.length > 1 ? "s" : "") + " issued");
}

/* ---------------- ticket view + image export ---------------- */
let currentTicket = null; // { event, ticket }
function qrPayload(t) { return t.code + "|" + t.verify_code; }

function openTicket(event, ticket) {
  currentTicket = { event, ticket };
  const poster = event.flyer_url
    ? `<img class="ticket-poster" src="${esc(event.flyer_url)}" alt="Event flyer" decoding="async">`
    : `<div class="ticket-hero-fallback"><h3>${esc(event.name)}</h3><p>${esc(event.presenter || "")}</p></div>`;
  $("ticketCard").innerHTML = `
    ${poster}
    <div class="perforation"></div>
    <div class="ticket-stub">
      <img class="ticket-mark" src="assets/g-pass-stub.svg" alt="G Pass" width="660" height="340" decoding="async">
      <div style="font-weight:800;font-size:18px">${esc(event.name)}</div>
      <div class="muted">${esc([fmtDate(event.event_date), event.start_time, event.venue].filter(Boolean).join(" • "))}</div>
      <div style="margin-top:10px">Buyer: <strong>${esc(ticket.buyer_name || "—")}</strong></div>
      <div class="muted">${esc(ticket.type_name || "")} • ${money(ticket.price)} • ${ticket.paid ? "PAID" : "UNPAID"}</div>
      <div class="qr"><canvas id="ticketQr" width="180" height="180"></canvas></div>
      <div class="t-code mono">${esc(ticket.code)}</div>
      <div class="muted">Verify code: <strong class="mono">${esc(ticket.verify_code)}</strong></div>
      <div class="muted tiny">Sold by ${esc(ticket.seller_name || "")}</div>
      <div class="muted tiny">Powered by G Pass</div>
    </div>
    <div class="admit">ADMIT ONE</div>`;
  $("ticketModal").classList.remove("hidden");
  drawQr($("ticketQr"), qrPayload(ticket), 180);
}

/* Vendor QR libraries load on first use, never in the head: together they
   are 150KB parser-blocking for two features most visits never touch
   (ticket QR, door-scan fallback). The service worker precaches both, so
   first use still works offline at a venue. A failed load resolves false
   and every caller falls back to the printed verify code / manual entry.
   Failure includes a fetch that hangs instead of failing (slow venue
   Wi-Fi must not hang the ticket download or delay the scanner): after
   4s the load resolves false and the cache entry is cleared, so the
   next ask retries. The same clearing happens when a script "loads"
   without defining its global (a captive portal answering 200 HTML) —
   otherwise that false would be cached and QR dead until reload. A
   script that lands late, after its timeout, is harmless: its handlers
   are spent, they cannot clear a retry's cache entry, and if it did
   define the global the next ask sees it and resolves true at once. */
const vendorLoads = {};
function loadVendor(src, globalName) {
  if (window[globalName]) return Promise.resolve(true);
  if (vendorLoads[src]) return vendorLoads[src];
  let resolveLoad;
  const load = new Promise((resolve) => { resolveLoad = resolve; });
  vendorLoads[src] = load;
  let settled = false;
  const finish = (ok) => {
    if (settled) return; /* late onload/onerror after the timeout: spent */
    settled = true;
    clearTimeout(timer);
    if (!ok && vendorLoads[src] === load) delete vendorLoads[src];
    resolveLoad(ok);
  };
  const timer = setTimeout(() => finish(false), 4000);
  const el = document.createElement("script");
  el.src = src; el.async = true;
  el.onload = () => finish(!!window[globalName]);
  el.onerror = () => finish(false);
  document.head.appendChild(el);
  return load;
}
window.__loadVendor = loadVendor; /* debug/verify handle, like __deck */

/* Draw a QR code onto a canvas using the vendored qrcodejs build (no CDN —
   a ticket must render even on venue Wi-Fi), lazy-loaded on first use.
   Resolves true when the QR was drawn. Falls back silently: the printed
   verify code below the QR still proves the ticket. */
async function drawQr(canvas, text, size) {
  if (!canvas) return false;
  if (!(await loadVendor("vendor/qrcode.min.js", "QRCode"))) return false;
  try {
    const tmp = document.createElement("div");
    new QRCode(tmp, { text: text, width: size, height: size, correctLevel: QRCode.CorrectLevel.M });
    const src = tmp.querySelector("canvas");
    if (!src) return false;
    canvas.width = size; canvas.height = size;
    const c2 = canvas.getContext("2d");
    c2.fillStyle = "#fff"; c2.fillRect(0, 0, size, size);
    c2.drawImage(src, 0, 0, size, size);
    return true;
  } catch (e) { return false; /* verify code still printed */ }
}

/* Draw the downloadable ticket image: FULL flyer (natural ratio, never
   cropped) on top, stub below — the ticket is the event's marketing. */
async function downloadTicketImage() {
  if (!currentTicket) return;
  const { event, ticket } = currentTicket;
  const W = 900, pad = 48;
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d");
  let flyerImg = null, flyerH = 0;
  if (event.flyer_url) {
    try {
      flyerImg = await new Promise((resolve, reject) => {
        const im = new Image(); im.crossOrigin = "anonymous";
        im.onload = () => resolve(im); im.onerror = reject; im.src = event.flyer_url;
      });
      flyerH = Math.round(W * (flyerImg.naturalHeight / flyerImg.naturalWidth));
    } catch (e) { flyerImg = null; flyerH = 0; }
  }
  // G Pass mark at the top of the stub (best-effort: a missing asset must
  // never block the ticket download — the mark is never load-bearing).
  let markImg = null;
  try {
    markImg = await new Promise((resolve) => {
      const im = new Image();
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      im.onload = () => finish(im); im.onerror = () => finish(null);
      setTimeout(() => finish(null), 1500);
      im.src = "assets/g-pass-stub.svg";
    });
  } catch (e) { markImg = null; }
  /* +48 after the mark: the 38px event name rises ~34px above its
     baseline, so 22px let the mark's dark scene cover the tops of the
     letters. 48px clears the ascenders with room to spare. */
  const markH = markImg ? Math.round(150 * 560 / 660) + 48 : 0;
  /* +44: the old layout clipped the ADMIT bar by 20px at the canvas edge
     and let the 46px code line sit on the QR's bottom rows — 272 below
     the QR leaves clear space, and the stub is tall enough to hold the bar. */
  const stubH = 560 + markH + 44, headH = flyerImg ? 0 : 190;
  cv.width = W; cv.height = (flyerImg ? flyerH : headH) + stubH + 70;
  ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, cv.width, cv.height);
  let y = 0;
  if (flyerImg) { ctx.drawImage(flyerImg, 0, 0, W, flyerH); y = flyerH; }
  else {
    const g = ctx.createLinearGradient(0, 0, W, headH);
    g.addColorStop(0, "#7C3AED"); g.addColorStop(1, "#3B82F6");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, headH);
    ctx.fillStyle = "#fff"; ctx.font = "800 44px sans-serif"; ctx.textAlign = "center";
    ctx.fillText(event.name, W / 2, 110); y = headH;
  }
  ctx.strokeStyle = "#C6CEE6"; ctx.lineWidth = 3; ctx.setLineDash([12, 10]);
  ctx.beginPath(); ctx.moveTo(pad, y + 24); ctx.lineTo(W - pad, y + 24); ctx.stroke(); ctx.setLineDash([]);
  y += 70;
  if (markImg) {
    const mw = 150, mh = Math.round(mw * 560 / 660);
    ctx.drawImage(markImg, W / 2 - mw / 2, y, mw, mh);
    y += mh + 48;
  }
  ctx.fillStyle = "#17203A"; ctx.textAlign = "center";
  ctx.font = "800 38px sans-serif"; ctx.fillText(event.name, W / 2, y); y += 44;
  ctx.font = "28px sans-serif"; ctx.fillStyle = "#6B7699";
  ctx.fillText([fmtDate(event.event_date), event.start_time, event.venue].filter(Boolean).join(" • "), W / 2, y); y += 52;
  ctx.fillStyle = "#17203A"; ctx.font = "30px sans-serif";
  ctx.fillText("Buyer: " + (ticket.buyer_name || "—"), W / 2, y); y += 44;
  ctx.font = "26px sans-serif"; ctx.fillStyle = "#6B7699";
  ctx.fillText((ticket.type_name || "") + " • " + money(ticket.price) + " • " + (ticket.paid ? "PAID" : "UNPAID"), W / 2, y); y += 26;
  const qc = document.createElement("canvas");
  if (await drawQr(qc, qrPayload(ticket), 220)) ctx.drawImage(qc, W / 2 - 110, y);
  y += 272;
  ctx.fillStyle = "#17203A"; ctx.font = "800 46px monospace"; ctx.fillText(ticket.code, W / 2, y); y += 42;
  ctx.font = "28px sans-serif"; ctx.fillStyle = "#6B7699";
  ctx.fillText("Verify code: " + ticket.verify_code, W / 2, y); y += 58;
  const g2 = ctx.createLinearGradient(0, y, W, y + 66);
  g2.addColorStop(0, "#7C3AED"); g2.addColorStop(1, "#3B82F6");
  ctx.fillStyle = g2; ctx.fillRect(0, y, W, 66);
  ctx.fillStyle = "#fff"; ctx.font = "800 30px sans-serif";
  ctx.fillText("A D M I T   O N E", W / 2, y + 44);
  const a = document.createElement("a");
  a.download = ticket.code + ".png";
  a.href = cv.toDataURL("image/png");
  a.click();
  // After the image is saved, take the seller straight back to issuing —
  // the next buyer is waiting. (Door accounts stay on the door screen.)
  $("ticketModal").classList.add("hidden");
  if (role() === "owner" || role() === "seller") {
    go("issue");
    toast("Ticket image saved.");
  }
}

/* ---------------- tickets registry ---------------- */
function renderTicketsScreen() {
  fillEventSelect($("ticketsEvent"));
  loadOrders();
  loadTickets();
}
async function loadTickets() {
  const e = activeEvent(); const box = $("ticketsList");
  if (!e) { box.innerHTML = "<p class='muted'>No event selected.</p>"; return; }
  box.innerHTML = "<p class='muted'>Loading…</p>";
  let r;
  try { r = await authed("list_tickets", { p_event_id: e.id, p_search: $("ticketsSearch").value.trim(), p_limit: 300 }); }
  catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  if (!r.ok) { box.innerHTML = `<p class="muted">${esc(r.message || "")}</p>`; return; }
  if (!r.tickets.length) { box.innerHTML = "<p class='muted'>No tickets found.</p>"; return; }
  const mine = session.member.name;
  box.innerHTML = r.tickets.map((t) => `
    <div class="ticket-row">
      <div><span class="code mono">${esc(t.code)}</span>
        ${t.voided ? `<span class="chip void">Void</span>` :
          t.checked_in_at ? `<span class="chip in">Checked in</span>` : ""}
        ${t.paid ? `<span class="chip paid">Paid</span>` : `<span class="chip unpaid">Unpaid</span>`}
      </div>
      <div class="muted" style="margin-top:4px">${esc(t.buyer_name || "—")} • ${esc(t.type_name)} • ${money(t.price)} • sold by ${esc(t.seller_name)}${t.seller_name === mine ? " (you)" : ""}</div>
      <div class="row-actions">
        <button class="btn" data-view="${t.id}">View</button>
        ${!t.voided ? `<button class="btn" data-paid="${t.id}" data-val="${t.paid ? "false" : "true"}">${t.paid ? "Mark unpaid" : "Mark paid"}</button>` : ""}
        ${role() === "owner" && !t.voided ? `<button class="btn" data-void="${t.id}">Void</button>` : ""}
        ${role() === "owner" ? `<button class="btn" data-del="${t.id}">Delete</button>` : ""}
      </div>
    </div>`).join("");
  box.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
    const t = r.tickets.find((x) => x.id === b.getAttribute("data-view"));
    if (t) openTicket(e, t);
  }));
  box.querySelectorAll("[data-paid]").forEach((b) => b.addEventListener("click", async () => {
    const res = await authed("mark_paid", { p_ticket_id: b.getAttribute("data-paid"), p_paid: b.getAttribute("data-val") === "true" }).catch((err) => ({ ok: false, message: err.message }));
    if (!res.ok) { toast(res.message || "Could not update."); return; }
    loadTickets();
  }));
  box.querySelectorAll("[data-void]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Void this ticket? It will no longer work at the door.")) return;
    const res = await authed("void_ticket", { p_ticket_id: b.getAttribute("data-void") }).catch((err) => ({ ok: false, message: err.message }));
    if (!res.ok) { toast(res.message || "Could not void."); return; }
    loadTickets();
  }));
  box.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Delete this ticket permanently? This is recorded in the activity log.")) return;
    const res = await authed("delete_ticket", { p_ticket_id: b.getAttribute("data-del") }).catch((err) => ({ ok: false, message: err.message }));
    if (!res.ok) { toast(res.message || "Could not delete."); return; }
    loadTickets();
  }));
}

async function exportCsv() {
  const e = activeEvent(); if (!e) return;
  let r;
  try { r = await authed("export_tickets", { p_event_id: e.id }); }
  catch (err) { toast(err.message); return; }
  if (!r.ok) { toast(r.message || "Export failed."); return; }
  const rows = [["code", "verify_code", "type", "price", "buyer", "phone", "seller", "paid", "checked_in_at", "voided", "sold_at"]];
  (r.tickets || []).forEach((t) => rows.push([t.code, t.verify_code, t.type, t.price, t.buyer, t.phone, t.seller, t.paid, t.checked_in_at || "", t.voided, t.sold_at]));
  const csv = rows.map((row) => row.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = e.code_prefix + "-tickets.csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------------- door ---------------- */
let scanStream = null, scanTimer = null;
function renderDoor() {
  fillEventSelect($("doorEvent"));
  $("doorResult").classList.add("hidden");
  updateDoorCount();
}
async function updateDoorCount() {
  const e = activeEvent(); if (!e) return;
  try {
    const a = await authed("analytics", { p_event_id: e.id });
    if (a.ok) $("doorCount").textContent = a.checked_in + " checked in • " + a.sold + " sold";
  } catch (err) { /* count is a nicety */ }
}
function doorShow(status, message, sub) {
  const box = $("doorResult");
  box.className = "door-result " + (status === "valid" ? "valid" : status === "already_used" ? "used" : "bad");
  box.innerHTML = esc(message) + (sub ? `<span class="sub">${esc(sub)}</span>` : "");
  box.classList.remove("hidden");
}
async function doCheckin(code, verify) {
  code = (code || "").trim().toUpperCase(); verify = (verify || "").trim();
  if (!code) { doorShow("bad", "Enter or scan a ticket code."); return; }
  let r;
  try { r = await authed("checkin", { p_code: code, p_verify_code: verify }); }
  catch (err) { doorShow("bad", err.message); return; }
  let firstIn = null;
  if (r.status === "already_used" && r.checked_in_at) {
    firstIn = "First let in " + new Date(r.checked_in_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) +
      (r.checked_in_by ? " by " + r.checked_in_by : "");
  }
  const sub = [r.buyer_name, r.type_name, r.paid === false ? "UNPAID" : null, firstIn].filter(Boolean).join(" • ");
  doorShow(r.status, r.message || r.status, sub);
  if (r.status === "valid") { $("doorCode").value = ""; $("doorVerify").value = ""; }
  updateDoorCount();
}

/* Camera scanning: BarcodeDetector where available (Chrome/Android),
   jsQR fallback (Safari). Manual entry is always visible below. */
async function startScan() {
  const video = $("scanVideo");
  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  } catch (e) {
    toast("Camera not available — type the code instead. (On iPhone, open the app from its home-screen icon or Safari and allow camera access.)", 4200);
    return;
  }
  video.srcObject = scanStream;
  video.classList.remove("hidden"); $("scanStop").classList.remove("hidden"); $("scanBtn").classList.add("hidden");
  await video.play().catch(() => {});
  const detector = ("BarcodeDetector" in window) ? new window.BarcodeDetector({ formats: ["qr_code"] }) : null;
  if (!detector && !(await loadVendor("vendor/jsQR.min.js", "jsQR"))) {
    toast("Camera scanning is not available here — type the code instead.", 4200);
  }
  const cv = document.createElement("canvas");
  const tick = async () => {
    if (!scanStream) return;
    try {
      let raw = "";
      if (detector) {
        const codes = await detector.detect(video);
        if (codes && codes.length) raw = codes[0].rawValue || "";
      } else if (window.jsQR && video.readyState >= 2) {
        cv.width = video.videoWidth; cv.height = video.videoHeight;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(video, 0, 0);
        const img = ctx.getImageData(0, 0, cv.width, cv.height);
        const found = window.jsQR(img.data, img.width, img.height);
        if (found) raw = found.data || "";
      }
      if (raw) {
        const parts = raw.split("|");
        stopScan();
        await doCheckin(parts[0], parts[1] || "");
        return;
      }
    } catch (e) { /* keep scanning */ }
    scanTimer = setTimeout(tick, 250);
  };
  tick();
}
function stopScan() {
  if (scanTimer) clearTimeout(scanTimer); scanTimer = null;
  if (scanStream) { scanStream.getTracks().forEach((t) => t.stop()); scanStream = null; }
  $("scanVideo").classList.add("hidden"); $("scanStop").classList.add("hidden"); $("scanBtn").classList.remove("hidden");
}

/* ---------------- cash-up ---------------- */
async function renderCashup() {
  fillEventSelect($("cashEvent"));
  const e = activeEvent(); const box = $("cashBox");
  if (!e) { box.innerHTML = ""; return; }
  let r;
  try { r = await authed("cash_up", { p_event_id: e.id }); }
  catch (err) { box.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`; return; }
  if (!r.ok) { box.innerHTML = `<div class="card"><p class="muted">${esc(r.message || "")}</p></div>`; return; }
  if (!r.rows.length) { box.innerHTML = "<div class='card'><p class='muted'>No sales yet for this event.</p></div>"; return; }
  const totCash = r.rows.reduce((s, x) => s + Number(x.expected_cash), 0);
  const totOwed = r.rows.reduce((s, x) => s + Number(x.still_owed), 0);
  window.__lastCash = { eventName: e.name, rows: r.rows, totCash, totOwed };
  box.innerHTML = `<div class="card"><h3>Cash-up — ${esc(e.name)}</h3>` +
    r.rows.map((x) => `<div class="breakdown-row"><span>${esc(x.seller)}<br>
      <span class="muted tiny">${x.tickets_sold} sold • ${x.checked_in} checked in</span></span>
      <strong>${money(x.expected_cash)}${Number(x.still_owed) ? `<br><span class="muted tiny">still owed ${money(x.still_owed)}</span>` : ""}</strong></div>`).join("") +
    `<div class="breakdown-row"><span><strong>Total cash expected</strong></span><strong>${money(totCash)}</strong></div>
     <div class="breakdown-row"><span>Total still owed</span><strong>${money(totOwed)}</strong></div></div>
     <p class="muted tiny">Expected cash = tickets each seller marked PAID. Count each seller's cash against their line before they leave.</p>`;
}

/* Print cash-up: build a clean sheet on screen first (never a blank print),
   with a Back button that always works. */
function openPrintSheet() {
  const c = window.__lastCash;
  if (!c) { toast("Nothing to print yet \u2014 no sales for this event."); return; }
  const now = new Date().toLocaleString();
  $("printSheetBody").innerHTML = `<h2 style="margin:0 0 4px">${esc((session && session.tenant && session.tenant.business_name) || "G Pass")}</h2>
    <h3 style="margin:0 0 2px">Cash-up \u2014 ${esc(c.eventName)}</h3>
    <p class="muted" style="margin:0 0 14px">Printed ${esc(now)}</p>` +
    c.rows.map((x) => `<div class="breakdown-row"><span>${esc(x.seller)}<br>
      <span class="muted tiny">${x.tickets_sold} sold \u2022 ${x.checked_in} checked in</span></span>
      <strong>${money(x.expected_cash)}${Number(x.still_owed) ? `<br><span class="muted tiny">still owed ${money(x.still_owed)}</span>` : ""}</strong></div>`).join("") +
    `<div class="breakdown-row"><span><strong>Total cash expected</strong></span><strong>${money(c.totCash)}</strong></div>
     <div class="breakdown-row"><span>Total still owed</span><strong>${money(c.totOwed)}</strong></div>
     <p class="muted tiny">Expected cash = tickets each seller marked PAID. Count each seller's cash against their line before they leave.</p>`;
  $("printSheet").classList.remove("hidden");
  // Wire the sheet's own buttons directly on the live elements every time it
  // opens — dismissal can never be lost to a stale load-time wiring.
  $("closePrintBtn").onclick = () => $("printSheet").classList.add("hidden");
  $("doPrintBtn").onclick = () => window.print();
  window.scrollTo(0, 0);
}
/* Guarded wiring: if the page shell is an older cached copy without these
   elements, skip instead of killing the whole script (mixed-version safety). */
const onEl = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };
onEl("printCashBtn", "click", openPrintSheet);
onEl("doPrintBtn", "click", () => window.print());
onEl("closePrintBtn", "click", () => $("printSheet").classList.add("hidden"));
/* Capture-phase delegation: any [data-close-print] tap closes the sheet,
   ahead of every other handler — the exit can never be swallowed. */
document.addEventListener("click", (e) => {
  if (e.target && e.target.closest && e.target.closest("[data-close-print]")) {
    $("printSheet").classList.add("hidden");
  }
}, true);
document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => go(b.getAttribute("data-back"))));

/* ---------------- events admin ---------------- */
function renderEvents() {
  const box = $("eventsList");
  box.innerHTML = eventsCache.map((e) => `
    <div class="ticket-row">
      <div style="font-weight:800">${esc(e.name)} ${e.is_active ? "" : `<span class="chip void">Closed</span>`}</div>
      <div class="muted">${esc([fmtDate(e.event_date), e.venue, e.code_prefix].filter(Boolean).join(" • "))}</div>
      <div class="row-actions">
        <button class="btn" data-edit="${e.id}">Edit</button>
        <button class="btn" data-types="${e.id}">Ticket types</button>
        <button class="btn" data-use="${e.id}">Make active</button>
      </div>
    </div>`).join("") || "<p class='muted'>No events yet — create the first one below.</p>";
  box.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => fillEventForm(b.getAttribute("data-edit"))));
  box.querySelectorAll("[data-types]").forEach((b) => b.addEventListener("click", () => openTypes(b.getAttribute("data-types"))));
  box.querySelectorAll("[data-use]").forEach((b) => b.addEventListener("click", () => {
    activeEventId = b.getAttribute("data-use"); syncEventSelects(); toast("Active event changed.");
  }));
}

function fillExtras(e) {
  $("evTarget").value = e && e.target_amount != null ? e.target_amount : "";
  $("evPlanPct").value = e && e.payment_plan_pct != null ? e.payment_plan_pct : "";
  const qs = e && Array.isArray(e.checkout_questions) ? e.checkout_questions : [];
  $("evQ1").value = qs[0] || ""; $("evQ2").value = qs[1] || ""; $("evQ3").value = qs[2] || "";
}
async function saveExtras(eventId) {
  const questions = [$("evQ1").value, $("evQ2").value, $("evQ3").value].map((s) => s.trim()).filter(Boolean);
  try {
    await authed("update_event_extras", {
      p_event_id: eventId,
      p_target_amount: $("evTarget").value ? Number($("evTarget").value) : null,
      p_payment_plan_pct: $("evPlanPct").value ? Number($("evPlanPct").value) : null,
      p_checkout_questions: questions
    });
  } catch (e) { /* extras are best-effort; the event itself saved */ }
}
function fillEventForm(id) {
  const e = eventsCache.find((x) => x.id === id); if (!e) return;
  activeEventId = id;
  $("eventFormTitle").textContent = "Edit event";
  $("evId").value = e.id; $("evName").value = e.name || ""; $("evPresenter").value = e.presenter || "";
  $("evPrefix").value = e.code_prefix || ""; $("evPrefix").disabled = true; // prefix is baked into issued codes
  $("evDate").value = e.event_date || ""; $("evStart").value = e.start_time || ""; $("evEnd").value = e.end_time || "";
  $("evVenue").value = e.venue || ""; $("evCapacity").value = e.capacity || "";
  flyerDataUrl = e.flyer_url || ""; flyerTouched = false;
  $("evFlyerPreview").classList.toggle("hidden", !e.flyer_url);
  if (e.flyer_url) $("evFlyerPreview").src = e.flyer_url;
  if ($("evFlyerNote")) $("evFlyerNote").classList.add("hidden");
  $("evFlyerRemove").classList.toggle("hidden", !e.flyer_url);
  $("evCancel").classList.remove("hidden");
  fillExtras(e);
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}
function resetEventForm() {
  $("eventFormTitle").textContent = "New event";
  ["evId", "evName", "evPresenter", "evPrefix", "evDate", "evStart", "evEnd", "evVenue", "evCapacity"].forEach((id) => { $(id).value = ""; });
  $("evPrefix").disabled = false;
  flyerDataUrl = ""; flyerTouched = false;
  $("evFlyerPreview").classList.add("hidden"); $("evFlyerRemove").classList.add("hidden");
  if ($("evFlyerNote")) $("evFlyerNote").classList.add("hidden");
  $("evCancel").classList.add("hidden");
  fillExtras(null);
}

/* Flyer handling: the picked image is separated from any uniform border
   baked around the artwork (Taylor, 15 Dec 2026: "the code has to
   seperate it cleanly when a person uploads"), downscaled to max 1200px
   wide and sent as a data URL (simplest deploy path — no Storage bucket
   needed, and no schema change: the trimmed artwork itself is what the
   existing flyer_url column stores, so its aspect is known from the
   stored image at render). For a crisper poster, Taylor can instead
   upload the file to Supabase Storage and paste the public URL —
   update_event accepts any URL; a pasted URL bypasses this separation.
   The poster is only ever displayed at natural ratio (never cropped).
   EXIF orientation: the <img> decode applies it (image-orientation
   defaults to from-image), so naturalWidth/Height and the canvas draw
   are already the oriented artwork, exactly as the old flow relied on. */

/* Conservative border separation, pure and testable: given RGBA pixels,
   find the artwork rectangle inside a uniform/near-uniform or fully
   transparent border, or return null (store the image untouched).
   Guards, in order: at least three corners must agree on one border
   colour (artwork touching the edges, or a gradient border, disagrees
   and is left alone); a border row/column must be >=99.9% that colour
   (sparse artwork of a similar colour stops the scan, it is not eaten);
   the border must be meaningful on both of an opposite pair (a single
   design band is never trimmed); no side may trim past 40% of its
   dimension (a mostly-uniform image is left alone, not hollowed out);
   a 2px guard of border stays so JPEG halo at the artwork edge is
   never clipped. */
function flyerTrimRect(data, w, h) {
  if (!data || w < 40 || h < 40) return null;
  const px = (x, y) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
  const corner = (cx, cy) => { /* 3x3 average: one noisy pixel cannot veto */
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let y = Math.max(0, cy - 1); y <= Math.min(h - 1, cy + 1); y++)
      for (let x = Math.max(0, cx - 1); x <= Math.min(w - 1, cx + 1); x++) {
        const p = px(x, y); r += p[0]; g += p[1]; b += p[2]; a += p[3]; n++;
      }
    return [r / n, g / n, b / n, a / n];
  };
  const TOL = 18;
  const same = (p, q) => (p[3] <= 8 && q[3] <= 8) ||
    (p[3] > 240 && q[3] > 240 &&
     Math.abs(p[0] - q[0]) <= TOL && Math.abs(p[1] - q[1]) <= TOL && Math.abs(p[2] - q[2]) <= TOL);
  const corners = [corner(0, 0), corner(w - 1, 0), corner(0, h - 1), corner(w - 1, h - 1)];
  let bg = null;
  for (const c of corners) if (corners.filter((o) => same(c, o)).length >= 3) { bg = c; break; }
  if (!bg) return null;
  const isBg = (x, y) => same(px(x, y), bg);
  const rowBorder = (y, x0, x1) => {
    let miss = 0; const allow = Math.max(1, Math.floor((x1 - x0 + 1) * 0.001));
    for (let x = x0; x <= x1; x++) if (!isBg(x, y) && ++miss > allow) return false;
    return true;
  };
  const colBorder = (x, y0, y1) => {
    let miss = 0; const allow = Math.max(1, Math.floor((y1 - y0 + 1) * 0.001));
    for (let y = y0; y <= y1; y++) if (!isBg(x, y) && ++miss > allow) return false;
    return true;
  };
  const capX = Math.floor(w * 0.4), capY = Math.floor(h * 0.4);
  let top = 0; while (top < capY && rowBorder(top, 0, w - 1)) top++;
  let bottom = 0; while (bottom < capY && rowBorder(h - 1 - bottom, 0, w - 1)) bottom++;
  if (top >= capY || bottom >= capY) return null; /* border past the cap: suspicious, leave it */
  let left = 0; while (left < capX && colBorder(left, top, h - 1 - bottom)) left++;
  let right = 0; while (right < capX && colBorder(w - 1 - right, top, h - 1 - bottom)) right++;
  if (left >= capX || right >= capX) return null;
  const minY = Math.max(4, Math.round(h * 0.015)), minX = Math.max(4, Math.round(w * 0.015));
  const pairY = top >= minY && bottom >= minY, pairX = left >= minX && right >= minX;
  if (!pairY && !pairX) return null; /* no opposite pair: not a baked border */
  if (!pairY) { top = 0; bottom = 0; }
  if (!pairX) { left = 0; right = 0; }
  const guard = 2;
  const x = Math.max(0, left - guard), y = Math.max(0, top - guard);
  const width = w - x - Math.max(0, right - guard), height = h - y - Math.max(0, bottom - guard);
  if (width < w * 0.2 || height < h * 0.2) return null;
  return { x, y, width, height };
}
window.__flyerTrimRect = flyerTrimRect; /* verify handle, like __loadVendor */

function handleFlyerFile(file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) { showErr("evError", "That file is not an image."); return; }
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1200 / img.naturalWidth);
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.naturalWidth * scale);
    cv.height = Math.round(img.naturalHeight * scale);
    const ctx = cv.getContext("2d");
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    /* Separate the artwork from a baked border before storage; the
       preview below shows exactly what will be stored. A canvas the
       browser will not read back (should not happen for a local file)
       falls through untrimmed rather than losing the flyer. */
    let out = cv, trimmed = false;
    try {
      const rect = flyerTrimRect(ctx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height);
      if (rect && (rect.width < cv.width || rect.height < cv.height)) {
        const cut = document.createElement("canvas");
        cut.width = rect.width; cut.height = rect.height;
        cut.getContext("2d").drawImage(cv, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
        out = cut; trimmed = true;
      }
    } catch (e) { /* unreadable canvas: store untrimmed */ }
    /* Transparency inside the artwork survives: JPEG would flatten it
       onto black, so an alpha flyer stores as WebP (PNG where WebP
       encode is unsupported). Opaque artwork keeps the house JPEG. */
    let hasAlpha = false;
    try {
      const d = out.getContext("2d").getImageData(0, 0, out.width, out.height).data;
      for (let i = 3; i < d.length; i += 16) if (d[i] < 250) { hasAlpha = true; break; }
    } catch (e) { /* assume opaque */ }
    if (hasAlpha) {
      flyerDataUrl = out.toDataURL("image/webp", 0.9);
      if (!flyerDataUrl.startsWith("data:image/webp")) flyerDataUrl = out.toDataURL("image/png");
    } else {
      flyerDataUrl = out.toDataURL("image/jpeg", 0.86);
    }
    flyerTouched = true;
    $("evFlyerPreview").src = flyerDataUrl;
    $("evFlyerPreview").classList.remove("hidden");
    $("evFlyerRemove").classList.remove("hidden");
    const note = $("evFlyerNote");
    if (note) {
      note.textContent = trimmed
        ? "Border trimmed — the artwork itself fills the frame."
        : "Artwork fills the frame as uploaded.";
      note.classList.remove("hidden");
    }
    URL.revokeObjectURL(img.src);
  };
  img.onerror = () => showErr("evError", "Could not read that image.");
  img.src = URL.createObjectURL(file);
}

async function saveEvent(ev) {
  ev.preventDefault();
  showErr("evError", "");
  const id = $("evId").value;
  const flyerArg = flyerTouched ? flyerDataUrl : null; // null = leave unchanged on edit
  let r;
  try {
    if (id) {
      r = await authed("update_event", {
        p_event_id: id, p_name: $("evName").value.trim(), p_presenter: $("evPresenter").value.trim(),
        p_event_date: $("evDate").value || null, p_start_time: $("evStart").value.trim(),
        p_end_time: $("evEnd").value.trim(), p_venue: $("evVenue").value.trim(),
        p_capacity: $("evCapacity").value ? Number($("evCapacity").value) : null,
        p_flyer_url: flyerArg, p_is_active: true
      });
    } else {
      if (!$("evPrefix").value.trim()) { showErr("evError", "Give the event a code prefix, e.g. RR26."); return; }
      r = await authed("create_event", {
        p_name: $("evName").value.trim(), p_presenter: $("evPresenter").value.trim(),
        p_code_prefix: $("evPrefix").value.trim(), p_event_date: $("evDate").value || null,
        p_start_time: $("evStart").value.trim(), p_end_time: $("evEnd").value.trim(),
        p_venue: $("evVenue").value.trim(),
        p_capacity: $("evCapacity").value ? Number($("evCapacity").value) : null,
        p_flyer_url: flyerDataUrl || null
      });
    }
  } catch (err) { showErr("evError", err.message); return; }
  if (!r.ok) { showErr("evError", r.message || "Could not save the event."); return; }
  const savedId = id || r.id;
  if (savedId) await saveExtras(savedId);
  toast("Event saved.");
  resetEventForm();
  await refreshEvents();
  if (!id && r.id) activeEventId = r.id;
  renderEvents();
}

/* ticket types editor */
let typesEventId = null;
function openTypes(eventId) {
  typesEventId = eventId;
  const e = eventsCache.find((x) => x.id === eventId); if (!e) return;
  $("typesEventName").textContent = e.name;
  $("typesBox").classList.remove("hidden");
  $("typesList").innerHTML = (e.types || []).map((t) => `
    <div class="breakdown-row"><span>${esc(t.name)} — ${money(t.price)}${t.capacity ? " • cap " + t.capacity : ""}${t.is_addon ? " • add-on" : ""}${t.is_active ? "" : " • off"}</span>
    <button class="btn small" data-tyedit="${t.id}">Edit</button></div>`).join("");
  $("typesList").querySelectorAll("[data-tyedit]").forEach((b) => b.addEventListener("click", () => {
    const t = (e.types || []).find((x) => x.id === b.getAttribute("data-tyedit"));
    if (!t) return;
    $("tyId").value = t.id; $("tyName").value = t.name; $("tyPrice").value = t.price; $("tyCapacity").value = t.capacity || "";
    $("tyAddon").checked = !!t.is_addon;
  }));
  window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
}
async function saveType(ev) {
  ev.preventDefault();
  showErr("tyError", "");
  let r;
  try {
    r = await authed("upsert_ticket_type", {
      p_event_id: typesEventId, p_type_id: $("tyId").value || null,
      p_name: $("tyName").value.trim(), p_price: Number($("tyPrice").value || 0),
      p_capacity: $("tyCapacity").value ? Number($("tyCapacity").value) : null, p_is_active: true,
      p_is_addon: $("tyAddon").checked
    });
  } catch (err) { showErr("tyError", err.message); return; }
  if (!r.ok) { showErr("tyError", r.message || "Could not save."); return; }
  $("tyId").value = ""; $("tyName").value = ""; $("tyPrice").value = ""; $("tyCapacity").value = ""; $("tyAddon").checked = false;
  toast("Ticket type saved.");
  await refreshEvents(); openTypes(typesEventId);
  if (currentScreen === "issue") fillIssueTypes();
}

/* ---------------- settings & team ---------------- */
async function renderSettings() {
  $("profileLine").textContent = session.member.name + " • " + session.member.role;
  $("setBiz").value = session.tenant.business_name || "";
  $("setWhatsapp").value = session.tenant.owner_whatsapp || "";
  $("setBank").value = session.tenant.bank_details || "";
  $("setCardLink").value = session.tenant.card_link || "";
  $("shopLink").textContent = shopUrl();
  renderThemeGrid();
  $("licenceLine").textContent = session.grace
    ? "Licence has ENDED — you are in read-only grace. Contact your provider to renew."
    : "Licence active" + (session.tenant.licence_expires ? " until " + session.tenant.licence_expires : "") + ". Renewals are handled by your provider.";
  loadTeam();
}
async function loadTeam() {
  let r;
  try { r = await authed("list_team", {}); } catch (e) { return; }
  if (!r.ok) return;
  $("teamList").innerHTML = (r.members || []).map((m) => `
    <div class="breakdown-row"><span>${esc(m.name)} <span class="role-pill ${esc(m.role)}">${esc(m.role)}</span>
      ${m.active ? "" : `<span class="chip void">Off</span>`}</span>
      ${m.role !== "owner" ? `<span>
        <button class="btn small" data-pin="${m.id}" data-name="${esc(m.name)}">Reset PIN</button>
        <button class="btn small" data-toggle="${m.id}" data-active="${m.active}">${m.active ? "Disable" : "Enable"}</button>
        <button class="btn small" data-remove="${m.id}" data-name="${esc(m.name)}">Remove</button></span>` : ""}
    </div>`).join("");
  $("teamList").querySelectorAll("[data-pin]").forEach((b) => b.addEventListener("click", async () => {
    const pin = prompt("New PIN for " + b.getAttribute("data-name") + " (4–6 digits):");
    if (!pin) return;
    const res = await authed("reset_member_pin", { p_member_id: b.getAttribute("data-pin"), p_new_pin: pin.trim() }).catch((e) => ({ ok: false, message: e.message }));
    toast(res.ok ? "PIN reset." : (res.message || "Could not reset PIN."));
  }));
  $("teamList").querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", async () => {
    const m = (r.members || []).find((x) => x.id === b.getAttribute("data-toggle"));
    const res = await authed("update_member", { p_member_id: m.id, p_name: m.name, p_role: m.role, p_active: !(b.getAttribute("data-active") === "true") }).catch((e) => ({ ok: false, message: e.message }));
    if (!res.ok) toast(res.message || "Could not update."); else loadTeam();
  }));
  $("teamList").querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Remove " + b.getAttribute("data-name") + " from the team? Their past sales stay on record under their name.")) return;
    const res = await authed("remove_member", { p_member_id: b.getAttribute("data-remove") }).catch((e) => ({ ok: false, message: e.message }));
    if (!res.ok) toast(res.message || "Could not remove."); else loadTeam();
  }));
}

/* ---------------- audit ---------------- */
async function renderAudit() {
  const box = $("auditList");
  box.innerHTML = "<p class='muted'>Loading…</p>";
  let r;
  try { r = await authed("audit_list", { p_limit: 150 }); }
  catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; return; }
  if (!r.ok) { box.innerHTML = `<p class="muted">${esc(r.message || "")}</p>`; return; }
  if (!r.entries.length) { box.innerHTML = "<p class='muted'>Nothing recorded yet.</p>"; return; }
  box.innerHTML = r.entries.map((e) => `
    <div class="audit-row"><strong>${esc(e.action.replace(/_/g, " "))}</strong> — ${esc(e.member || "system")}
      <br><span class="muted tiny">${new Date(e.at).toLocaleString()} ${e.detail && e.detail.code ? "• " + esc(e.detail.code) : ""}${e.detail && e.detail.buyer ? "• " + esc(e.detail.buyer) : ""}</span></div>`).join("");
}

/* ---------------- wiring ---------------- */
function wire() {
  wireHomeMenu();
  wireHomeSearch();
  $("pinGo").addEventListener("click", doLogin);
  $("pinInput").addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
  $("pinBack").addEventListener("click", () => { $("pinBox").classList.add("hidden"); });
  $("forgotPin").addEventListener("click", () => {
    $("pinBox").classList.add("hidden"); $("teamPicker").innerHTML = "";
    $("loginSub").textContent = "Owner PIN recovery";
    $("recoverForm").classList.remove("hidden");
  });
  $("recoverBack").addEventListener("click", bootLogin);
  $("claimForm").addEventListener("submit", doClaim);
  $("recoverForm").addEventListener("submit", doRecover);
  $("recoveryDone").addEventListener("click", enterApp);

  $("menuBtn").addEventListener("click", () => $("menu").classList.toggle("hidden"));
  document.addEventListener("click", (e) => {
    if (!$("menu").classList.contains("hidden") && !$("menu").contains(e.target) && e.target !== $("menuBtn") && !$("menuBtn").contains(e.target)) {
      $("menu").classList.add("hidden");
    }
  });
  $("menu").querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.getAttribute("data-go"))));
  $("switchUser").addEventListener("click", () => { session = null; saveSession(); location.reload(); });
  $("logoutBtn").addEventListener("click", async () => {
    const tok = session && session.token;
    session = null; saveSession();
    if (tok) { try { await rpc("logout", { p_token: tok }); } catch (e) {} }
    location.reload();
  });

  $("sheetClose").addEventListener("click", closeSheet);
  $("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) closeSheet(); });
  $("sheet").querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
    const act = b.getAttribute("data-act");
    closeSheet();
    if (act === "issue") go("issue");
    if (act === "tickets") go("tickets");
    if (act === "door") go("door");
    if (act === "cashup") go("cashup");
    if (act === "edit") { go("events"); setTimeout(() => fillEventForm(sheetEvent.id), 60); }
  }));

  $("qtyMinus").addEventListener("click", () => { issueQty = Math.max(1, issueQty - 1); updateIssueTotal(); });
  $("qtyPlus").addEventListener("click", () => { issueQty = Math.min(20, issueQty + 1); updateIssueTotal(); });
  $("issueEvent").addEventListener("change", () => { fillIssueTypes(); updateIssueTotal(); });
  $("issueBtn").addEventListener("click", doIssue);

  let searchTimer;
  $("ticketsSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadTickets, 350); });
  $("exportBtn").addEventListener("click", exportCsv);

  $("checkinBtn").addEventListener("click", () => doCheckin($("doorCode").value, $("doorVerify").value));
  $("scanBtn").addEventListener("click", startScan);
  $("scanStop").addEventListener("click", stopScan);

  $("cashEvent").addEventListener("change", renderCashup);

  $("eventForm").addEventListener("submit", saveEvent);
  $("evCancel").addEventListener("click", resetEventForm);
  $("evFlyer").addEventListener("change", (e) => handleFlyerFile(e.target.files[0]));
  $("evFlyerRemove").addEventListener("click", () => {
    flyerDataUrl = ""; flyerTouched = true;
    $("evFlyerPreview").classList.add("hidden"); $("evFlyerRemove").classList.add("hidden");
    if ($("evFlyerNote")) $("evFlyerNote").classList.add("hidden");
  });
  $("typeForm").addEventListener("submit", saveType);

  $("memberForm").addEventListener("submit", async (ev) => {
    ev.preventDefault(); showErr("mbError", "");
    let r;
    try {
      r = await authed("add_member", { p_name: $("mbName").value.trim(), p_role: $("mbRole").value, p_pin: $("mbPin").value.trim() });
    } catch (err) { showErr("mbError", err.message); return; }
    if (!r.ok) { showErr("mbError", r.message || "Could not add member."); return; }
    $("mbName").value = ""; $("mbPin").value = "";
    toast("Team member added."); loadTeam();
  });
  $("cpBtn").addEventListener("click", async () => {
    showErr("cpError", "");
    let r;
    try { r = await authed("change_my_pin", { p_old_pin: $("cpOld").value.trim(), p_new_pin: $("cpNew").value.trim() }); }
    catch (err) { showErr("cpError", err.message); return; }
    if (!r.ok) { showErr("cpError", r.message || "Could not change PIN."); return; }
    $("cpOld").value = ""; $("cpNew").value = ""; toast("PIN changed.");
  });
  $("setSave").addEventListener("click", async () => {
    let r;
    try { r = await authed("update_settings", { p_business_name: $("setBiz").value.trim(), p_owner_whatsapp: $("setWhatsapp").value.trim() }); }
    catch (err) { toast(err.message); return; }
    if (!r.ok) { toast(r.message || "Could not save."); return; }
    try {
      const rb = await authed("update_payment_details", { p_bank_details: $("setBank").value, p_card_link: $("setCardLink").value.trim() });
      if (!rb.ok) { toast(rb.message || "Bank details could not be saved."); return; }
    } catch (err) { toast(err.message); return; }
    session.tenant.business_name = $("setBiz").value.trim();
    session.tenant.owner_whatsapp = $("setWhatsapp").value.trim();
    session.tenant.bank_details = $("setBank").value;
    session.tenant.card_link = $("setCardLink").value.trim();
    saveSession();
    $("bizName").textContent = session.tenant.business_name || "G Pass";
    toast("Settings saved.");
  });

  $("ticketClose").addEventListener("click", () => $("ticketModal").classList.add("hidden"));
  $("ticketBackIssue").addEventListener("click", () => { $("ticketModal").classList.add("hidden"); go("issue"); });
  $("ticketCal").addEventListener("click", () => { if (currentTicket) icsFor(currentTicket.event); });
  $("ticketTransfer").addEventListener("click", async () => {
    if (!currentTicket || !currentTicket.ticket) return;
    const tk = currentTicket.ticket;
    if (!tk.id) { toast("Open this ticket from Tickets & sales to transfer it."); return; }
    const name = prompt("Transfer to — new holder's full name:");
    if (!name) return;
    const phone = prompt("New holder's WhatsApp number (optional):", "") || "";
    let r;
    try { r = await authed("transfer_ticket", { p_ticket_id: tk.id, p_new_name: name.trim(), p_new_phone: phone.trim() }); }
    catch (e) { toast(e.message); return; }
    if (!r.ok) { toast(r.message || "Could not transfer."); return; }
    const nt = (r.tickets || [])[0] || {};
    toast("Transferred. New code: " + nt.code + " — the old ticket no longer works.");
    openTicket(currentTicket.event, { id: null, code: nt.code, verify_code: nt.verify_code,
      type_name: nt.type_name || tk.type_name, price: nt.price != null ? nt.price : tk.price,
      paid: tk.paid, buyer_name: name.trim(), seller_name: session.member.name });
    loadTickets();
  });
  $("themeFab").addEventListener("click", toggleTheme);
  applyTheme(document.documentElement.dataset.theme || "day");
  if (session && session.tenant) applySkin(session.tenant.theme || "showstopper");
  $("openShopBtn").addEventListener("click", openShop);
  $("hostBtn").addEventListener("click", () => {
    $("signupForm").classList.toggle("hidden");
  });
  $("signupForm").addEventListener("submit", submitSignup);
  $("shopBack").addEventListener("click", () => {
    $("shopScreen").classList.add("hidden");
    if (session && session.token) { $("app").classList.remove("hidden"); }
    else { $("loginScreen").classList.remove("hidden"); bootLogin(); }
  });
  $("shopForm").addEventListener("submit", submitShopOrder);
  // Ticket detail sheet: backdrop + Done close it; its stepper is the cart.
  document.querySelectorAll("[data-close-type-sheet]").forEach((el) => el.addEventListener("click", closeShopTypeSheet));
  const tsMinus = $("shopTypeSheetMinus"), tsPlus = $("shopTypeSheetPlus");
  if (tsMinus) tsMinus.addEventListener("click", () => setShopTypeSheetQty(-1, tsMinus));
  if (tsPlus) tsPlus.addEventListener("click", () => setShopTypeSheetQty(1, tsPlus));
  $("shopCalBtn").addEventListener("click", () => { if (lastShopOrder) icsFor(lastShopOrder.event); });
  /* Confirmation ticket tilt (premium pattern, micro): the confirmation
     leans a few degrees toward the pointer and settles flat on leave —
     the same tilt language as the deck. */
  const doneBox = $("shopDone");
  if (doneBox) {
    doneBox.addEventListener("pointermove", (e) => {
      if (reducedMotion()) return;
      const r = doneBox.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      doneBox.style.setProperty("--ry", (px * 8).toFixed(2) + "deg");
      doneBox.style.setProperty("--rx", (-py * 8).toFixed(2) + "deg");
    });
    doneBox.addEventListener("pointerleave", () => {
      doneBox.style.setProperty("--rx", "0deg");
      doneBox.style.setProperty("--ry", "0deg");
    });
  }
  $("shopAgain").addEventListener("click", () => { $("shopDone").classList.add("hidden"); openShop(); });
  $("shopCopyBank").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("shopBank").textContent); toast("Bank details copied."); }
    catch (e) { toast("Copy failed — long-press the bank details to copy them."); }
  });
  $("shopBankApp").addEventListener("click", () => {
    /* Best-effort: copy the transfer details first, then the link opens the
       store page (which shows "Open" when the banking app is installed). */
    try {
      if (lastShopBankCopy && navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(lastShopBankCopy).catch(() => {});
    } catch (e) { /* best-effort only */ }
  });
  $("shopLinkCopy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(shopUrl()); toast("Shop link copied."); }
    catch (e) { toast("Copy failed — the link is shown above."); }
  });
  $("ticketDownload").addEventListener("click", downloadTicketImage);
}


/* ---------------- theme (day / night) ---------------- */
function applyTheme(name) {
  document.documentElement.dataset.theme = name;
  try { localStorage.setItem("to_theme", name); } catch (e) {}
  $("themeIconMoon").classList.toggle("hidden", name === "night");
  $("themeIconSun").classList.toggle("hidden", name !== "night");
}
function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === "night" ? "day" : "night");
}

/* ---------------- store skins (per-tenant theme — "the mall") ---------------- */
const SKINS = [
  { key: "showstopper", name: "Show Stopper", dots: ["#F05537", "#0B0B0B", "#FFB703"] },
  { key: "noir", name: "Noir Glass", dots: ["#FFFFFF", "#0B0B0F", "#FF5A36"] },
  { key: "premiere", name: "Premiere Gold", dots: ["#E9BC55", "#060505", "#F5EFE6"] },
  { key: "fintech", name: "Clean Fintech", dots: ["#7C3AED", "#3B82F6", "#F6F7FB"] },
  { key: "gold", name: "Midnight Gold", dots: ["#D9A441", "#0A0806", "#F3EBDD"] },
  { key: "pop", name: "Poster Pop", dots: ["#0E7C86", "#E85D1F", "#F2B035"] },
  { key: "sunset", name: "Island Sunset", dots: ["#FF5E7E", "#FF9E4F", "#2A1A4A"] },
  { key: "navy", name: "Royal Navy", dots: ["#0F2B52", "#C9A24B", "#F7F3EA"] },
  { key: "mono", name: "Minimal Mono", dots: ["#111111", "#FFFFFF", "#E8E8E8"] },
];
/* Show Stopper is the default face (15 Dec 2026): the show-stopper
   image's world — near-black field, coral ticket, glow. Candy is
   retired: a stored or tenant "candy" resolves to Show Stopper, and
   any unknown or missing key falls back to it too. */
function resolveSkin(key) {
  if (key === "candy") return "showstopper";
  return SKINS.some((s) => s.key === key) ? key : "showstopper";
}
function applySkin(key) {
  document.documentElement.dataset.skin = resolveSkin(key);
  try { localStorage.setItem("to_skin", document.documentElement.dataset.skin); } catch (e) {}
}
function renderThemeGrid() {
  const grid = $("themeGrid");
  if (!grid) return;
  const cur = resolveSkin(session && session.tenant && session.tenant.theme);
  grid.innerHTML = SKINS.map((s) => `
    <button type="button" class="theme-card ${s.key === cur ? "current" : ""}" data-skinpick="${s.key}">
      <span class="theme-dots">${s.dots.map((d) => `<span class="theme-dot" style="background:${d}"></span>`).join("")}</span>
      <span class="theme-name">${s.name}</span>
      ${s.key === cur ? `<span class="theme-cur">Current</span>` : ""}
    </button>`).join("");
  grid.querySelectorAll("[data-skinpick]").forEach((b) => b.addEventListener("click", () => pickSkin(b.dataset.skinpick)));
}
async function pickSkin(key) {
  /* Show Stopper degrades safely until the database whitelist learns
     it (supabase/migration-showstopper.sql, not yet applied): only
     that whitelist refusal (error "bad_theme") wears it here anyway
     and says so plainly — the shop never errors over its own
     default face. Any other failure (forbidden, network, …) keeps
     the plain error toast and does not apply locally, so the cause
     is never misattributed to the database update. */
  const wearLocally = () => {
    session.tenant.theme = key;
    try { localStorage.setItem("to_session", JSON.stringify(session)); } catch (e) {}
    applySkin(key);
    renderThemeGrid();
    toast("Show Stopper is on here — saving it for buyers needs the database update.", 4200);
  };
  try {
    const r = await authed("update_theme", { p_theme: key });
    if (!r.ok) {
      if (key === "showstopper" && r.error === "bad_theme") { wearLocally(); return; }
      toast(r.message || "Could not change the theme."); return;
    }
    session.tenant.theme = key;
    try { localStorage.setItem("to_session", JSON.stringify(session)); } catch (e) {}
    applySkin(key);
    renderThemeGrid();
    toast("Theme set — your shop wears it now.");
  } catch (e) {
    toast(e.message);
  }
}

/* ---------------- public home: events directory + sign-up ---------------- */
function goStore(slug) { location.href = location.pathname + "?s=" + encodeURIComponent(slug) + "&shop"; }
function goStoreTeam(slug) { location.href = location.pathname + "?s=" + encodeURIComponent(slug); }

function updateSteps(stage) {
  const bar = $("shopSteps"); if (!bar) return;
  const set = (n, cls) => {
    const el = bar.querySelector('[data-step="' + n + '"]'); if (!el) return;
    el.classList.toggle("on", cls === "on");
    el.classList.toggle("done", cls === "done");
  };
  if (stage === 3) { set(1, "done"); set(2, "done"); set(3, "on"); }
  else if (stage === 2) { set(1, "done"); set(2, "on"); set(3, ""); }
  else { set(1, "on"); set(2, ""); set(3, ""); }
}

/* Flyer tint sampler (the app's per-card tint mechanism): read the poster's
   dominant colour off an 8×8 canvas and hand {r, g, b, h, s, l} to the
   callback. One sampler feeds both the noir card tints and the deck panel's
   per-event glow, so every tint in the app comes from the same measurement. */
function rgbToHsl(r, g, b) {
  const rf = r / 255, gf = g / 255, bf = b / 255;
  const mx2 = Math.max(rf, gf, bf), mn2 = Math.min(rf, gf, bf);
  let h = 0, s = 0; const l = (mx2 + mn2) / 2;
  if (mx2 !== mn2) {
    const dd = mx2 - mn2;
    s = l > 0.5 ? dd / (2 - mx2 - mn2) : dd / (mx2 + mn2);
    if (mx2 === rf) h = (gf - bf) / dd + (gf < bf ? 6 : 0);
    else if (mx2 === gf) h = (bf - rf) / dd + 2;
    else h = (rf - gf) / dd + 4;
    h *= 60;
  }
  return { h, s, l };
}
/* One measurement per flyer, shared by every surface that asks (deck
   panel, noir card tints): the sampler used to re-fetch and re-decode the
   same flyer for each caller. Pending callers queue on the one load; a
   flyer that cannot be read resolves nobody and keeps the house tint,
   exactly as before. Capped so data-URL keys cannot grow without bound. */
const flyerTintCache = new Map();
function flyerTint(url, cb) {
  if (!url || typeof cb !== "function") return;
  const hit = flyerTintCache.get(url);
  if (hit) {
    if (hit.result) Promise.resolve().then(() => cb(hit.result));
    else if (!hit.done) hit.cbs.push(cb);
    return;
  }
  if (flyerTintCache.size >= 64) flyerTintCache.delete(flyerTintCache.keys().next().value);
  const entry = { cbs: [cb], result: null, done: false };
  flyerTintCache.set(url, entry);
  const finish = (result) => {
    entry.done = true; entry.result = result;
    const cbs = entry.cbs; entry.cbs = [];
    if (result) cbs.forEach((f) => f(result));
  };
  try {
    const im = new Image();
    if (!/^data:/.test(url)) im.crossOrigin = "anonymous";
    im.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = 8; c.height = 8;
        const x = c.getContext("2d"); if (!x) { finish(null); return; }
        x.drawImage(im, 0, 0, 8, 8);
        const d = x.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0, w = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]);
          if (mx < 36) continue;
          const wt = mx / 255;
          r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
        }
        if (!w) { finish(null); return; }
        r = Math.round(r / w); g = Math.round(g / w); b = Math.round(b / w);
        finish({ r, g, b, ...rgbToHsl(r, g, b) });
      } catch (e) { finish(null); /* image not readable: keep the house tint */ }
    };
    im.onerror = () => finish(null);
    im.src = url;
  } catch (e) { finish(null); /* keep the house tint */ }
}

function tintCard(el, url) {
  if (!el || !url) return;
  if (document.documentElement.dataset.skin !== "noir") return;
  flyerTint(url, (c) => {
    const h = Math.round(c.h);
    const s = Math.max(c.s, 0.7);
    const ll = Math.min(Math.max(c.l, 0.36), 0.52);
    /* Stub cards: the tint lands on the masked shell, never the outer
       card — a background on the outer would fill the notch cut-outs. */
    const target = el.querySelector(".stub-shell") || el;
    target.style.background = "linear-gradient(160deg, hsla(" + h + "," + Math.round(s * 100) + "%," + Math.round(ll * 100) + "%,0.9), hsla(" + h + "," + Math.round(s * 100) + "%," + Math.round(ll * 78) + "%,0.82) 58%, rgba(12,10,16,0.55))";
  });
}

/* Vertical ticket stub (Taylor, 13 Dec 2026; frame refinement 15 Dec):
   every event card — home deck, home swipe rail and buyer-shop swipe
   rail — is a portrait ticket stub whose top frame MEETS the artwork:
   the frame takes the flyer's own aspect ratio, so the flyer fills it
   edge-to-edge, whole, never cropped, stretched, covered or dimmed,
   with no blurred side fill (the ambient copy is gone). Below a dashed
   perforation with real half-round notches cut from both edges (a mask
   on .stub-shell, never painted dots) the bottom carries the event
   title and the Buy/Get Tickets control only, on a near-black base —
   organiser, date, venue and price live on the turntable panel and the
   order form, not on the stub. One builder for all three surfaces so
   the stub can never drift between them.
   Aspect is derived from the stored image at render (naturalWidth /
   naturalHeight; no schema field exists for it) and cached per URL, so
   a rebuild after search/filter frames instantly with no layout shift.
   Until a flyer first loads the frame holds the house default ratio.
   A flyer stored before upload separation existed may carry a baked
   border as part of the image; the frame meets that stored image, so
   the border remains until the organiser re-uploads.
   A flyer URL that fails to load falls back to the no-flyer monogram
   on the house frame (repair, 15 Dec 2026) — never a broken image.
   The failed URL is remembered for the session, so a rebuild after
   search/filter renders the monogram at once instead of retrying the
   dead URL on every surface; a fresh page load retries it, so a
   transient failure can still recover. */
const flyerAspectCache = new Map();
const flyerFailCache = new Set();
function eventStubHTML(e, opts) {
  /* The first two stubs are on screen (focused + peek); the rest of the
     line-up loads as it approaches. */
  const eager = (opts.idx || 0) <= 1;
  const broken = !!e.flyer_url && flyerFailCache.has(e.flyer_url);
  const ar = e.flyer_url && !broken ? flyerAspectCache.get(e.flyer_url) : null;
  const media = e.flyer_url && !broken
    ? `<img class="pick-flyer" src="${esc(e.flyer_url)}" alt="${esc(e.name)} flyer" ${eager ? 'loading="eager"' : 'loading="lazy"'} decoding="async">`
    : `<div class="pick-noimg" aria-hidden="true">${esc((e.name || "?").trim().charAt(0).toUpperCase())}</div>`;
  return `<div class="pick-card stub-card${opts.cls ? " " + opts.cls : ""}" ${opts.attrs}${ar ? ` style="--flyer-ar:${ar}"` : ""} role="button" tabindex="0" aria-label="${esc(opts.aria)}">
      <div class="stub-shell">
        <div class="stub-top"><div class="pick-media">${media}</div></div>
        <div class="stub-perf" aria-hidden="true"></div>
        <div class="pick-body stub-bottom">
          <div class="pick-title stub-title">${esc(e.name)}</div>
          <button type="button" class="pick-cta stub-cta" tabindex="-1">${opts.cta}</button>
        </div>
      ${opts.shade || ""}
      </div>
    </div>`;
}
/* Frame each stub to its flyer as the image lands: one CSS variable on
   the card, no measurement reads, no per-frame work. Cached aspects
   (above) mean only a flyer's first-ever load can move its frame, and
   bottoms stay aligned through it (tracks align to the bottom).
   A failed flyer swaps to the monogram in place: the aspect variable
   is removed (house frame returns), any cached aspect for the URL is
   dropped and the URL joins the session fail cache. The swap is
   one-shot and removes the <img>, so no error can loop; bottoms and
   perforations stay put (fixed bottom, flex-end tracks) — only the
   top steps back to the default frame, exactly as a no-flyer stub. */
function bindStubFlyers(root) {
  if (!root) return;
  root.querySelectorAll(".stub-card .pick-flyer").forEach((img) => {
    const card = img.closest(".stub-card");
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      const url = img.getAttribute("src");
      if (url) {
        flyerAspectCache.delete(url);
        if (flyerFailCache.size >= 64 && !flyerFailCache.has(url))
          flyerFailCache.delete(flyerFailCache.values().next().value);
        flyerFailCache.add(url);
      }
      if (card) card.style.removeProperty("--flyer-ar");
      const title = card ? card.querySelector(".stub-title") : null;
      const mono = document.createElement("div");
      mono.className = "pick-noimg";
      mono.setAttribute("aria-hidden", "true");
      mono.textContent = ((title && title.textContent) || "?").trim().charAt(0).toUpperCase() || "?";
      img.replaceWith(mono);
    };
    const apply = () => {
      if (settled) return;
      if (!img.naturalWidth || !img.naturalHeight) { fail(); return; }
      settled = true;
      const ar = Math.round((img.naturalWidth / img.naturalHeight) * 10000) / 10000;
      const url = img.getAttribute("src");
      if (flyerAspectCache.size >= 64 && !flyerAspectCache.has(url))
        flyerAspectCache.delete(flyerAspectCache.keys().next().value);
      flyerAspectCache.set(url, ar);
      if (card) card.style.setProperty("--flyer-ar", String(ar));
    };
    if (img.complete && img.naturalWidth) apply();
    else {
      img.addEventListener("load", apply, { once: true });
      img.addEventListener("error", fail, { once: true });
      /* Already finished and empty before binding (a cached 404):
         complete with no natural size is a failure, not a pending
         load — a deferred lazy flyer reports complete=false. */
      if (img.complete && img.getAttribute("src")) fail();
    }
  });
}

/* Direction 1 directory rows (23 Dec 2026): the home directory is a
   ranked list, four facts only — date, name, venue, price. Rows are
   keyed by event id, so search and finder filtering act per event
   (the old rail keyed by shop slug, which hid or showed every event
   of a shop together). The shop screen keeps its stub rail. */
function homeRowHTML(e) {
  const dt = e.event_date ? new Date(e.event_date + "T12:00:00") : null;
  const day = dt ? dt.getDate() : "";
  const mon = dt ? dt.toLocaleDateString("en-GB", { month: "short" }).toUpperCase() : "";
  const price = e.from_price != null ? (Number(e.from_price) === 0 ? "Free" : money(e.from_price)) : "";
  const meta = [e.venue || (e.business_name ? "Presented by " + e.business_name : ""), e.start_time].filter(Boolean).join(" · ");
  return `<article class="ev-row" data-store="${esc(e.slug)}" data-eid="${esc(e.id)}" role="button" tabindex="0" aria-label="Get tickets for ${esc(e.name)}">
      <div class="ev-row-date"><div class="ev-row-day">${day}</div><div class="ev-row-mon">${esc(mon)}</div></div>
      <div class="ev-row-main"><div class="ev-row-name">${esc(e.name)}</div>${meta ? `<div class="ev-row-meta">${esc(meta)}</div>` : ""}</div>
      ${price ? `<span class="ev-row-price">${esc(price)}</span>` : ""}
    </article>`;
}
function buildHomeRows(evs) {
  const box = $("homeEvents");
  if (!box) return;
  box.classList.add("ev-rows");
  box.innerHTML = `<p class="stage-label">All events</p>` +
    evs.map((e) => homeRowHTML(e)).join("") +
    `<p id="homeRowsEmpty" class="muted hidden" style="margin:6px 2px 10px">No events match — try another search or filter.</p>`;
  box.querySelectorAll(".ev-row").forEach((row) =>
    row.addEventListener("keydown", (ev2) => {
      if (ev2.key === "Enter" || ev2.key === " ") { ev2.preventDefault(); row.click(); }
    }));
}

/* The shelf guard (27 Dec 2026): a buyer surface lists an event only if it
   can honestly be sold today. Past-dated events (by the Trinidad calendar
   day) and events with no venue or start time never sit on the current
   shelf, whatever the record says. (Prices are the organiser's call: a
   TT$0 ticket can be a real free entry, so price alone never hides one.) The record is still corrected at source; this guard makes sure a
   stale or half-made record can never take an order meanwhile. */
function trinidadToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Port_of_Spain" }).format(new Date());
}
function sellableEvent(e) {
  if (!e || !e.event_date || String(e.event_date).slice(0, 10) < trinidadToday()) return false;
  return !!String(e.venue || "").trim() && !!String(e.start_time || "").trim();
}


/* ---------------- Stage home (27 Dec 2026) ----------------
   One stage for the next shows (up to five, the soonest first), then poster
   rails grouped by when. Every card opens that organiser's shop, the same
   door the directory rows use. Cards carry data-go-store, never data-store,
   so nothing counting the directory's [data-store] changes. Flyers are the
   event's own artwork, shown whole (contain) over a blur of themselves. */
let stageIndex = 0, stageTimer = null;
function homePriceText(e) {
  if (e.from_price == null) return "";
  return Number(e.from_price) === 0 ? "Free entry" : "from " + money(e.from_price);
}
function homeArtHTML(e, cls) {
  const f = e.flyer_url ? String(e.flyer_url) : "";
  if (!f) return `<span class="${cls} gp-art-none" aria-hidden="true"><img src="assets/g-pass-stub.svg" alt="" decoding="async"></span>`;
  return `<span class="${cls}"><span class="gp-art-blur" style="background-image:url('${esc(f)}')"></span><img class="gp-art-img" src="${esc(f)}" alt="Flyer for ${esc(e.name)}" decoding="async" loading="lazy"></span>`;
}
/* Interactive G Pass ticket (27 Dec 2026). The flat coral ticket Taylor picked,
   drawn inline so it can move: it tilts toward the finger or pointer, a soft
   light slides across with the tilt, and a tap tears the stub a little along
   the perforation and lets it settle back. Reduced motion: drawn still. */
const GP_TICKET_PATH = "M28,20 H454 A16,16 0 0 0 486,20 H632 Q644,20 644,32 V308 Q644,320 632,320 H486 A16,16 0 0 0 454,320 H28 Q16,320 16,308 V32 Q16,20 28,20 Z";
const GP_G_PATH = "M60,0 H270 Q330,0 330,60 V258 Q330,318 270,318 H60 Q0,318 0,258 V60 Q0,0 60,0 Z M101,236 L106,100 L307,102 L309,126 L303,131 L169,128 L170,205 L219,205 L223,220 L220,236 L170,235 L169,241 Z";
function gpTicketSVG(uid) {
  const id = (n) => n + "-" + uid;
  let dots = "";
  for (let y = 40; y <= 300; y += 13) dots += `<circle cx="470" cy="${y}" r="2.4"/>`;
  return `<svg class="gp-tix-svg" viewBox="0 0 660 340" role="img" aria-label="G Pass ticket">
    <defs>
      <linearGradient id="${id("c")}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FF7E61"/><stop offset=".55" stop-color="#F05537"/><stop offset="1" stop-color="#C83A21"/></linearGradient>
      <linearGradient id="${id("l")}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <clipPath id="${id("t")}"><path d="${GP_TICKET_PATH}"/></clipPath>
      <clipPath id="${id("b")}"><rect x="0" y="0" width="470" height="340"/></clipPath>
      <clipPath id="${id("s")}"><rect x="470" y="0" width="190" height="340"/></clipPath>
      <clipPath id="${id("g")}"><path d="${GP_G_PATH}" clip-rule="evenodd"/></clipPath>
      <pattern id="${id("h")}" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V22M11 0V22" stroke="#9BB0CF" stroke-width="1.3" opacity=".5"/></pattern>
      <pattern id="${id("h2")}" width="22" height="22" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><path d="M0 0V22M11 0V22" stroke="#9BB0CF" stroke-width="1.3" opacity=".5"/></pattern>
    </defs>
    <g class="gp-tix-body" clip-path="url(#${id("b")})">
      <path d="${GP_TICKET_PATH}" fill="url(#${id("c")})"/>
      <path d="${GP_TICKET_PATH}" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="2" transform="translate(330 170) scale(.965 .935) translate(-330 -170)"/>
      <g transform="translate(122 56) scale(.72)">
        <path d="${GP_G_PATH}" fill="#14142E" fill-rule="evenodd"/>
        <rect x="170" y="128" width="160" height="60" fill="#22234A"/>
        <g clip-path="url(#${id("g")})"><rect width="330" height="318" fill="url(#${id("h")})"/><rect width="330" height="318" fill="url(#${id("h2")})"/></g>
        <path d="${GP_G_PATH}" fill="none" stroke="#9BB0CF" stroke-opacity=".75" stroke-width="2.4" fill-rule="evenodd"/>
      </g>
    </g>
    <g class="gp-tix-stub" clip-path="url(#${id("s")})">
      <path d="${GP_TICKET_PATH}" fill="url(#${id("c")})"/>
      <path d="${GP_TICKET_PATH}" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="2" transform="translate(330 170) scale(.965 .935) translate(-330 -170)"/>
      <text x="557" y="170" fill="#fff" fill-opacity=".94" font-family="inherit" font-size="25" font-weight="800" letter-spacing="7" text-anchor="middle" transform="rotate(90 557 170)">G PASS</text>
    </g>
    <g fill="#fff" fill-opacity=".6">${dots}</g>
    <g clip-path="url(#${id("t")})"><rect class="gp-tix-light" x="-260" y="0" width="260" height="340" fill="url(#${id("l")})"/></g>
  </svg>`;
}
let gpTicketUid = 0;
function gpTicketHTML(cls) {
  return `<button type="button" class="gp-tix ${cls || ""}" aria-label="G Pass">${gpTicketSVG(++gpTicketUid)}</button>`;
}
function wireGpTicket(root) {
  (root || document).querySelectorAll(".gp-tix:not([data-wired])").forEach((el) => {
    el.setAttribute("data-wired", "1");
    if (reducedMotion()) return;
    const svg = el.querySelector(".gp-tix-svg");
    let raf = 0;
    const tilt = (cx, cy) => {
      const r = el.getBoundingClientRect();
      const nx = Math.max(-1, Math.min(1, ((cx - r.left) / r.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((cy - r.top) / r.height) * 2 - 1));
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        el.classList.add("is-live");
        svg.style.transform = `rotateY(${(nx * 10).toFixed(2)}deg) rotateX(${(-ny * 8).toFixed(2)}deg)`;
        el.style.setProperty("--gp-light", (((nx + 1) / 2) * 920).toFixed(0) + "px");
      });
    };
    const rest = () => { cancelAnimationFrame(raf); el.classList.remove("is-live"); svg.style.transform = ""; el.style.setProperty("--gp-light", "0px"); };
    el.addEventListener("pointermove", (e) => tilt(e.clientX, e.clientY));
    el.addEventListener("pointerdown", (e) => tilt(e.clientX, e.clientY));
    el.addEventListener("pointerleave", rest);
    el.addEventListener("pointercancel", rest);
    el.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") rest(); });
    el.addEventListener("click", () => {
      el.classList.remove("is-torn"); void el.offsetWidth; el.classList.add("is-torn");
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (err) { /* best-effort */ }
      setTimeout(() => el.classList.remove("is-torn"), 620);
    });
  });
}
function quietStageHTML() {
  return `<div class="gp-quiet">
      ${gpTicketHTML("gp-quiet-tix")}
      <h1 class="gp-quiet-title">The stage is quiet tonight</h1>
      <p class="gp-quiet-copy">Shows appear here the moment an organiser opens sales. Check back soon, or open your own ticket store below.</p>
    </div>`;
}
function stageShow(i) {
  const box = $("homeStage"); if (!box) return;
  const slides = box.querySelectorAll(".gp-slide"); if (!slides.length) return;
  stageIndex = (i + slides.length) % slides.length;
  slides.forEach((sl, k) => { sl.classList.toggle("on", k === stageIndex); sl.setAttribute("aria-hidden", k === stageIndex ? "false" : "true"); });
  box.querySelectorAll(".gp-dot").forEach((d, k) => d.classList.toggle("on", k === stageIndex));
}
function stageAuto() {
  clearInterval(stageTimer);
  const n = ($("homeStage") || document).querySelectorAll(".gp-slide").length;
  if (n > 1 && !reducedMotion()) stageTimer = setInterval(() => stageShow(stageIndex + 1), 6500);
}
function renderHomeStage(evs) {
  const box = $("homeStage"); if (!box) return;
  clearInterval(stageTimer);
  stageIndex = 0;
  if (!homeEventsList.length) { box.className = "gp-stage is-quiet"; box.innerHTML = quietStageHTML(); wireGpTicket(box); return; }
  if (!evs.length) {
    box.className = "gp-stage is-nomatch";
    box.innerHTML = `<div class="gp-nomatch"><p class="gp-quiet-title">Nothing matches that</p><p class="gp-quiet-copy">Try another search or clear the filter.</p></div>`;
    return;
  }
  const feat = evs.slice(0, 5);
  box.className = "gp-stage";
  box.innerHTML = feat.map((e, i) => {
    const meta = [fmtDate(e.event_date), e.start_time, e.venue].filter(Boolean).join(" · ");
    const price = homePriceText(e);
    return `<article class="gp-slide${i === 0 ? " on" : ""}" aria-hidden="${i === 0 ? "false" : "true"}" aria-roledescription="slide" aria-label="${i + 1} of ${feat.length}">
        ${homeArtHTML(e, "gp-slide-art")}
        <span class="gp-slide-fade" aria-hidden="true"></span>
        <div class="gp-slide-copy">
          <p class="gp-label">${esc(e.business_name || "G Pass")}</p>
          <h2 class="gp-title">${esc(e.name)}</h2>
          ${meta ? `<p class="gp-meta">${esc(meta)}</p>` : ""}
          <div class="gp-actions">
            <button type="button" class="btn primary gp-cta" data-go-store="${esc(e.slug)}">Get tickets</button>
            ${price ? `<span class="gp-price">${esc(price)}</span>` : ""}
          </div>
        </div>
      </article>`;
  }).join("") + (feat.length > 1
    ? `<div class="gp-dots" role="tablist" aria-label="Featured shows">${feat.map((e, i) => `<button type="button" role="tab" class="gp-dot${i === 0 ? " on" : ""}" data-stage-go="${i}" aria-label="Show ${esc(e.name)}"></button>`).join("")}</div>`
    : "");
  box.querySelectorAll("[data-stage-go]").forEach((d) => d.addEventListener("click", () => { stageShow(Number(d.dataset.stageGo)); stageAuto(); }));
  box.querySelectorAll("[data-go-store]").forEach((b) => b.addEventListener("click", () => goStore(b.dataset.goStore)));
  let x0 = null;
  box.ontouchstart = (ev) => { x0 = ev.touches[0].clientX; };
  box.ontouchend = (ev) => {
    if (x0 == null) return;
    const dx = ev.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 44) { stageShow(stageIndex + (dx < 0 ? 1 : -1)); stageAuto(); }
  };
  stageAuto();
}
function renderHomeRails(evs) {
  const box = $("homeRails"); if (!box) return;
  if (!evs.length) { box.innerHTML = ""; return; }
  const today = new Date(trinidadToday() + "T00:00:00");
  const daysOut = (e) => (new Date(e.event_date + "T00:00:00") - today) / 864e5;
  const groups = [
    { title: "This week", list: evs.filter((e) => daysOut(e) <= 7) },
    { title: "Further out", list: evs.filter((e) => daysOut(e) > 7) },
    { title: "Free entry", list: evs.filter((e) => Number(e.from_price) === 0) }
  ].filter((g) => g.list.length);
  box.innerHTML = groups.map((g) => `<section class="gp-rail" aria-label="${esc(g.title)}">
      <div class="gp-rail-head"><h3>${esc(g.title)}</h3><span class="gp-rail-count">${g.list.length}</span><span class="gp-rail-chev" aria-hidden="true">›</span></div>
      <div class="gp-rail-track">${g.list.map((e) => {
        const dt = e.event_date ? new Date(e.event_date + "T12:00:00") : null;
        const when = dt ? dt.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "";
        return `<button type="button" class="gp-poster" data-go-store="${esc(e.slug)}" aria-label="Get tickets for ${esc(e.name)}">
            ${homeArtHTML(e, "gp-poster-art")}
            <span class="gp-poster-name">${esc(e.name)}</span>
            <span class="gp-poster-sub">${esc([when, homePriceText(e)].filter(Boolean).join(" · "))}</span>
          </button>`;
      }).join("")}</div>
    </section>`).join("");
  box.querySelectorAll("[data-go-store]").forEach((b) => b.addEventListener("click", () => goStore(b.dataset.goStore)));
}

async function openHome() {
  $("loginScreen").classList.add("hidden");
  $("app").classList.add("hidden");
  $("shopScreen").classList.add("hidden");
  $("homeScreen").classList.remove("hidden");
  applySkin("showstopper");
  $("homeDeck").classList.add("hidden");
  { const st = $("homeStage"); if (st) { st.className = "gp-stage is-loading"; st.innerHTML = `<div class="gp-skel" aria-label="Loading shows"></div>`; } }
  $("homeEvents").classList.remove("ev-rows");
  railMessage(homeRail, $("homeEvents"), "<p class='muted'>Loading events…</p>");
  let r;
  try { r = await rpc("public_events", {}); }
  catch (e) { railMessage(homeRail, $("homeEvents"), "<p class='error'>" + esc(e.message) + "</p>"); return; }
  const evs = ((r && r.events) || []).filter(sellableEvent);
  homeEventsList = evs;
  homeFinderFilter = null;
  homeSearchQuery = "";
  renderHomeFinder();
  if (!evs.length) {
    $("homeStats").classList.add("hidden");
    railMessage(homeRail, $("homeEvents"), "");
    renderHomeStage([]);
    renderHomeRails([]);
    { const sp = document.querySelector("#homeScreen .search-pill"); if (sp) sp.classList.add("hidden"); }
    $("homeEvents").classList.add("hidden");
    return;
  }
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const inWeek = evs.filter((e) => { const dd = (new Date(e.event_date + "T00:00:00") - today0) / 864e5; return dd >= 0 && dd <= 7; }).length;
  const soldTotal = evs.reduce((s, e) => s + (Number(e.sold) || 0), 0);
  const dot = (bg, svg) => `<span class="dot" style="background:${bg}"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg}</svg></span>`;
  $("homeStats").innerHTML =
    `<div class="seg">${dot("#F05537", '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>')}<span><span class="num">${evs.length}</span><span class="lab">Events on sale</span></span></div>` +
    `<div class="seg">${dot("#E8930C", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>')}<span><span class="num">${inWeek}</span><span class="lab">This week</span></span></div>` +
    `<div class="seg">${dot("#FF7A5C", '<path d="M12 3c.8 2.8-2.2 4.6-2.2 7a4.2 4.2 0 0 0 8.4 0c0-1.4-.4-2.4-.9-3.4-1.1 1-1.9 1.6-1.9 1.6.2-2-.9-4-3.4-5.2z"/>')}<span><span class="num">${soldTotal}</span><span class="lab">Tickets sold</span></span></div>`;
  /* The stats pill stays hidden on the stage home: the rails carry the counts. */
  buildHomeRows(evs);
  $("homeEvents").querySelectorAll("[data-store]").forEach((b) =>
    b.addEventListener("click", () => goStore(b.dataset.store)));
  { const sp = document.querySelector("#homeScreen .search-pill"); if (sp) sp.classList.remove("hidden"); }
  $("homeEvents").classList.remove("hidden");
  renderHomeStage(evs);
  renderHomeRails(evs);
  const si = $("homeSearch");
  if (si) { si.value = ""; si.oninput = () => filterHomeEvents(si.value.trim().toLowerCase()); }
}

/* Filter both home surfaces — the deck and the swipe rail — from one
   composed set: the search text AND the active Find-your-night chip, so
   search narrows inside the chip's set and the chip narrows inside the
   search. Shared by the pill input and the search panel input, so both
   stay in sync. The rail hides the stubs that miss and re-centres on the
   first match; the deck rebuilds with only the matches, first at front. */
let homeSearchQuery = "";
function homeVisibleEvents() {
  return homeEventsList.filter((e) =>
    finderMatches(e, homeFinderFilter) &&
    (!homeSearchQuery ||
      (e.name + " " + e.business_name + " " + (e.venue || "")).toLowerCase().includes(homeSearchQuery)));
}
function filterHomeEvents(q) {
  homeSearchQuery = q || "";
  if (!homeEventsList.length) return; /* still loading: never flash an empty deck/rows */
  const vis = homeVisibleEvents();
  const rows = $("homeEvents").querySelectorAll(".ev-row");
  if (rows.length) {
    /* Rows are keyed per event id: a match shows exactly that event. */
    const visIds = new Set(vis.map((e) => e.id));
    rows.forEach((c) => {
      c.style.display = visIds.has(c.getAttribute("data-eid")) ? "" : "none";
    });
    const empty = $("homeRowsEmpty");
    if (empty) empty.classList.toggle("hidden", vis.length > 0);
  } else {
    const visible = new Set(vis.map((e) => e.slug));
    $("homeEvents").querySelectorAll(".pick-card").forEach((c) => {
      c.style.display = visible.has(c.dataset.store) ? "" : "none";
    });
    resetStubRail(homeRail, false);
  }
  renderHomeStage(vis);
  renderHomeRails(vis);
}

/* ---------------- Find your night (premium finder pattern): four chips
   over real event data — Tonight, This weekend, Free, Under TT$100 —
   each carrying its live count. A chip filters the deck + rail with the
   same hide/show the search panel uses; re-tapping the active chip
   clears it. Picking a chip brings the first matching event to the
   front of the deck (the finder's "spin that match to the front",
   applied to events). */
const FINDER_CHIPS = [
  { key: "tonight", label: "Tonight" },
  { key: "weekend", label: "This weekend" },
  { key: "free", label: "Free" },
  { key: "under100", label: "Under TT$100" }
];
let homeFinderFilter = null;
function localDateStr(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function finderWeekendDates() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = today.getDay();
  if (day === 0) return new Set([localDateStr(today)]); /* Sunday: the weekend is today */
  const sat = new Date(today); sat.setDate(today.getDate() + ((6 - day + 7) % 7));
  const sun = new Date(sat); sun.setDate(sat.getDate() + 1);
  return new Set([localDateStr(sat), localDateStr(sun)]);
}
function finderMatches(e, f) {
  if (!f) return true;
  const today = localDateStr(new Date());
  if (f === "tonight") return (e.event_date || "") === today;
  if (f === "weekend") return finderWeekendDates().has(e.event_date || "");
  if (f === "free") return Number(e.from_price) === 0;
  if (f === "under100") return e.from_price != null && Number(e.from_price) < 100;
  return true;
}
function finderCount(f) { return homeEventsList.filter((e) => finderMatches(e, f)).length; }
function renderHomeFinder() {
  const box = $("homeFinder"); if (!box) return;
  const shown = FINDER_CHIPS.filter((c) => homeFinderFilter === c.key || finderCount(c.key) > 0);
  const lab = document.querySelector("#homeScreen .finder-label");
  if (lab) lab.classList.toggle("hidden", !shown.length);
  box.classList.toggle("hidden", !shown.length);
  box.innerHTML = shown.map((c) =>
    `<button type="button" class="finder-chip${homeFinderFilter === c.key ? " on" : ""}" data-finder="${c.key}">${esc(c.label)} <span class="finder-count">${finderCount(c.key)}</span></button>`).join("");
  box.querySelectorAll("[data-finder]").forEach((b) =>
    b.addEventListener("click", () => applyHomeFinder(homeFinderFilter === b.getAttribute("data-finder") ? null : b.getAttribute("data-finder"))));
}
function applyHomeFinder(f) {
  homeFinderFilter = f;
  document.querySelectorAll("[data-finder]").forEach((b) => b.classList.toggle("on", b.getAttribute("data-finder") === f));
  /* Rail + deck together, composed with the search text already typed:
     only the matching events, first match at the front of both. */
  const q = ($("homeSearch") && $("homeSearch").value || "").trim().toLowerCase();
  filterHomeEvents(q);
}

/* ---------------- swipe surfaces: deck + stub rails + search panel ----------------
   FEEL (Zee Palm reel, Taylor 11 Dec 2026): slow, calm, springy. One thing
   moves while everything else stays nailed down. A swipe tile follows the
   pointer; on release a spring (mass 1, stiffness 70, damping 11 — ~6%
   overshoot, ~1.7s settle) carries it to the next stub. While travelling
   the flyer blurs horizontally and the card info blanks; on landing the
   info returns. Stats pill and search pill never move.
   ONE engine drives every swipe surface — the home deck (hero showcase,
   turntable panel below it) and the two stub rails (the home directory
   and the buyer-shop event list, Taylor 15 Dec 2026: the static grid was
   the bland part, so the line-up itself swipes). Each surface keeps its
   own state object and hooks (apply / travelling / settle); the physics,
   drag thresholds, edge resistance and click-swallowing live here once.
   A surface's rest position for stub i is x = base - i*step: the deck's
   base is 0 (first stub at the left pad, next peeking), a rail's base is
   the centring offset (focused stub centred, neighbours peeking both
   sides so the swipe is discoverable). The deck never carries data-store
   (the suite counts [data-store] in the rail). */
let homeEventsList = [];
const DECK_SPRING = { mass: 1, stiffness: 70, damping: 11 }; // ~6% overshoot, ~1.7s settle
let _rmFn = null, _rmMq = null;
const reducedMotion = () => {
  if (typeof window.matchMedia !== "function") return false;
  if (window.matchMedia !== _rmFn) { _rmFn = window.matchMedia; _rmMq = _rmFn.call(window, "(prefers-reduced-motion: reduce)"); }
  return !!(_rmMq && _rmMq.matches);
};
const deckReducedMotion = reducedMotion;

function makeSwipeState() {
  return { x: 0, v: 0, target: 0, from: 0, index: 0, n: 0, step: 0, base: 0,
           raf: 0, running: false, dragging: false, holdToken: 0, tilt: 0 };
}
const deck = { ...makeSwipeState(), panelIndex: -1, glowFront: 0, events: [], dotEls: [], nearIndex: -1 };
window.__deck = deck; /* debug/verify handle: spring state, target, index */

function swipeNearest(s) {
  if (!s.n || !s.step) return 0;
  return Math.max(0, Math.min(s.n - 1, Math.round((s.base - s.x) / s.step)));
}
function swipeStop(s) {
  if (s.running) { cancelAnimationFrame(s.raf); s.running = false; }
}
function swipeSpringStep(s, hooks, ts) {
  const now = ts / 1000;
  if (s._last == null) s._last = now;
  const dt = Math.min(1 / 30, Math.max(0.001, now - s._last));
  s._last = now;
  const a = -DECK_SPRING.stiffness * (s.x - s.target) - DECK_SPRING.damping * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
  /* The surface leans a few degrees into its own velocity while travelling
     (clamped at ±5°), and settles flat on landing. */
  s.tilt = Math.max(-5, Math.min(5, s.v * 0.004));
  if (hooks.onFrame) hooks.onFrame();
  hooks.apply();
  hooks.setTravelling(Math.abs(s.v) > 20 || Math.abs(s.x - s.target) > 2);
  if (Math.abs(s.v) < 8 && Math.abs(s.x - s.target) < 2) {
    s.x = s.target; s.v = 0; s.tilt = 0;
    cancelAnimationFrame(s.raf);
    s.running = false;
    hooks.apply();
    /* Focus returns as the stub lands (Taylor, 15 Dec 2026: the image
       took a step too long to come back into focus): no post-landing
       hold — the blur/blank clears in the landing frame and the short
       CSS transition (90ms) is the whole return. */
    s.holdToken++;
    hooks.setTravelling(false);
    if (hooks.onSettled) hooks.onSettled();
    return;
  }
  s.raf = requestAnimationFrame((t) => swipeSpringStep(s, hooks, t));
}
function swipeSpringTo(s, i, v0, hooks) {
  if (!s.n || !s.step) return;
  i = Math.max(0, Math.min(s.n - 1, i));
  if (i === s.index && !s.running && Math.abs(s.x - s.target) < 0.01) return; /* already there: no blanking for nothing */
  s.index = i;
  s.from = s.x;
  s.target = s.base - i * s.step;
  s.holdToken++;
  if (reducedMotion()) {
    /* Reduced motion: flat and instant — no spring, no blur, no lean. */
    s.x = s.target; s.v = 0; s.tilt = 0; s.running = false;
    hooks.apply(); hooks.setTravelling(false);
    if (hooks.onSettled) hooks.onSettled();
    return;
  }
  if (s.running) cancelAnimationFrame(s.raf);
  s._last = null;
  /* Fling velocity is clamped to 900 px/s: measured in the spring sim, the
     rider deck's 1800 clamp lets a hard flick overshoot 18% of the hop on
     this K70/C11 spring; 900 keeps the worst fling at ~7% — the small
     overshoot the reel shows — while a real flick still carries the stub. */
  s.v = Math.max(-900, Math.min(900, v0 || 0));
  s.running = true;
  hooks.setTravelling(true);
  s.raf = requestAnimationFrame((t) => swipeSpringStep(s, hooks, t));
}
/* Drag follows the pointer; release hands to the spring. Bound once per
   track element (a rail track is rebuilt with its stubs, the deck track
   persists). A drag must not leak a tap: the click that follows a real
   drag is swallowed once, in the capture phase, before any card handler. */
function attachSwipeDrag(track, s, hooks) {
  if (track._swipeDragBound) return;
  track._swipeDragBound = true;
  track.addEventListener("click", (e) => {
    if (track._swipeDragged) { e.stopPropagation(); e.preventDefault(); track._swipeDragged = false; }
  }, true);
  let startX = 0, startTrackX = 0, moved = 0, lastX = 0, lastT = 0, vel = 0;
  const begin = (e) => {
    if (s.n <= 1 || !s.step) return;
    if (e.button != null && e.button !== 0) return;
    track._swipeDragged = false; /* a previous drag's swallowed-click flag
      must never eat the next gesture's tap (e.g. after pointercancel,
      where the browser fires no click to consume it) */
    swipeStop(s);
    s.dragging = true; moved = 0; vel = 0;
    startX = lastX = e.clientX; lastT = performance.now();
    startTrackX = s.x;
    try { track.setPointerCapture && track.setPointerCapture(e.pointerId); } catch (err) { /* no capture: moves still arrive */ }
  };
  let dragRaf = 0, dragDx = 0;
  const flushDrag = () => {
    dragRaf = 0;
    if (!s.dragging) return;
    if (hooks.onDragMove) hooks.onDragMove(vel, dragDx);
    hooks.apply();
  };
  const move = (e) => {
    if (!s.dragging) return;
    const now = performance.now();
    const dx = e.clientX - startX;
    const dt = now - lastT;
    if (dt > 0) vel = (e.clientX - lastX) / dt; /* px per ms */
    /* Lean into the drag: a few degrees with the pointer's step, capped
       at ±5°. Reduced motion stays flat. */
    if (!reducedMotion()) s.tilt = Math.max(-5, Math.min(5, (e.clientX - lastX) * 0.12));
    lastX = e.clientX; lastT = now;
    moved = Math.max(moved, Math.abs(dx));
    let x = startTrackX + dx;
    /* Edge resistance: the surface gives a little past the ends, then stops. */
    const hi = s.base, lo = s.base - (s.n - 1) * s.step;
    if (x > hi) x = hi + (x - hi) * 0.35;
    else if (x < lo) x = lo + (x - lo) * 0.35;
    s.x = x; dragDx = dx;
    /* Pointermove can fire faster than frames: state above is exact per
       event, the DOM write coalesces to one apply per frame. Travelling
       flips synchronously so the smear/blank starts with the gesture. */
    hooks.setTravelling(Math.abs(dx) > 8 && !reducedMotion());
    if (!dragRaf) dragRaf = requestAnimationFrame(flushDrag);
  };
  const end = (e) => {
    if (!s.dragging) return;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    s.dragging = false;
    const dx = e.clientX - startX;
    const target = hooks.releaseTarget
      ? hooks.releaseTarget(dx, vel)
      : (Math.abs(dx) > 60 || Math.abs(vel) > 0.4 ? s.index + (dx < 0 ? 1 : -1) : swipeNearest(s));
    if (moved > 8) track._swipeDragged = true; /* swallow the tap that follows */
    hooks.setTravelling(false);
    swipeSpringTo(s, target, vel * 1000, hooks);
  };
  if (typeof window.PointerEvent !== "undefined") {
    track.addEventListener("pointerdown", begin);
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", end);
    track.addEventListener("pointercancel", end);
  } else {
    track.addEventListener("mousedown", begin);
    track.addEventListener("mousemove", move);
    track.addEventListener("mouseup", end);
    track.addEventListener("touchstart", (e) => { if (e.touches[0]) begin(e.touches[0]); }, { passive: true });
    track.addEventListener("touchmove", (e) => { if (e.touches[0]) move(e.touches[0]); }, { passive: true });
    track.addEventListener("touchend", (e) => { if (e.changedTouches[0]) end(e.changedTouches[0]); });
  }
}

function deckStep() {
  const track = $("homeDeckTrack"); if (!track || !track.children.length) return 0;
  return track.children[0].offsetWidth + 14; /* stub width + track gap */
}
function deckCardHTML(e, idx) {
  /* Direction 1 (23 Dec 2026): the featured card carries its name, meta,
     from-price and one Get Tickets pill on a shade inside the photo
     itself. The separate focused-event panel is retired (its clipped
     side box was the fault); the whole card still taps through to the
     shop, so the shade is visual only and never intercepts the tap. */
  const dt = e.event_date ? new Date(e.event_date + "T12:00:00") : null;
  const chip = dt
    ? dt.toLocaleDateString("en-GB", { weekday: "short" }).toUpperCase() + " " + dt.getDate() + " " +
      dt.toLocaleDateString("en-GB", { month: "short" }).toUpperCase()
    : "";
  const meta = [fmtDate(e.event_date), e.start_time, e.venue].filter(Boolean).join(" • ");
  const price = e.from_price != null ? "from " + money(e.from_price) : "";
  const shade = `<div class="deck-shade" aria-hidden="true">
      ${chip ? `<span class="deck-shade-chip">${esc(chip)}</span>` : ""}
      <div class="deck-shade-foot">
        <div class="deck-shade-name">${esc(e.name || "")}</div>
        ${meta ? `<div class="deck-shade-meta">${esc(meta)}</div>` : ""}
        <div class="deck-shade-row">${price ? `<span class="deck-shade-price">${esc(price)}</span>` : ""}<span class="deck-shade-cta">Get Tickets</span></div>
      </div>
    </div>`;
  return eventStubHTML(e, {
    idx: idx || 0,
    cls: "deck-card",
    attrs: `data-deck-slug="${esc(e.slug)}"`,
    aria: "Get tickets for " + e.name,
    cta: "Get Tickets",
    shade
  });
}
function deckSetTravelling(on) {
  const d = $("homeDeck"); if (!d) return;
  d.classList.toggle("travelling", on);
}
/* Only the stubs near the focus carry the travelling smear; the class
   moves only when the nearest stub changes, never per frame. */
function markNear(cards, nearest) {
  cards.forEach((card, j) => card.classList.toggle("is-near", Math.abs(j - nearest) <= 2));
}
function deckApply() {
  const track = $("homeDeckTrack"); if (!track) return;
  const nearest = swipeNearest(deck);
  if (nearest !== deck.nearIndex) {
    deck.nearIndex = nearest;
    markNear([...track.children], nearest);
  }
  /* The tilt rides in the same transform as the travel (one compositor
     property, never a layout read): while the deck is moving the cards lean
     a few degrees into the motion; settled, the transform is exactly the
     old translate3d with no rotation. */
  track.style.transform = "translate3d(" + deck.x.toFixed(2) + "px, 0, 0)" +
    (deck.tilt ? " rotate(" + deck.tilt.toFixed(2) + "deg)" : "");
  deckUpdateDots();
  deckUpdatePanel();
}
function deckUpdateDots() {
  const spans = deck.dotEls;
  if (!spans.length || !deck.step) return;
  const fi = (deck.base - deck.x) / deck.step;
  const nearest = swipeNearest(deck);
  /* Width is a layout write, so only the dots the focus is passing
     through are written, and only when the value actually changes;
     every other dot already sits at its settled 8px. The lit class
     moves only when the nearest stub changes. One exception: a jump
     (a reduced-motion dot tap across the deck, a fast drag coalesced
     into one frame) never passes through the in-between dots, so the
     dot left wide at the old focus would stay wide — on a jump of
     more than one stub every dot is rewritten once, which resets the
     stale one to its settled width in the same frame it lands. */
  const jumped = deck._dotFi == null || Math.abs(fi - deck._dotFi) > 1;
  deck._dotFi = fi;
  const lo = jumped ? 0 : Math.max(0, Math.floor(fi) - 1);
  const hi = jumped ? spans.length - 1 : Math.min(spans.length - 1, Math.ceil(fi) + 1);
  for (let j = lo; j <= hi; j++) {
    const w = (8 + 14 * (1 - Math.min(1, Math.abs(j - fi)))).toFixed(1) + "px";
    if (spans[j]._dotW !== w) { spans[j]._dotW = w; spans[j].style.width = w; }
  }
  if (deck._dotOn !== nearest) {
    if (spans[deck._dotOn]) spans[deck._dotOn].classList.remove("on");
    if (spans[nearest]) spans[nearest].classList.add("on");
    deck._dotOn = nearest;
  }
}
/* Focused-event panel (the turntable's readout): the big name, organiser,
   date • venue, from-price and Get Tickets CTA for the card the deck is
   nearest to, plus the "01 / 04" progress readout beside the dots and the
   prev/next arrow states. Writes happen only when the nearest index
   changes, so a spring in flight costs no DOM work per frame. */
function deckUpdatePanel() {
  if (!deck.n || !deck.step) return;
  const nearest = swipeNearest(deck);
  if (nearest === deck.panelIndex) return; /* count/arrows/panel: nearest-change only */
  deck.panelIndex = nearest;
  const count = $("homeDeckCount");
  if (count) count.textContent = String(nearest + 1).padStart(2, "0") + " / " + String(deck.n).padStart(2, "0");
  const prev = $("homeDeckPrev"), next = $("homeDeckNext");
  if (prev) prev.disabled = nearest <= 0;
  if (next) next.disabled = nearest >= deck.n - 1;
  const ev = (deck.events && deck.events.length ? deck.events : homeEventsList)[nearest];
  if (!ev) return;
  $("homeDeckPanelBy").textContent = ev.business_name || "";
  $("homeDeckPanelName").textContent = ev.name || "";
  $("homeDeckPanelMeta").textContent = [fmtDate(ev.event_date), ev.start_time, ev.venue].filter(Boolean).join(" • ");
  $("homeDeckPanelPrice").textContent = ev.from_price != null ? "from " + money(ev.from_price) : "";
  /* In this event: the focused event's ticket types + prices, read-only.
     public_events returns them ordered by price; with no types on the
     record the list simply stays out of the way. */
  const typesBox = $("homeDeckPanelTypes");
  if (typesBox) {
    const all = Array.isArray(ev.types) ? ev.types : [];
    const tickets = all.filter((t) => !t.is_addon);
    const show = (tickets.length ? tickets : all).slice(0, 4);
    const extra = (tickets.length ? tickets : all).length - show.length;
    typesBox.innerHTML = show.length
      ? `<div class="deck-types-label">In this event</div>` + show.map((t) =>
        `<div class="deck-type-row"><span>${esc(t.name)}${t.is_addon ? ` <span class="lt-addon">add-on</span>` : ""}</span><strong>${money(t.price)}</strong></div>`).join("") +
        (extra > 0 ? `<div class="deck-type-more">+ ${extra} more</div>` : "")
      : "";
    typesBox.classList.toggle("hidden", !show.length);
  }
  deckPanelTintFor(ev);
}
/* Per-event moods: the panel's accent glow cross-fades to the focused
   event's own flyer tint. The tint comes from the app's existing
   per-card tint sampler (flyerTint); the cross-fade is opacity only
   across two stacked glow layers, never a restyle of the page. */
function deckPanelTintFor(ev) {
  if (!ev || !ev.flyer_url) { deckApplyPanelTint(""); return; }
  flyerTint(ev.flyer_url, (c) => {
    deckApplyPanelTint("radial-gradient(420px 190px at 18% 0%, rgba(" + c.r + "," + c.g + "," + c.b + ",0.30), rgba(" + c.r + "," + c.g + "," + c.b + ",0) 70%), radial-gradient(300px 200px at 95% 110%, rgba(" + c.r + "," + c.g + "," + c.b + ",0.20), rgba(" + c.r + "," + c.g + "," + c.b + ",0) 70%)");
  });
}
function deckApplyPanelTint(css) {
  const layers = document.querySelectorAll("#homeDeckPanel .deck-glow-layer");
  if (layers.length < 2) return;
  const back = layers[1 - deck.glowFront];
  if (css) back.style.background = css;
  else back.style.background = "";
  /* data-tint mirrors the tint for inspection (jsdom drops gradients from
     the style object, but the background above is what the browser paints). */
  if (css) back.setAttribute("data-tint", css);
  else back.removeAttribute("data-tint");
  layers[deck.glowFront].style.opacity = "0";
  back.style.opacity = "1";
  deck.glowFront = 1 - deck.glowFront;
}
/* The deck on the shared engine: a drag or flick turns exactly one card
   (the turntable), a short drag settles back to the nearest. */
const deckHooks = {
  apply: deckApply,
  setTravelling: deckSetTravelling,
  releaseTarget: (dx, vel) =>
    (Math.abs(dx) > 60 || Math.abs(vel) > 0.4 ? deck.index + (dx < 0 ? 1 : -1) : swipeNearest(deck))
};
function deckSpringTo(i, v0) { swipeSpringTo(deck, i, v0, deckHooks); }
function deckStopSpring() { swipeStop(deck); }
function buildHomeDeck(evs) {
  const wrap = $("homeDeck"), track = $("homeDeckTrack"), dots = $("homeDeckDots");
  if (!wrap || !track || !dots) return;
  deckStopSpring();
  deck.x = 0; deck.v = 0; deck.target = 0; deck.from = 0; deck.index = 0; deck.base = 0;
  deck.tilt = 0; deck.panelIndex = -1; deck.glowFront = 0;
  deck.nearIndex = -1; deck._dotOn = -1; deck._dotFi = null; deck.dotEls = [];
  deck.n = evs.length;
  deck.events = evs;
  deck.holdToken++;
  deckSetTravelling(false);
  /* A filter with no matches still shows the turntable, naming the miss —
     the panel never keeps a stale event. */
  if (!evs.length) {
    track.innerHTML = "";
    dots.innerHTML = "";
    dots.classList.add("hidden");
    const pg = $("homeDeckPager"); if (pg) pg.classList.add("hidden");
    $("homeDeckPanelBy").textContent = "";
    $("homeDeckPanelName").textContent = "No events match";
    $("homeDeckPanelMeta").textContent = "Try another filter.";
    $("homeDeckPanelPrice").textContent = "";
    const tb = $("homeDeckPanelTypes");
    if (tb) { tb.innerHTML = ""; tb.classList.add("hidden"); }
    deck.n = 0; deck.panelIndex = -1;
    wrap.classList.remove("hidden");
    return;
  }
  /* The glow layers restart on the house tint for each fresh deck. */
  document.querySelectorAll("#homeDeckPanel .deck-glow-layer").forEach((l, i) => {
    l.style.opacity = i === 0 ? "1" : "0";
    if (i === 1) l.style.background = "";
  });
  track.innerHTML = evs.map((e, j) => deckCardHTML(e, j)).join("");
  bindStubFlyers(track);
  track.style.transform = "translate3d(0, 0, 0)";
  /* One card, no dots, no drag — but the card still taps through, and the
     panel still names it. */
  dots.innerHTML = evs.length > 1
    ? evs.map((e, j) => `<button type="button" class="deck-dot ${j === 0 ? "on" : ""}" data-deck-dot="${j}" aria-label="Show event ${j + 1} of ${evs.length}: ${esc(e.name)}"></button>`).join("")
    : "";
  dots.classList.toggle("hidden", evs.length <= 1);
  const pager = $("homeDeckPager");
  if (pager) pager.classList.toggle("hidden", evs.length <= 1);
  wrap.classList.remove("hidden");
  /* Dots turn the deck: tapping one springs the turntable to that event,
     and the panel follows. */
  deck.dotEls = [...dots.querySelectorAll("[data-deck-dot]")];
  deck.dotEls.forEach((b) =>
    b.addEventListener("click", () => deckSpringTo(Number(b.getAttribute("data-deck-dot")), 0)));
  const prev = $("homeDeckPrev"), next = $("homeDeckNext");
  if (prev) prev.onclick = () => deckSpringTo(deck.index - 1, 0);
  if (next) next.onclick = () => deckSpringTo(deck.index + 1, 0);
  const cta = $("homeDeckPanelCta");
  if (cta) cta.onclick = () => {
    const ev = (deck.events && deck.events.length ? deck.events : homeEventsList)[deck.panelIndex];
    if (ev) goStore(ev.slug);
  };
  track.querySelectorAll("[data-deck-slug]").forEach((card) =>
    card.addEventListener("click", () => goStore(card.getAttribute("data-deck-slug"))));
  deck.step = deckStep();
  deckApply();
  deckAttachDrag(track);
}
function deckAttachDrag(track) {
  attachSwipeDrag(track, deck, deckHooks);
  if (track._deckResizeBound) return;
  track._deckResizeBound = true;
  window.addEventListener("resize", () => {
    if ($("homeDeck").classList.contains("hidden") || !deck.n) return;
    deck.step = deckStep();
    if (!deck.step) return;
    deckStopSpring();
    deck.x = deck.base - deck.index * deck.step;
    deck.target = deck.x;
    deck.tilt = 0;
    deckApply();
  });
}

/* ---------------- stub rails: the line-up swipes (Taylor, 15 Dec 2026) ----------------
   The home directory and the buyer-shop event list are horizontal swipe
   rails of vertical ticket stubs (rack / line-up pattern), on the same
   engine and spring as the deck. The focused stub sits centred and lifts
   — a slight scale up, a stronger glow in the stub's own skin colours, a
   sheen sweeping the stub material as it settles — while its neighbours
   settle back smaller and dimmer, peeking at both edges so the swipe is
   discoverable. While travelling the flyer parallaxes gently against the
   drag and smears with the deck's horizontal blur, the bottom-half words
   blank and land back on settle, and the stubs lean into the velocity
   and settle flat. A long drag or a flick can carry past one stub: the
   rail snaps to the nearest stub (a flick from rest still moves one). */
function makeStubRail(containerId) {
  const rail = { containerId, track: null, allCards: [], visibleCards: [],
                 parallax: 0, sheenTimer: 0, resizeBound: false, focusIndex: -1, ...makeSwipeState() };
  rail.hooks = {
    apply: () => railApply(rail),
    setTravelling: (on) => { const c = $(rail.containerId); if (c) c.classList.toggle("travelling", on); },
    onFrame: () => { rail.parallax = reducedMotion() ? 0 : Math.max(-12, Math.min(12, -rail.v * 0.014)); },
    onDragMove: (vel) => { rail.parallax = reducedMotion() ? 0 : Math.max(-12, Math.min(12, -vel * 9)); },
    onSettled: () => railSettled(rail),
    releaseTarget: (dx, vel) => {
      let t = swipeNearest(rail);
      if (Math.abs(vel) > 0.4 && t === rail.index) t += vel < 0 ? 1 : -1;
      return t;
    }
  };
  return rail;
}
const homeRail = makeStubRail("homeEvents");
const shopRail = makeStubRail("shopEvents");
window.__homeRail = homeRail; /* debug/verify handles, like __deck */
window.__shopRail = shopRail;

function railApply(rail) {
  const track = rail.track;
  if (!track) return;
  track.style.transform = "translate3d(" + rail.x.toFixed(2) + "px, 0, 0)";
  const fi = rail.step ? (rail.base - rail.x) / rail.step : 0;
  const nearest = swipeNearest(rail);
  const flat = reducedMotion();
  /* Focus class + near scope move only when the nearest stub changes. */
  if (nearest !== rail.focusIndex) {
    const prev = rail.visibleCards[rail.focusIndex];
    if (prev) prev.classList.remove("is-focused");
    const cur = rail.visibleCards[nearest];
    if (cur) cur.classList.add("is-focused");
    rail.focusIndex = nearest;
    markNear(rail.visibleCards, nearest);
  }
  const parallax = rail.parallax.toFixed(1) + "px";
  /* Per frame only the stubs near the focus are written. A far stub's
     settled state (scale 0.96, dimmed, no lean) is written once as it
     leaves the near zone and then left alone; the parallax variable
     lives on the near cards themselves, never the track, so a frame
     invalidates five card subtrees, not the whole line-up. */
  rail.visibleCards.forEach((card, j) => {
    const near = Math.abs(j - fi) <= 2;
    if (!near && card._railFar) return;
    const d = Math.min(1, Math.abs(j - fi)); /* 0 centred, 1 a full stub away */
    if (flat) {
      if (card._railT !== "") { card._railT = ""; card.style.transform = ""; }
      if (card._railO !== "") { card._railO = ""; card.style.opacity = ""; }
    } else {
      /* Focus is continuous, not a class flip: the centred stub lifts to
         1.045, a neighbour settles at 0.96 and dimmer, and they trade
         places smoothly as the rail travels. Lean rides in the same
         transform, so a stub never carries two competing transforms.
         Far stubs settle flat (no lean) exactly as a landed rail. */
      const scale = 1.045 - 0.085 * d;
      const t = "scale(" + scale.toFixed(3) + ")" +
        (near && rail.tilt ? " rotate(" + rail.tilt.toFixed(2) + "deg)" : "");
      const o = (1 - 0.18 * d).toFixed(3);
      if (card._railT !== t) { card._railT = t; card.style.transform = t; }
      if (card._railO !== o) { card._railO = o; card.style.opacity = o; }
    }
    if (near) {
      if (card._railP !== parallax) { card._railP = parallax; card.style.setProperty("--rail-parallax", parallax); }
    } else if (card._railP !== "0.0px") {
      card._railP = "0.0px"; card.style.setProperty("--rail-parallax", "0.0px");
    }
    card._railFar = !near;
  });
}
function railSettled(rail) {
  rail.parallax = 0;
  railApply(rail); /* flat, centred, words back — then the sheen */
  if (reducedMotion()) return;
  const card = rail.visibleCards[rail.index];
  if (!card) return;
  rail.allCards.forEach((c) => c.classList.remove("just-landed"));
  void card.offsetWidth; /* restart the sweep even on a repeat landing */
  card.classList.add("just-landed");
  clearTimeout(rail.sheenTimer);
  rail.sheenTimer = setTimeout(() => card.classList.remove("just-landed"), 1000);
}
function railMeasure(rail) {
  const wrap = $(rail.containerId);
  const first = rail.visibleCards[0];
  const w = first ? first.offsetWidth : 0;
  rail.step = w + 14; /* stub width + track gap (jsdom: 0 + 14, still draggable) */
  /* Centre the focused stub: the base offset puts stub 0 in the middle,
     its neighbour peeking at the right edge. */
  rail.base = wrap && w ? Math.max(0, (wrap.clientWidth - w) / 2) : 0;
}
function resetStubRail(rail, keepIndex) {
  swipeStop(rail);
  rail.dragging = false; rail.v = 0; rail.tilt = 0; rail.parallax = 0;
  rail.holdToken++;
  rail.focusIndex = -1;
  rail.allCards.forEach((c) => {
    c.classList.remove("is-focused", "just-landed", "is-near");
    c.style.transform = ""; c.style.opacity = "";
    c.style.removeProperty("--rail-parallax");
    c._railFar = false; c._railT = null; c._railO = null; c._railP = null;
  });
  rail.visibleCards = rail.allCards.filter((c) => c.style.display !== "none");
  rail.n = rail.visibleCards.length;
  const wrap = $(rail.containerId);
  /* An empty filter collapses the track (no padded blank band); un-collapse
     BEFORE measuring on the way back, or the stubs would measure 0 wide. */
  if (wrap && rail.n) wrap.classList.remove("rail-empty");
  railMeasure(rail);
  if (wrap) wrap.classList.toggle("rail-empty", rail.n === 0);
  rail.index = keepIndex ? Math.max(0, Math.min(Math.max(0, rail.n - 1), rail.index)) : 0;
  rail.x = rail.target = rail.base - rail.index * rail.step;
  rail.from = rail.x;
  rail.hooks.setTravelling(false);
  railApply(rail);
}
function buildStubRail(rail, container, cardsHTML) {
  container.innerHTML = '<div class="rail-track">' + cardsHTML + "</div>";
  rail.track = container.querySelector(".rail-track");
  bindStubFlyers(rail.track);
  rail.allCards = [...rail.track.querySelectorAll(".rail-card")];
  attachSwipeDrag(rail.track, rail, rail.hooks);
  /* Keyboard: arrows turn the line-up, Enter/Space opens the stub, and
     tabbing to a peeking neighbour springs it to the centre. */
  rail.track.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { e.preventDefault(); swipeSpringTo(rail, rail.index + 1, 0, rail.hooks); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); swipeSpringTo(rail, rail.index - 1, 0, rail.hooks); }
    else if ((e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest(".rail-card")) {
      e.preventDefault(); e.target.closest(".rail-card").click();
    }
  });
  rail.track.addEventListener("focusin", (e) => {
    const card = e.target.closest && e.target.closest(".rail-card");
    if (!card || rail.dragging) return;
    const j = rail.visibleCards.indexOf(card);
    if (j >= 0 && j !== rail.index) swipeSpringTo(rail, j, 0, rail.hooks);
  });
  if (!rail.resizeBound) {
    rail.resizeBound = true;
    window.addEventListener("resize", () => {
      const wrap = $(rail.containerId);
      if (!wrap || !wrap.clientWidth || !rail.n) return;
      swipeStop(rail);
      railMeasure(rail);
      rail.x = rail.target = rail.base - rail.index * rail.step;
      rail.tilt = 0; rail.parallax = 0;
      railApply(rail);
    });
  }
  resetStubRail(rail, false);
}
/* Loading / error / empty states replace the rail wholesale and clear its
   state, so a stale track can never keep a spring or a focus class. */
function railMessage(rail, container, html) {
  swipeStop(rail);
  rail.track = null; rail.allCards = []; rail.visibleCards = [];
  rail.focusIndex = -1;
  rail.n = 0; rail.index = 0; rail.x = rail.target = rail.base = 0;
  rail.v = 0; rail.tilt = 0; rail.parallax = 0; rail.dragging = false;
  container.classList.remove("travelling", "rail-empty");
  container.innerHTML = html;
}

/* ---------------- home search panel ----------------
   The pill lerps into a glass panel (FLIP: the sheet starts at the pill's
   rectangle and springs to its own), the hint types itself letter by
   letter under a blinking caret, and suggested places/events cascade in.
   The panel is pale glass over the blurred home; typing in it filters the
   same deck + rail as the pill. */
let searchPanelOpen = false;
let searchHintTimer = 0;
function homeSearchHintText() { return "Search events, places, organisers"; }
function typeHomeSearchHint() {
  const hint = $("homeSearchHint");
  clearInterval(searchHintTimer);
  if (!hint) return;
  const full = homeSearchHintText();
  let i = 0;
  hint.textContent = "";
  searchHintTimer = setInterval(() => {
    i++;
    hint.textContent = full.slice(0, i);
    if (i >= full.length) clearInterval(searchHintTimer);
  }, 34);
}
function renderHomeSuggestions(q) {
  const box = $("homeSearchSuggest");
  if (!box) return;
  const query = (q || "").trim().toLowerCase();
  const rows = [];
  const push = (kind, label, sub, value) => {
    if (rows.some((r) => r.value === value)) return;
    rows.push({ kind, label, sub, value });
  };
  homeEventsList.forEach((e) => {
    const hay = (e.name + " " + e.business_name + " " + (e.venue || "")).toLowerCase();
    if (query && !hay.includes(query)) return;
    push("Event", e.name, [fmtDate(e.event_date), e.venue].filter(Boolean).join(" • "), e.name);
    if (e.venue) push("Place", e.venue, e.business_name || "", e.venue);
    push("Organiser", e.business_name, e.venue || "", e.business_name);
  });
  const show = rows.slice(0, 6);
  box.innerHTML = show.length
    ? show.map((r, i) => `<button type="button" class="suggest-row" style="--i:${i}" data-suggest="${esc(r.value)}"><span class="suggest-kind">${esc(r.kind)}</span><span class="suggest-label">${esc(r.label)}</span>${r.sub ? `<span class="suggest-sub">${esc(r.sub)}</span>` : ""}</button>`).join("")
    : `<p class="muted suggest-empty">${query ? "No matches — try another word." : "No events on sale right now."}</p>`;
  box.querySelectorAll("[data-suggest]").forEach((b) => b.addEventListener("click", () => {
    const val = b.getAttribute("data-suggest");
    const si = $("homeSearch"), pi = $("homeSearchPanelInput");
    if (si) si.value = val;
    if (pi) pi.value = val;
    filterHomeEvents(val.toLowerCase());
    closeHomeSearch();
  }));
}
function homeSearchSheetFlip(fromRect) {
  /* FLIP the sheet from the pill's rectangle to its own: measure the
     sheet at rest, then play the transform from the pill's geometry. */
  const sheet = document.querySelector(".search-panel-sheet");
  if (!sheet || !fromRect) return;
  const to = sheet.getBoundingClientRect();
  if (!to.width || !to.height) return;
  const dx = fromRect.left - to.left, dy = fromRect.top - to.top;
  const sx = Math.max(0.05, fromRect.width / to.width), sy = Math.max(0.05, fromRect.height / to.height);
  sheet.style.transition = "none";
  sheet.style.transformOrigin = "top left";
  sheet.style.transform = "translate(" + dx.toFixed(1) + "px," + dy.toFixed(1) + "px) scale(" + sx.toFixed(3) + "," + sy.toFixed(3) + ")";
  sheet.style.opacity = "0.4";
  void sheet.offsetWidth; /* reflow: commit the start state */
  sheet.style.transition = "";
  requestAnimationFrame(() => {
    sheet.style.transform = "translate(0, 0) scale(1, 1)";
    sheet.style.opacity = "1";
  });
}
let homeSearchOrigin = null;
function openHomeSearch(origin) {
  if (searchPanelOpen) return;
  homeSearchOrigin = origin || null;
  const panel = $("homeSearchPanel"), pill = homeSearchOrigin || document.querySelector(".search-pill");
  if (!panel || !pill) return;
  searchPanelOpen = true;
  const pillRect = pill.getBoundingClientRect();
  panel.classList.remove("hidden");
  panel.setAttribute("aria-hidden", "false");
  const pi = $("homeSearchPanelInput"), si = $("homeSearch");
  if (pi && si) pi.value = si.value || "";
  renderHomeSuggestions(pi ? pi.value : "");
  homeSearchSheetFlip(pillRect);
  const bar = document.querySelector(".search-panel-bar");
  if (bar) bar.classList.toggle("has-text", !!(pi && pi.value));
  if (pi && !pi.value) typeHomeSearchHint();
  try { if (pi) pi.focus(); } catch (e) { /* focus is best-effort */ }
}
function closeHomeSearch() {
  if (!searchPanelOpen) return;
  searchPanelOpen = false;
  clearInterval(searchHintTimer);
  const panel = $("homeSearchPanel"), pill = homeSearchOrigin || document.querySelector(".search-pill");
  const sheet = document.querySelector(".search-panel-sheet");
  if (!panel || !sheet) return;
  panel.setAttribute("aria-hidden", "true");
  /* Reverse the lerp: the sheet shrinks back toward the pill, then hides. */
  if (pill) {
    const from = sheet.getBoundingClientRect();
    const to = pill.getBoundingClientRect();
    if (from.width && to.width) {
      sheet.style.transformOrigin = "top left";
      sheet.style.transform = "translate(" + (to.left - from.left).toFixed(1) + "px," + (to.top - from.top).toFixed(1) + "px) scale(" + (to.width / from.width).toFixed(3) + "," + (to.height / from.height).toFixed(3) + ")";
      sheet.style.opacity = "0";
    }
  }
  setTimeout(() => {
    panel.classList.add("hidden");
    sheet.style.transform = "";
    sheet.style.opacity = "";
  }, 230);
}
function wireHomeSearch() {
  const pill = document.querySelector(".search-pill");
  const si = $("homeSearch"), pi = $("homeSearchPanelInput");
  if (pill) pill.addEventListener("click", () => openHomeSearch());
  const sb = $("gpSearchBtn");
  if (sb) sb.addEventListener("click", () => openHomeSearch(sb));
  document.querySelectorAll("[data-gp-tab]").forEach((t) => t.addEventListener("click", () => {
    const go = t.getAttribute("data-gp-tab");
    if (go === "search") return openHomeSearch(t);
    document.querySelectorAll("[data-gp-tab]").forEach((x) => { const on = x === t; x.classList.toggle("on", on); if (on) x.setAttribute("aria-current", "page"); else x.removeAttribute("aria-current"); });
    if (go === "top") window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
    if (go === "host") { const h = document.querySelector(".host-card"); if (h) h.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" }); }
  }));
  if (si) si.addEventListener("focus", () => openHomeSearch());
  if (pi) pi.addEventListener("input", () => {
    const q = pi.value;
    if (si) si.value = q;
    filterHomeEvents(q.trim().toLowerCase());
    renderHomeSuggestions(q);
    clearInterval(searchHintTimer);
    const bar = document.querySelector(".search-panel-bar");
    if (bar) bar.classList.toggle("has-text", !!q);
    if (!q) typeHomeSearchHint();
  });
  const closeBtn = $("homeSearchClose");
  if (closeBtn) closeBtn.addEventListener("click", () => closeHomeSearch());
  const panel = $("homeSearchPanel");
  if (panel) panel.addEventListener("click", (e) => { if (e.target === panel) closeHomeSearch(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && searchPanelOpen) closeHomeSearch(); });
}
function wireHomeMenu() {
  const btn = $("homeMenuBtn"), menu = $("homeMenu");
  if (!btn || !menu) return;
  btn.addEventListener("click", (e) => { e.stopPropagation(); menu.classList.toggle("hidden"); });
  document.addEventListener("click", (e) => {
    if (menu.classList.contains("hidden")) return;
    if (!menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) menu.classList.add("hidden");
  });
  menu.querySelectorAll("[data-home-go]").forEach((b) => b.addEventListener("click", () => {
    menu.classList.add("hidden");
    const go = b.getAttribute("data-home-go");
    if (go === "signin") {
      $("homeScreen").classList.add("hidden");
      $("loginScreen").classList.remove("hidden");
      bootLogin();
    } else if (go === "host") {
      const host = document.querySelector(".host-card");
      if (host && host.scrollIntoView) host.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (go === "browse") {
      const evs = $("homeEvents");
      if (evs && evs.scrollIntoView) evs.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }));
}

async function submitSignup(ev) {
  ev.preventDefault();
  showErr("signupError", "");
  const body = {
    p_business_name: $("suBiz").value.trim(),
    p_owner_name: $("suName").value.trim(),
    p_pin: $("suPin").value.trim(),
    p_whatsapp: $("suWhatsapp").value.trim(),
  };
  let r;
  try { r = await rpc("signup_tenant", body); }
  catch (e) { showErr("signupError", e.message); return; }
  if (!r.ok) { showErr("signupError", r.message || "Could not create your store."); return; }
  session = r; saveSession();
  $("signupForm").classList.add("hidden");
  $("hostBtn").classList.add("hidden");
  const done = $("signupDone");
  done.classList.remove("hidden");
  done.innerHTML = `
    <h3>Your store is open</h3>
    <p>Your buyer shop link:<br><strong>${esc(location.origin + location.pathname + "?s=" + r.slug + "&shop")}</strong></p>
    <p>Your recovery code — write it down now, it is shown only once:<br>
       <span class="mono" style="font-size:20px">${esc(r.recovery_code || "")}</span></p>
    <p class="tiny muted">Your store starts on a free 30-day trial. Add your first event, set your bank details in Settings, and share your shop link.</p>
    <button type="button" class="btn primary big" id="suGo">Go to my store</button>`;
  $("suGo").addEventListener("click", () => goStoreTeam(r.slug));
}

/* ---------------- buyer shop (public) ---------------- */
let shopData = null;   // public_shop result
let shopEvent = null;  // event the buyer picked

function shopUrl() {
  return location.origin + location.pathname + "?s=" + encodeURIComponent(ACTIVE_SLUG) + "&shop";
}

async function openShop() {
  /* Loading and error states paint before public_shop answers, so
     resolve the root skin first (known kept, unknown/corrupt to
     Show Stopper); the shop's own theme applies on success below. */
  applySkin(document.documentElement.dataset.skin);
  $("shopSteps").classList.add("hidden");
  $("loginScreen").classList.add("hidden");
  $("app").classList.add("hidden");
  $("shopScreen").classList.remove("hidden");
  railMessage(shopRail, $("shopEvents"), "<p class=\"muted\">Loading events…</p>");
  $("shopForm").classList.add("hidden");
  $("shopDone").classList.add("hidden");
  try {
    shopData = await rpc("public_shop", { p_slug: ACTIVE_SLUG });
  } catch (e) {
    railMessage(shopRail, $("shopEvents"), "<p class=\"error\">" + esc(e.message) + "</p>");
    return;
  }
  if (!shopData.ok) {
    railMessage(shopRail, $("shopEvents"), "<p class=\"error\">" + esc(shopData.message || "Shop unavailable.") + "</p>");
    return;
  }
  applySkin(shopData.theme || "showstopper");
  $("shopBiz").textContent = shopData.business_name;
  shopData.events = (shopData.events || []).filter(sellableEvent);
  const evs = shopData.events;
  if (evs.length) buildStubRail(shopRail, $("shopEvents"), evs.map((e, i) => eventStubHTML(e, {
    idx: i,
    cls: "rail-card",
    attrs: `data-shop-ev="${e.id}"`,
    aria: "Buy tickets for " + e.name,
    cta: "Buy Tickets"
  })).join(""));
  else railMessage(shopRail, $("shopEvents"), "<p class=\"muted\">No events are on sale right now.</p>");
  $("shopEvents").querySelectorAll("[data-shop-ev]").forEach((b) =>
    b.addEventListener("click", () => selectShopEvent(b.getAttribute("data-shop-ev"))));
  $("shopEvents").querySelectorAll(".pick-card").forEach((card, i) => tintCard(card, evs[i].flyer_url));
}

/* Checkout: pick quantities across ticket types and add-ons, answer the
   organiser's questions, see the full summary before placing the order. */
let shopCart = {};
let lastShopOrder = null;

function selectShopEvent(id) {
  shopEvent = (shopData.events || []).find((e) => e.id === id);
  if (!shopEvent) return;
  shopCart = {};
  closeShopTypeSheet();
  $("shopFormTitle").textContent = "Your order";
  const hero = $("shopHero");
  if (hero) {
    hero.classList.remove("hidden");
    const img = $("shopHeroImg");
    if (shopEvent.flyer_url) { img.src = shopEvent.flyer_url; img.alt = shopEvent.name + " flyer"; img.classList.remove("hidden"); }
    else img.classList.add("hidden");
    $("shopHeroKicker").textContent = (shopData.business_name || "") + " presents";
    $("shopHeroName").textContent = shopEvent.name;
    $("shopHeroMeta").textContent = [fmtDate(shopEvent.event_date), shopEvent.start_time, shopEvent.venue].filter(Boolean).join(" • ");
    $("shopHeroAvatar").textContent = (shopData.business_name || "T").trim().charAt(0).toUpperCase();
    tintCard(hero, shopEvent.flyer_url);
    $("shopHeroHost").textContent = "Hosted by " + (shopData.business_name || "");
    $("shopHeroSold").textContent = shopEvent.sold > 0 ? shopEvent.sold + (shopEvent.sold === 1 ? " ticket sold" : " tickets sold") : "";
    $("shopHeroChips").innerHTML = (shopEvent.types || []).filter((t) => !t.is_addon)
      .map((t) => `<span>${esc(t.name)} — ${money(t.price)}</span>`).join("");
  }
  renderShopTypes();
  renderShopQuestions();
  $("shopForm").classList.remove("hidden");
  $("shopSteps").classList.remove("hidden");
  updateSteps(1);
  try {
    if (!$("shopName").value) $("shopName").value = localStorage.getItem("to_buyer_name") || "";
    if (!$("shopPhone").value) $("shopPhone").value = localStorage.getItem("to_buyer_phone") || "";
  } catch (e) { /* private mode: no memory, no problem */ }
  $("shopDone").classList.add("hidden");
  const bank = ((shopData && shopData.bank_details) || "").trim();
  $("shopFormBankBox").classList.toggle("hidden", !bank);
  if (bank) $("shopFormBank").textContent = bank;
  /* No bank details set: say so plainly and calmly in the form itself,
     never a silent blank where the payment route should be. */
  const nb = $("shopNoBank");
  if (nb) nb.classList.toggle("hidden", !!bank);
  updateShopSummary();
  $("shopForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* Buyer-shop ticket card: a product, not a form row — monogram tile, name,
   price at a glance, white-pill quantity control. Tapping the card (not the
   stepper) grows its detail sheet out of it (Zee Palm reel). */
function shopTypeRow(t) {
  const q = shopCart[t.id] || 0;
  const initial = (t.name || "?").trim().charAt(0).toUpperCase();
  return `<div class="type-row${q > 0 ? " has-qty" : ""}" data-type-card="${t.id}" role="button" tabindex="0"
      aria-label="${esc(t.name)} ticket, ${money(t.price)} each. Tap for details.">
    <span class="type-tile" aria-hidden="true">${esc(initial)}</span>
    <div class="type-info"><strong>${esc(t.name)}</strong>
      <div class="type-price-row"><span class="type-price">${money(t.price)}</span><span class="type-per muted">${t.is_addon ? "per add-on" : "per ticket"}</span></div></div>
    <div class="stepper">
      <button type="button" class="step-btn" data-step="${t.id}|-1" aria-label="One less">−</button>
      <span class="step-qty" id="qty-${t.id}">${q}</span>
      <button type="button" class="step-btn" data-step="${t.id}|1" aria-label="One more">+</button>
    </div></div>`;
}

function renderShopTypes() {
  const types = (shopEvent.types || []).filter((t) => !t.is_addon);
  const addons = (shopEvent.types || []).filter((t) => t.is_addon);
  $("shopTypes").innerHTML = types.length
    ? types.map(shopTypeRow).join("")
    : "<p class=\"muted\">No tickets on sale for this event yet.</p>";
  $("shopAddonsWrap").classList.toggle("hidden", !addons.length);
  $("shopAddons").innerHTML = addons.map(shopTypeRow).join("");
  [$("shopTypes"), $("shopAddons")].forEach((box) => box.querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const [id, d] = b.getAttribute("data-step").split("|");
      shopCart[id] = Math.min(20, Math.max(0, (shopCart[id] || 0) + Number(d)));
      const el = $("qty-" + id); if (el) el.textContent = shopCart[id];
      const card = box.querySelector('[data-type-card="' + id + '"]');
      if (card) card.classList.toggle("has-qty", shopCart[id] > 0);
      if (shopTypeSheetId === id) syncShopTypeSheetQty();
      shopQtyBump(id, Number(d), b);
    })));
  // Tapping a ticket card grows its detail sheet; stepper taps stay on the card.
  [$("shopTypes"), $("shopAddons")].forEach((box) => box.querySelectorAll("[data-type-card]").forEach((card) =>
    card.addEventListener("click", (e) => {
      if (e.target.closest("[data-step]")) return;
      openShopTypeSheet(card.getAttribute("data-type-card"));
    })));
  [$("shopTypes"), $("shopAddons")].forEach((box) => box.querySelectorAll("[data-type-card]").forEach((card) =>
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openShopTypeSheet(card.getAttribute("data-type-card")); }
    })));
  /* Choice cards (premium swatch pattern): each card leans a few degrees
     toward the pointer and settles flat when it leaves; the press-down
     is the existing :active scale. Transform only, no layout. */
  [$("shopTypes"), $("shopAddons")].forEach((box) => box.querySelectorAll("[data-type-card]").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      if (reducedMotion()) return;
      const r = card.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      card.style.setProperty("--ry", (px * 7).toFixed(2) + "deg");
      card.style.setProperty("--rx", (-py * 7).toFixed(2) + "deg");
    });
    card.addEventListener("pointerleave", () => {
      card.style.setProperty("--rx", "0deg");
      card.style.setProperty("--ry", "0deg");
    });
  }));
  applyShopTypeTints();
}

/* Per-type tints (premium swatch pattern: each card takes the colours of
   its own shade): the event flyer's tint family, stepped round the wheel
   so each type is distinct. Applied as a --type-hue variable the CSS
   reads; without a flyer the cards keep the house gradient. */
function applyShopTypeTints(baseHue) {
  const cards = document.querySelectorAll("#shopTypes [data-type-card], #shopAddons [data-type-card]");
  if (!cards.length) return;
  if (baseHue == null) {
    if (shopEvent && shopEvent.flyer_url) {
      flyerTint(shopEvent.flyer_url, (c) => applyShopTypeTints(Math.round(c.h)));
    }
    return;
  }
  cards.forEach((card, i) => {
    card.style.setProperty("--type-hue", String((baseHue + i * 47) % 360));
    card.classList.add("has-tint");
  });
}

/* Ticket detail sheet (Zee Palm reel): the sheet grows out of the tapped
   card and its sections cascade in staggered — title/price first, then the
   event details, then quantity. The sheet stepper is the same cart as the
   card's, so the two never disagree. */
let shopTypeSheetId = null;
function openShopTypeSheet(id) {
  const t = (shopEvent.types || []).find((x) => x.id === id);
  if (!t) return;
  shopTypeSheetId = id;
  const sheet = $("shopTypeSheet");
  $("shopTypeSheetTile").textContent = (t.name || "?").trim().charAt(0).toUpperCase();
  $("shopTypeSheetName").textContent = t.name;
  $("shopTypeSheetPrice").textContent = money(t.price);
  $("shopTypeSheetPer").textContent = t.is_addon ? "per add-on" : "per ticket";
  $("shopTypeSheetEvent").textContent = shopEvent.name || "";
  $("shopTypeSheetWhen").textContent = [fmtDate(shopEvent.event_date), shopEvent.start_time].filter(Boolean).join(" • ");
  $("shopTypeSheetWhere").textContent = shopEvent.venue || "";
  syncShopTypeSheetQty();
  sheet.classList.remove("hidden");
  sheet.setAttribute("aria-hidden", "false");
  // Restart the staggered entrance on every open.
  const card = sheet.querySelector(".type-sheet-card");
  card.classList.remove("is-open");
  void card.offsetWidth;
  card.classList.add("is-open");
}
function syncShopTypeSheetQty() {
  if (!shopTypeSheetId) return;
  const q = shopCart[shopTypeSheetId] || 0;
  const t = (shopEvent.types || []).find((x) => x.id === shopTypeSheetId);
  $("shopTypeSheetQty").textContent = q;
  $("shopTypeSheetLine").textContent = q > 0 && t
    ? q + " × " + t.name + " — " + money(Number(t.price) * q)
    : "Tap + to add this ticket to your order.";
}
function setShopTypeSheetQty(d, sourceEl) {
  if (!shopTypeSheetId) return;
  shopCart[shopTypeSheetId] = Math.min(20, Math.max(0, (shopCart[shopTypeSheetId] || 0) + d));
  const el = $("qty-" + shopTypeSheetId); if (el) el.textContent = shopCart[shopTypeSheetId];
  const card = document.querySelector('[data-type-card="' + shopTypeSheetId + '"]');
  if (card) card.classList.toggle("has-qty", shopCart[shopTypeSheetId] > 0);
  syncShopTypeSheetQty();
  shopQtyBump(shopTypeSheetId, d, sourceEl);
}
function closeShopTypeSheet() {
  const sheet = $("shopTypeSheet");
  if (!sheet || sheet.classList.contains("hidden")) return;
  sheet.classList.add("hidden");
  sheet.setAttribute("aria-hidden", "true");
  shopTypeSheetId = null;
}

function renderShopQuestions() {
  const qs = Array.isArray(shopEvent.questions) ? shopEvent.questions : [];
  $("shopQuestions").innerHTML = qs.map((q, i) =>
    `<label>${esc(q)}<input id="shopQ${i}" data-question="${esc(q)}"></label>`).join("");
}

function shopLines() {
  return (shopEvent.types || [])
    .filter((t) => (shopCart[t.id] || 0) > 0)
    .map((t) => ({ type: t, qty: shopCart[t.id] }));
}
function shopTotalCalc() {
  return shopLines().reduce((s, l) => s + Number(l.type.price) * l.qty, 0);
}

/* The live ticket (premium build-your-own pattern): the order summary is
   a perforated ticket in the app's ticket/notch language. Each picked
   type is a line with a ×n badge once qty > 1 and its line total; a
   dashed tear with side notches separates the lines from the live total;
   the header carries a pip per ticket picked plus the count.
   Presentation only — the order it carries into submit is exactly the
   old summary's (same lines, same RPC, same confirmation). */
let shopDropTypeId = null; /* the type whose line just dropped onto the ticket */
function updateShopSummary() {
  const lines = shopLines();
  const total = shopTotalCalc();
  const planPct = shopEvent && shopEvent.plan_pct ? Number(shopEvent.plan_pct) : null;
  const totalQty = lines.reduce((s, l) => s + l.qty, 0);
  const pips = totalQty
    ? Array.from({ length: Math.min(totalQty, 10) }, () => "<i></i>").join("") +
      (totalQty > 10 ? "<em>+" + (totalQty - 10) + "</em>" : "")
    : "";
  let html = `<div class="live-ticket-head"><img class="live-ticket-mark" src="assets/g-pass-stub.svg" alt="G Pass ticket" width="660" height="340" decoding="async"><span class="live-ticket-title">Your ticket</span>` +
    `<span class="live-ticket-pips" data-pips="${totalQty}">${pips}<b>${totalQty} ticket${totalQty === 1 ? "" : "s"}</b></span></div>`;
  if (lines.length) {
    html += `<div class="live-ticket-lines">` + lines.map((l) => {
      const dropping = l.type.id === shopDropTypeId ? " is-dropping" : "";
      const badge = l.qty > 1 ? `<span class="lt-qty">×${l.qty}</span>` : "";
      return `<div class="live-ticket-line${dropping}" data-ticket-line="${esc(l.type.id)}"><span class="lt-name">${esc(l.type.name)}${l.type.is_addon ? ` <span class="lt-addon">add-on</span>` : ""}${badge}</span><strong>${money(Number(l.type.price) * l.qty)}</strong></div>`;
    }).join("") + `</div>` +
      `<div class="live-ticket-perf" aria-hidden="true"></div>` +
      `<div class="live-ticket-total"><span>Total</span><strong>${money(total)}</strong></div>`;
    if (planPct) {
      const dep = Math.round(total * planPct) / 100;
      html += `<p class="plan-note">Payment plan: pay a deposit of <strong>${money(dep)}</strong> (${planPct}%) to book, and the balance of <strong>${money(total - dep)}</strong> after — the organiser tracks it for you.</p>`;
    }
  } else {
    html += "<p class=\"muted\">Choose your tickets above.</p>";
  }
  $("shopSummary").innerHTML = html;
  /* The order's one hero: the total at full scale above the Place
     order pill (the transfer-screen standard, 23 Dec 2026). With a
     payment plan the deposit due today rides under it. */
  const ht = $("shopHeroTotal");
  if (ht) {
    ht.classList.toggle("hidden", !lines.length);
    if (lines.length) {
      ht.innerHTML = `<span class="oht-label">Total</span><span class="oht-amount">${money(total)}</span>` +
        (planPct ? `<span class="oht-plan">or ${money(Math.round(total * planPct) / 100)} deposit today</span>` : "");
    }
  }
  shopDropTypeId = null; /* the drop plays once, on the render that follows the tap */
  const submitBtn = document.querySelector("#shopForm button[type=submit]");
  // Never overwrite the button while it is mid-animation (spinner/tick):
  // its label is restored when the animation finishes.
  if (submitBtn && !submitBtn.classList.contains("is-working") && !submitBtn.classList.contains("is-done"))
    submitBtn.textContent = lines.length ? "Place order \u2022 " + money(total) : "Place order";
  updateSteps(lines.length ? 2 : 1);
}

/* Fly-to-ticket (premium fly-to-cart pattern, destination the live
   ticket): when the buyer taps + a small ticket token arcs from the
   ticket-type card to the live ticket and shrinks onto it; on landing
   the ticket pops once. Reduced motion just adds — no flight. Layout is
   read once at take-off (the pattern's own rule), the flight itself is
   transform and opacity only. */
function flyToTicket(sourceEl, typeId) {
  const target = $("shopSummary");
  if (!sourceEl || !target) return;
  if (reducedMotion()) return;
  let s, t;
  try {
    s = sourceEl.getBoundingClientRect();
    t = target.getBoundingClientRect();
  } catch (e) { return; }
  if (!s || !t || !s.width || !t.width) return;
  const type = (shopEvent && shopEvent.types || []).find((x) => x.id === typeId);
  const tok = document.createElement("div");
  tok.className = "fly-token";
  tok.innerHTML = `<span class="fly-token-initial">${esc(((type && type.name) || "?").trim().charAt(0).toUpperCase())}</span><span class="fly-token-name">${esc(type ? type.name : "")}</span>`;
  document.body.appendChild(tok);
  const p0 = { x: s.left + s.width / 2, y: s.top + s.height / 2 };
  const p2 = { x: t.left + t.width / 2, y: t.top + Math.min(44, t.height / 2) };
  const lift = Math.max(70, Math.min(220, Math.abs(p2.y - p0.y) * 0.35 + 60));
  const p1 = { x: (p0.x + p2.x) / 2, y: Math.min(p0.y, p2.y) - lift };
  const at = (p, r, sc) => "translate(" + p.x.toFixed(1) + "px, " + p.y.toFixed(1) + "px) translate(-50%, -50%) rotate(" + r + "deg) scale(" + sc + ")";
  const mid = { x: (p0.x + 2 * p1.x + p2.x) / 4, y: (p0.y + 2 * p1.y + p2.y) / 4 };
  const land = () => { tok.remove(); popLiveTicket(); };
  if (typeof tok.animate === "function") {
    const anim = tok.animate([
      { transform: at(p0, 0, 1), opacity: 1 },
      { transform: at(mid, 10, 0.85), opacity: 1, offset: 0.5 },
      { transform: at(p2, 0, 0.55), opacity: 1 }
    ], { duration: 620, easing: "cubic-bezier(.22, 1, .36, 1)" });
    if (anim) anim.onfinish = land;
    setTimeout(() => { if (tok.isConnected) land(); }, 750);
  } else {
    land();
  }
}
function popLiveTicket() {
  const t = $("shopSummary");
  if (!t) return;
  t.classList.remove("is-popping");
  void t.offsetWidth;
  t.classList.add("is-popping");
}
/* One place where a quantity change reaches the summary: a rise drops the
   type onto the ticket (line drop + flight); a fall just re-renders. */
function shopQtyBump(id, delta, sourceEl) {
  if (delta > 0) {
    shopDropTypeId = id;
    flyToTicket(sourceEl, id);
  }
  updateShopSummary();
}

/* Add-to-calendar (.ics) built locally — event times are free text like
   "7:00 PM", so parse them; an end time past midnight rolls to next day. */
function icsFor(ev, label) {
  const parse = (s) => {
    const m = String(s || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
    if (!m) return null;
    let hh = Number(m[1]) % 12;
    if (/pm/i.test(m[3] || "")) hh += 12;
    return { hh, mm: Number(m[2] || 0) };
  };
  const d = String(ev.event_date || "").slice(0, 10).replace(/-/g, "");
  if (!d) return null;
  const st = parse(ev.start_time) || { hh: 19, mm: 0 };
  let en = parse(ev.end_time) || { hh: 23, mm: 0 };
  const start = new Date(Date.UTC(2000, 0, 1, st.hh, st.mm));
  let end = new Date(Date.UTC(2000, 0, 1, en.hh, en.mm));
  if (end <= start) end = new Date(end.getTime() + 24 * 3600 * 1000);
  const stamp = (base, addDays) => {
    const t = new Date(base.getTime() + addDays * 24 * 3600 * 1000);
    return d + "T" + String(t.getUTCHours()).padStart(2, "0") + String(t.getUTCMinutes()).padStart(2, "0") + "00";
  };
  const endDay = end.getUTCDate() !== start.getUTCDate() ? 1 : 0;
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//G Pass//EN", "BEGIN:VEVENT",
    "UID:" + Date.now() + "@gpass", "DTSTAMP:" + stamp(start, 0),
    "DTSTART:" + stamp(start, 0), "DTEND:" + stamp(end, endDay),
    "SUMMARY:" + String(label || ev.name || "Event").replace(/[\n,;]/g, " "),
    "LOCATION:" + String(ev.venue || "").replace(/[\n,;]/g, " "),
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  a.download = String(ev.name || "event").replace(/[^a-z0-9]+/gi, "-") + ".ics";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function uploadReceipt(file) {
  if (file.size > 6 * 1024 * 1024) throw new Error("That file is too big — keep it under 6 MB.");
  let blob = file, ext = (file.name.split(".").pop() || "bin").toLowerCase();
  if (file.type.startsWith("image/") && file.type !== "image/jpeg") {
    // Shrink big screenshots to a reasonable JPEG before upload.
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1400 / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
    cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
    blob = await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.85));
    ext = "jpg";
  }
  const name = Date.now() + "-" + Math.random().toString(36).slice(2, 10) + "." + ext;
  const res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/receipts/" + name, {
    method: "POST",
    headers: { "apikey": CFG.ANON_KEY, "Authorization": "Bearer " + CFG.ANON_KEY, "Content-Type": blob.type || file.type || "application/octet-stream" },
    body: blob
  });
  if (!res.ok) throw new Error("The receipt could not be uploaded. Check your connection and try again.");
  return CFG.SUPABASE_URL.replace(/\/$/, "") + "/storage/v1/object/public/receipts/" + name;
}

/* ---------------- bank apps (buyer shop) ---------------- */
/* Store links only — never invent a URL scheme. The store page shows "Open"
   when the banking app is installed, which is how the buyer gets into it. */
const BANK_APPS = [
  { keys: ["republic"], name: "Republic Bank",
    ios: "https://apps.apple.com/nz/app/republicmobile-tt/id1572835373",
    android: "https://play.google.com/store/apps/details?id=ttic.com.republicprod" },
  { keys: ["first citizens", "fcb"], name: "First Citizens",
    ios: "https://apps.apple.com/nz/app/first-citizens/id1495642922",
    android: "https://play.google.com/store/apps/details?id=com.fcbMobileBanking&hl=en_US" },
  { keys: ["scotia"], name: "Scotiabank",
    ios: "http://itunes.apple.com/app/id1461469582",
    android: "https://play.google.com/store/apps/details?id=com.scotiabank.cca.mobile" },
  { keys: ["rbc"], name: "RBC",
    ios: "https://www.rbcroyalbank.com/caribbean/digital-hub/",
    android: "https://play.google.com/store/apps/details?id=com.rbcc.mobile.android" },
];
function detectBank(text) {
  const t = (text || "").toLowerCase();
  return BANK_APPS.find((b) => b.keys.some((k) => t.includes(k))) || null;
}
const isIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
let lastShopBankCopy = "";

async function submitShopOrder(ev) {
  ev.preventDefault();
  showErr("shopError", "");
  const lines = shopLines();
  if (!lines.length) { showErr("shopError", "Choose at least one ticket."); return; }
  const submitBtn = document.querySelector("#shopForm button[type=submit]");
  // Reserve pattern (Zee Palm reel): the wide button shrinks to a small
  // glass pill with a spinner while the order goes through, then a tick.
  const setShopSubmit = (state) => {
    if (!submitBtn) return;
    submitBtn.classList.toggle("is-working", state === "working");
    submitBtn.classList.toggle("is-done", state === "done");
    submitBtn.disabled = state !== "idle";
  };
  const resetShopSubmit = () => { setShopSubmit("idle"); updateShopSummary(); };
  const answers = {};
  document.querySelectorAll("#shopQuestions [data-question]").forEach((inp) => {
    const v = inp.value.trim();
    if (v) answers[inp.getAttribute("data-question")] = v;
  });
  let receiptUrl = "";
  const f = $("shopReceipt").files && $("shopReceipt").files[0];
  setShopSubmit("working");
  if (f) {
    try { receiptUrl = await uploadReceipt(f); }
    catch (e) { resetShopSubmit(); showErr("shopError", e.message); return; }
  }
  let r;
  try {
    r = await rpc("place_order", {
      p_slug: ACTIVE_SLUG, p_event_id: shopEvent.id,
      p_lines: lines.map((l) => ({ type_id: l.type.id, qty: l.qty })),
      p_buyer_name: $("shopName").value.trim(), p_buyer_whatsapp: $("shopPhone").value.trim(),
      p_receipt_url: receiptUrl || null,
      p_answers: Object.keys(answers).length ? answers : null
    });
  } catch (e) { resetShopSubmit(); showErr("shopError", e.message); return; }
  if (!r.ok) { resetShopSubmit(); showErr("shopError", r.message || "Could not place the order."); return; }
  setShopSubmit("done");
  closeShopTypeSheet();
  lastShopOrder = { event: shopEvent, result: r };
  const linesText = lines.map((l) => l.qty + " × " + l.type.name).join(", ");
  $("shopDone").classList.remove("hidden");
  $("shopDoneRef").textContent = r.ref;
  updateSteps(3);
  try {
    localStorage.setItem("to_buyer_name", $("shopName").value.trim());
    localStorage.setItem("to_buyer_phone", $("shopPhone").value.trim());
  } catch (e) { /* ignore */ }
  const num = (r.owner_whatsapp || "").replace(/[^0-9]/g, "");
  const due = r.deposit_due != null ? r.deposit_due : r.total;
  $("shopDoneText").textContent = "Thank you, " + $("shopName").value.trim() + ". Your order " +
    "(reference " + r.ref + "): " + linesText + " for " + r.event_name + " — total " + money(r.total) + ". " +
    (r.deposit_due != null
      ? "This event offers a payment plan: pay the deposit of " + money(r.deposit_due) + " now and the balance later. "
      : "") +
    ((r.bank_details || "").trim()
      ? "Pay using the details below" + (num ? ", then send your order to the organiser on WhatsApp" : "")
      : (r.card_link || "").trim()
        ? "Pay by card using the link below"
        : "The organiser will contact you on WhatsApp with how to pay") + ". " +
    "Your tickets are confirmed once the organiser accepts the order." +
    (receiptUrl ? " Your receipt was attached to the order." : "");
  const bank = (r.bank_details || "").trim();
  $("shopBankBox").classList.toggle("hidden", !bank);
  const dnb = $("shopDoneNoBank");
  if (dnb) dnb.classList.toggle("hidden", !!bank);
  if (bank) {
    $("shopBank").textContent = bank;
    const dueEl = $("shopBankDue");
    dueEl.textContent = "";
    dueEl.append(document.createTextNode("Pay " + money(due) + " by bank transfer"),
      document.createElement("br"),
      document.createTextNode("Reference: " + r.ref));
    lastShopBankCopy = "Pay " + money(due) + " by bank transfer\nReference: " + r.ref + "\n" + bank;
    const app = $("shopBankApp"), found = detectBank(bank);
    if (found) {
      app.href = isIOS() ? found.ios : found.android;
      app.textContent = "Open " + found.name + " app";
      app.classList.remove("hidden");
    } else app.classList.add("hidden");
  }
  const card = (r.card_link || "").trim();
  $("shopCardBox").classList.toggle("hidden", !card);
  if (card) {
    $("shopCardBtn").href = card;
    $("shopCardNote").textContent = "Pay " + money(r.deposit_due != null ? r.deposit_due : r.total) +
      " by card and use reference " + r.ref + " so the organiser can match your payment.";
  }
  const wa = $("shopWa");
  if (num) {
    const msg = "Hello " + shopData.business_name + ", I just ordered " + linesText +
      " for " + r.event_name + " (total " + money(r.total) + ", reference " + r.ref + "). My name is " +
      $("shopName").value.trim() + ". I am paying by " + (card ? "card / " : "") + "bank transfer.";
    wa.href = "https://wa.me/" + num + "?text=" + encodeURIComponent(msg);
    wa.classList.remove("hidden");
  } else wa.classList.add("hidden");
  // The form fades out under the tick (~480ms) instead of vanishing, so the
  // tick is actually seen; the confirmation above is already live.
  const shopFormEl = $("shopForm");
  shopFormEl.classList.add("shop-form-leaving");
  setTimeout(() => {
    shopFormEl.classList.add("hidden");
    shopFormEl.classList.remove("shop-form-leaving");
    if (submitBtn) {
      submitBtn.classList.remove("is-working", "is-done");
      submitBtn.disabled = false;
      submitBtn.textContent = "Place order \u2022 " + money(shopTotalCalc());
    }
  }, 480);
  $("shopDone").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------------- buyer orders inbox (team) ---------------- */
async function loadOrders() {
  const box = $("ordersList");
  let r;
  try { r = await authed("list_orders", {}); } catch (e) { box.innerHTML = ""; return; }
  if (!r.ok) { box.innerHTML = ""; return; }
  const orders = r.orders || [];
  if (!orders.length) { box.innerHTML = "<p class=\"muted\">No buyer orders yet. Orders from the ticket shop land here.</p>"; return; }
  box.innerHTML = orders.map((o) => {
    const total = Number(o.total || 0), paidAmt = Number(o.paid_amount || 0);
    const balance = Math.max(0, total - paidAmt);
    const answers = o.answers && typeof o.answers === "object"
      ? Object.entries(o.answers).map(([k, v]) => `<div class="tiny muted">${esc(k)}: ${esc(v)}</div>`).join("") : "";
    return `
    <div class="order-row">
      <div class="row-between">
        <span><strong>${esc(o.buyer_name)}</strong> — ${esc(o.event_name)}<br>
          ${(o.lines || []).map((l) => l.qty + " × " + esc(l.type_name) + (l.is_addon ? " (add-on)" : "")).join(", ")}<br>
          ${money(total)}${paidAmt > 0 ? ` • paid ${money(paidAmt)}` : ""}${balance > 0 && o.status !== "declined" ? ` • balance ${money(balance)}` : ""} • ref ${esc(o.ref || "")} • ${esc(new Date(o.created_at).toLocaleString())}</span>
        <span class="chip ${o.status === "new" ? "" : o.status === "issued" ? "used" : "void"}">${esc(o.status.toUpperCase())}</span>
      </div>
      ${answers}
      ${o.buyer_whatsapp ? `<div><a href="https://wa.me/${esc(o.buyer_whatsapp.replace(/[^0-9]/g, ""))}" target="_blank" rel="noopener">Message buyer on WhatsApp</a></div>` : ""}
      ${o.receipt_url ? `<div><a href="${esc(o.receipt_url)}" target="_blank" rel="noopener">View payment receipt</a></div>` : ""}
      ${o.status === "new" ? `<div style="margin-top:8px">
        ${balance > 0 ? `<button type="button" class="btn small" data-pay="${o.group}">Record payment</button>` : ""}
        <button type="button" class="btn primary small" data-convert="${o.group}">Issue tickets${paidAmt >= total ? " (paid)" : " (unpaid)"}</button>
        <button type="button" class="btn ghost small" data-decline="${o.group}">Decline</button></div>` : ""}
    </div>`;
  }).join("");
  box.querySelectorAll("[data-pay]").forEach((b) => b.addEventListener("click", async () => {
    const amt = prompt("Payment received toward this order (TT$):");
    if (!amt) return;
    const r2 = await authed("record_order_payment", { p_group: b.getAttribute("data-pay"), p_amount: Number(amt) })
      .catch((e) => ({ ok: false, message: e.message }));
    toast(r2.ok ? "Payment recorded. Balance: " + money(r2.balance) : (r2.message || "Could not record."));
    if (r2.ok) loadOrders();
  }));
  box.querySelectorAll("[data-convert]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    let r2;
    try { r2 = await authed("convert_order", { p_group: b.getAttribute("data-convert") }); }
    catch (e) { toast(e.message); b.disabled = false; return; }
    if (!r2.ok) { toast(r2.message || "Could not issue."); b.disabled = false; return; }
    toast("Tickets issued: " + (r2.tickets || []).map((t) => t.code).join(", "));
    loadOrders(); loadTickets();
  }));
  box.querySelectorAll("[data-decline]").forEach((b) => b.addEventListener("click", async () => {
    let r2;
    try { r2 = await authed("decline_order", { p_group: b.getAttribute("data-decline") }); }
    catch (e) { toast(e.message); return; }
    if (!r2.ok) { toast(r2.message || "Could not decline."); return; }
    loadOrders();
  }));
}

/* ---------------- boot ---------------- */
document.addEventListener("DOMContentLoaded", () => {
  wire();
  loadSession();
  if (session && session.tenant && session.tenant.slug && ACTIVE_SLUG && session.tenant.slug !== ACTIVE_SLUG) {
    // A stored session belongs to one store only — never carry it into another.
    session = null; saveSession();
  }
  // Wear the tenant's skin from the first frame (candy resolves to
  // Show Stopper and the stored key is rewritten clean); home and
  // shop apply their own skin straight after.
  if (session && session.tenant) applySkin(session.tenant.theme || "showstopper");
  if (new URLSearchParams(location.search).has("shop")) {
    // A buyer link always opens the shop — even on a phone where a team
    // member happens to be signed in.
    openShop();
  } else if (!ACTIVE_SLUG) {
    openHome();
  } else if (session && session.token) {
    // Validate the stored session cheaply; enterApp's first RPC will bounce
    // to login if it has expired.
    $("loginScreen").classList.add("hidden");
    $("app").classList.remove("hidden");
    $("bizName").textContent = session.tenant.business_name || "G Pass";
    $("menuUser").textContent = "Signed in as " + session.member.name + " • " + session.member.role;
    $("graceBanner").classList.toggle("hidden", !session.grace);
    applyRoles();
    refreshEvents().then(() => go(role() === "door" ? "door" : "dashboard")).catch(() => forceSignOut());
  } else {
    bootLogin();
  }
});
