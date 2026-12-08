"use strict";
/* ============================================================================
   COUTAIN SHOW — promoter-link event page (Ticket Office).
   One link in, a show with lanes out; the ticket checkout carries the ride
   to the show and home after as part of the same purchase.

   WHAT THIS PAGE IS
   - A promoter (or Taylor) shares show.html?show=<slug>. The buyer picks a
     lane, gives name + WhatsApp + home (pickup) address, places the order,
     and is offered both rides on the same page. The ticket and the ride are
     one purchase flow, not two things the buyer has to figure out.
   - THE SHOW COMES FROM AN UPLOADED RECORD, NOT FROM THIS PAGE. The show
     is added through the upload ("Add a show" in Coutain's seat/app,
     built in parallel in the G-Taxi repo): a picture (the poster or
     flyer) and a few details from the promoter — date, venue, start time
     and the lane prices. Coutain puts them in from the promoter, or the
     promoter puts them in directly through the promoter link. Taylor does
     not enter the show; he is not the bottleneck. This page only READS
     the record and renders it. Nothing in this page hard-codes a date,
     venue, lane or price, and no show is invented by this build.
   - The record is read through loadShowRecord() below — one function, one
     fetch. Today it reads shows/<slug>.json, the record in exactly the
     shape the upload writes. Where the upload writes the real record is
     the parallel worker's call; when that lands, only that function's
     fetch target changes. The shape it must return is in shows/README.md.

   TEST vs REAL (read before believing anything on this page)
   - The shipped file shows/coutain-test.json is a TEST show RECORD in the
     upload's shape: test date, test venue, TEST prices, no poster, no
     promoter, no Ticket Office event id and no G-Taxi event id. Its
     checkout is a TEST checkout: it builds a TEST order reference, places
     NO order, moves NO money and calls NO backend. It exists only to
     prove the mechanism.
   - When a real show is uploaded, the record carries the promoter's
     picture, date, venue, start time and lane prices, and checkout calls
     the existing place_order RPC exactly as the shop does (same arguments,
     same endpoint) once the record also carries ticket_office_event_id +
     ticket_office_slug. That real path is built but UNPROVEN live — no
     real show exists yet to place an order against.
   - The ride itself is booked in the G-Taxi rider app, opened by the deep
     links this page builds. The rider app must add the `event-ride` route
     named in shows/README.md; until then the plain `gtaxi://request`
     fallback link (existing route, works today) opens a ride to the venue.

   THE HANDOFF (anchored on G-Taxi PR #475, branch
   event-dispatch-arrive-by-07dec, tip c6a5f4f5)
   - G-Taxi create_ride takes event_id (uuid of a row in public.events) and
     plans the pickup as show start minus travel minus a 5-minute buffer
     (plan_event_ride). The event row must carry event_date (show start)
     and lat/lng (venue position) or planning refuses it.
   - This page hands over, per leg, the exact create_ride body plus the
     deep link that carries it. See buildRidePayload() and shows/README.md.

   THE TRIGGER (8 Dec 2026) — the purchase fills the G868 flow.
   The deep links above only OPEN the rider app; until this trigger,
   nothing on the G868 side ever heard about the purchase. When a REAL
   order is placed, this page now calls G868's record_ticket_purchase
   (same public REST/RPC path as rpc() below, but against the G868
   project in TO_CONFIG): one call issues the G868 ticket code, opens
   the ride request with the buyer's pickup address, and records the
   sale for the four-way split — driver, artist, platform, promoter.
   A TEST order never calls it. If the call fails, the ticket still
   stands in Ticket Office and the ride buttons below still work; the
   panel says so plainly and offers a retry. The G868 side is defined
   in the G-Taxi repo, migration 20261208160000_ticket_purchase_trigger.
   ========================================================================== */
const CFG = window.TO_CONFIG || {};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => "TT$" + Number(n || 0).toLocaleString("en-TT", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

let show = null;
let cart = {};
let lastOrder = null;

function showErr(msg) {
  const e = $("showError");
  e.textContent = msg; e.classList.remove("hidden");
  $("showLoading").classList.add("hidden");
}

function fmtDateLong(isoDate) {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate || "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function fmtTimeShort(iso) {
  // "2026-12-19T19:00:00-04:00" -> "7:00 PM" in the show's own timezone.
  const m = String(iso || "").match(/T(\d{2}):(\d{2})/);
  if (!m) return "";
  let hh = Number(m[1]); const mm = m[2];
  const ap = hh >= 12 ? "PM" : "AM";
  hh = hh % 12 || 12;
  return hh + ":" + mm + " " + ap;
}

/* The show record: one function, one fetch. The record is written by the
   upload ("Add a show"), never by hand. Today it is read from
   shows/<slug>.json — the record in exactly the shape the upload writes.
   When the parallel worker's upload lands and the record lives elsewhere,
   only this function's fetch target changes; the shape it must return is
   fixed in shows/README.md ("the show record — exact fields"). */
async function loadShowRecord(slug) {
  const res = await fetch("shows/" + encodeURIComponent(slug) + ".json", { cache: "no-store" });
  if (!res.ok) return null;
  return res.json();
}

async function boot() {
  const slug = (new URLSearchParams(location.search).get("show") || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    showErr("No show on this link. A promoter link looks like show.html?show=coutain-test — ask the promoter for the full link.");
    return;
  }
  let record;
  try {
    record = await loadShowRecord(slug);
  } catch (e) {
    showErr("Could not load the show. Check your signal and try again.");
    return;
  }
  if (!record) {
    showErr("No show has been added on this link yet. The promoter adds the show — picture, date, venue, start time and lane prices — through the upload, and this page renders it once it is there.");
    return;
  }
  try { show = record; } catch (e) { showErr("This show's details could not be read."); return; }
  if (!show || !Array.isArray(show.lanes) || !show.venue) {
    showErr("This show's record is incomplete — it has no lanes or no venue yet. The promoter finishes it in the upload.");
    return;
  }
  renderShow();
  $("showLoading").classList.add("hidden");
  $("showPage").classList.remove("hidden");
  document.title = show.name + " — Tickets";
}

function renderShow() {
  $("testBanner").classList.toggle("hidden", !show.test_show);
  // The picture comes from the uploaded record. A record with no poster
  // (like the TEST record) renders without one — the page never invents art.
  const poster = $("showPoster");
  if (show.poster_url) {
    poster.src = show.poster_url; poster.alt = show.name + " poster";
    poster.classList.remove("hidden");
  } else poster.classList.add("hidden");
  $("showKicker").textContent = (show.artist || "") + " presents";
  $("showName").textContent = show.name;
  $("showMeta").textContent = [fmtDateLong(show.event_date), show.start_time, show.end_time ? "ends " + show.end_time : ""].filter(Boolean).join(" • ");
  $("showVenue").textContent = (show.venue.name || "") + (show.venue.address ? " — " + show.venue.address : "");
  $("showPromoter").textContent = show.promoter && show.promoter.name ? "Promoter: " + show.promoter.name : "";
  cart = {};
  $("laneList").innerHTML = show.lanes.map((lane) => `
    <div class="type-row">
      <div class="type-info"><strong>${esc(lane.name)}</strong><span class="muted">${money(lane.price)}</span>
        ${lane.description ? `<span class="lane-note">${esc(lane.description)}</span>` : ""}</div>
      <div class="stepper">
        <button type="button" class="step-btn" data-step="${esc(lane.id)}|-1" aria-label="One less">−</button>
        <span class="step-qty" id="qty-${esc(lane.id)}">0</span>
        <button type="button" class="step-btn" data-step="${esc(lane.id)}|1" aria-label="One more">+</button>
      </div>
    </div>`).join("");
  $("laneList").querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const [id, d] = b.getAttribute("data-step").split("|");
      cart[id] = Math.min(20, Math.max(0, (cart[id] || 0) + Number(d)));
      const el = $("qty-" + id); if (el) el.textContent = cart[id];
      updateSummary();
    }));
  updateSummary();
}

function orderLines() {
  return (show.lanes || [])
    .filter((lane) => (cart[lane.id] || 0) > 0)
    .map((lane) => ({ lane, qty: cart[lane.id] }));
}
function orderTotal() {
  return orderLines().reduce((s, l) => s + Number(l.lane.price) * l.qty, 0);
}
function updateSummary() {
  const lines = orderLines();
  const total = orderTotal();
  let html = lines.length
    ? lines.map((l) => `<div class="breakdown-row"><span>${l.qty} × ${esc(l.lane.name)}</span><strong>${money(Number(l.lane.price) * l.qty)}</strong></div>`).join("")
    : "<p class=\"muted\">Choose your tickets above.</p>";
  if (lines.length) html += `<div class="breakdown-row total-row"><span>Total</span><strong>${money(total)}</strong></div>`;
  $("showSummary").innerHTML = html;
  $("orderBtn").textContent = lines.length ? "Place order • " + money(total) : "Place order";
}

async function rpc(fn, args) {
  if (!CFG.SUPABASE_URL || !CFG.ANON_KEY) throw new Error("This app is not configured yet.");
  const res = await fetch(CFG.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: { "Content-Type": "application/json", "apikey": CFG.ANON_KEY, "Authorization": "Bearer " + CFG.ANON_KEY },
    body: JSON.stringify(args)
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) throw new Error((data && (data.message || data.hint)) || ("Server error " + res.status));
  return data;
}

/* The G868 side of the trigger: the same REST/RPC path as rpc(), but
   against the G868 project (TO_CONFIG.G868_*). The intake is a public
   RPC — the static page holds only the public anon key — and it is the
   only writer the page ever calls on G868. */
async function g868Rpc(fn, args) {
  if (!CFG.G868_SUPABASE_URL || !CFG.G868_ANON_KEY) throw new Error("This page is not linked to G868 yet.");
  const res = await fetch(CFG.G868_SUPABASE_URL.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
    method: "POST",
    headers: { "Content-Type": "application/json", "apikey": CFG.G868_ANON_KEY, "Authorization": "Bearer " + CFG.G868_ANON_KEY },
    body: JSON.stringify(args)
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (!res.ok) throw new Error((data && (data.message || data.hint)) || ("Server error " + res.status));
  return data;
}

/* The real path uses the shop's own place_order RPC, unchanged: the same
   arguments the shop sends (p_slug, p_event_id, p_lines, buyer name and
   WhatsApp), plus the pickup address as an order answer so the organiser
   and the ride handoff both have it. */
async function placeRealOrder(lines, buyer) {
  const r = await rpc("place_order", {
    p_slug: show.ticket_office_slug,
    p_event_id: show.ticket_office_event_id,
    p_lines: lines.map((l) => ({ type_id: l.lane.id, qty: l.qty })),
    p_buyer_name: buyer.name, p_buyer_whatsapp: buyer.phone,
    p_receipt_url: null,
    p_answers: { "Pickup address (ride)": buyer.pickup }
  });
  if (!r.ok) throw new Error(r.message || "Could not place the order.");
  return { ref: r.ref, total: r.total, eventName: r.event_name || show.name, real: true, bankDetails: r.bank_details || "", cardLink: r.card_link || "" };
}

function placeTestOrder(lines, buyer) {
  // TEST checkout: no backend call, no money. The order reference is
  // prefixed TEST so it can never be mistaken for a real order.
  const ref = "TEST-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  return { ref, total: orderTotal(), eventName: show.name, real: false, bankDetails: "", cardLink: "" };
}

async function submitOrder(ev) {
  ev.preventDefault();
  const err = $("orderError");
  err.classList.add("hidden");
  const lines = orderLines();
  if (!lines.length) { err.textContent = "Choose at least one ticket."; err.classList.remove("hidden"); return; }
  const buyer = {
    name: $("buyerName").value.trim(),
    phone: $("buyerPhone").value.trim(),
    pickup: $("pickupAddress").value.trim()
  };
  if (!buyer.name) { err.textContent = "Give your name."; err.classList.remove("hidden"); return; }
  if (!buyer.phone) { err.textContent = "Give your WhatsApp number."; err.classList.remove("hidden"); return; }
  if (!buyer.pickup) { err.textContent = "Give your home address — the ride needs a pickup point."; err.classList.remove("hidden"); return; }
  const btn = $("orderBtn");
  btn.disabled = true;
  try {
    const isReal = Boolean(show.ticket_office_event_id && show.ticket_office_slug);
    const order = isReal ? await placeRealOrder(lines, buyer) : placeTestOrder(lines, buyer);
    lastOrder = { order, lines, buyer };
    showOrderDone(order, lines, buyer);
    buildRideOffer(order, lines, buyer);
    // THE TRIGGER: a real order fills the G868 flow; a TEST order never
    // calls G868 and the panel says so.
    if (order.real) sendPurchaseToG868(order, lines, buyer);
    else fillG868PanelTest();
  } catch (e) {
    err.textContent = e.message || "Could not place the order.";
    err.classList.remove("hidden");
  } finally {
    btn.disabled = false;
  }
}

function showOrderDone(order, lines, buyer) {
  $("showForm").classList.add("hidden");
  $("orderDone").classList.remove("hidden");
  $("orderRef").textContent = order.ref;
  $("orderText").textContent = "Thank you, " + buyer.name + ". Your order (" +
    lines.map((l) => l.qty + " × " + l.lane.name).join(", ") + ") for " + order.eventName +
    " — total " + money(order.total) + ".";
  $("orderPayNote").textContent = order.real
    ? "Pay using the details the organiser gave with this show. Your tickets are confirmed once the organiser accepts the order."
    : "TEST ORDER — no payment was taken and no ticket was issued. This is the mechanism test only.";
  document.querySelectorAll("#showSteps [data-step]").forEach((s) => s.classList.toggle("on", s.getAttribute("data-step") === "3"));
  $("orderDone").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ── The trigger: the purchase fills the G868 flow ───────────────────
   One call to G868's record_ticket_purchase. It issues the G868 ticket
   code, opens the ride request with the buyer's pickup address, and
   records the sale for the split — all in one G868 transaction, and
   idempotent on the order reference, so a retry (or a double tap) never
   records the sale twice. The call needs the G868 show id: when the
   venue is not pinned yet there is no show id (seam S3), and the panel
   says that plainly instead of pretending the link went through. */
function g868Lines(lines) {
  return lines.map((l) => ({
    lane_id: l.lane.id,
    lane_name: l.lane.name,
    qty: l.qty,
    price_cents: Math.round(Number(l.lane.price || 0) * 100)
  }));
}

function showG868Panel() { $("g868Panel").classList.remove("hidden"); }

function fillG868PanelTest() {
  showG868Panel();
  $("g868Note").textContent = "TEST ORDER — nothing was sent to G868. On a real order this panel shows your G868 code, your ride request and the sale recorded for the split.";
}

async function sendPurchaseToG868(order, lines, buyer) {
  showG868Panel();
  const err = $("g868Error");
  const retry = $("g868Retry");
  err.classList.add("hidden");
  retry.classList.add("hidden");
  $("g868Note").textContent = "Linking your ticket to G868…";
  if (!show.g_event_id) {
    // Seam S3: no events row until the venue is pinned. The ticket
    // stands in Ticket Office and the ride buttons below still work;
    // the G868 flow fills the moment the venue is pinned and the
    // organiser re-links the show — the buyer does nothing.
    $("g868Note").textContent = "Your ticket is placed, but the show's venue is not pinned in G868 yet, so the G868 code and ride request could not be opened. The ride buttons below still work — tap them to book the ride. Once the venue is pinned, the organiser links the show and this ticket joins the G868 flow.";
    return;
  }
  let r;
  try {
    r = await g868Rpc("record_ticket_purchase", {
      p_ticket_ref: order.ref,
      p_show_id: show.g_event_id,
      p_show_slug: show.show_slug || null,
      p_lines: g868Lines(lines),
      p_buyer_name: buyer.name,
      p_pickup_address: buyer.pickup
    });
  } catch (e) {
    $("g868Note").textContent = "";
    err.textContent = "Your ticket is placed in Ticket Office, but the G868 link did not go through (" + (e.message || "no connection") + "). Your ride buttons below still work — tap them to book the ride.";
    err.classList.remove("hidden");
    retry.classList.remove("hidden");
    retry.onclick = () => sendPurchaseToG868(order, lines, buyer);
    return;
  }
  if (!r || !r.success) {
    $("g868Note").textContent = "";
    err.textContent = "Your ticket is placed in Ticket Office, but the G868 link did not go through (" + ((r && r.error) || "unknown reason") + "). Your ride buttons below still work — tap them to book the ride.";
    err.classList.remove("hidden");
    retry.classList.remove("hidden");
    retry.onclick = () => sendPurchaseToG868(order, lines, buyer);
    return;
  }
  $("g868Code").textContent = r.g868_ticket_code;
  $("g868CodeLine").classList.remove("hidden");
  $("g868RideLine").textContent = "Ride request open — pickup from " + buyer.pickup + ", for show time. Tap a ride button below and the G-Taxi rider app opens with the trip already filled in.";
  $("g868RideLine").classList.remove("hidden");
  $("g868SaleLine").textContent = "Sale recorded for the split — driver, artist, platform, promoter. The money is divided when the show's money is released after the show.";
  $("g868SaleLine").classList.remove("hidden");
  $("g868Note").textContent = r.reused ? "This order was already linked to G868 — same code, nothing recorded twice." : "";
  // The bar now opens the show's ride page inside G868, with this
  // ticket already on it.
  const barLink = $("g868BarLink");
  barLink.href = "https://g868.vercel.app/ride-to-event?ticket_ref=" + encodeURIComponent(order.ref) + "&show_id=" + encodeURIComponent(show.g_event_id);
}

/* ── The ride handoff ────────────────────────────────────────────────────
   Two legs, one purchase. Each leg is an exact create_ride body (the
   G-Taxi edge function PR #475 reads) plus the deep link that carries it
   into the rider app. The rider app must add the `event-ride` route
   (shows/README.md names it); the plain `gtaxi://request` link is the
   fallback that works on the route the app already has. */
function buildRidePayload(order, lines, buyer) {
  const v = show.venue;
  const laneNames = lines.map((l) => l.qty + " × " + l.lane.name).join(", ");
  const meta = {
    ticket_order_ref: order.ref,
    show_name: show.name,
    show_start: show.show_start_iso,
    lanes: laneNames
  };
  const outBody = {
    event_id: show.g_event_id || null,
    pickup_address: buyer.pickup,
    dropoff_lat: v.lat, dropoff_lng: v.lng,
    dropoff_address: [v.name, v.address].filter(Boolean).join(", "),
    payment_method: "chosen in the rider app",
    source: "ticket-office",
    source_metadata: meta
  };
  const backBody = {
    scheduled_for: show.show_end_iso,
    pickup_lat: v.lat, pickup_lng: v.lng,
    pickup_address: [v.name, v.address].filter(Boolean).join(", "),
    dropoff_address: buyer.pickup,
    payment_method: "chosen in the rider app",
    source: "ticket-office",
    source_metadata: { ...meta, return_for_event_id: show.g_event_id || null, leg: "home" }
  };
  const q = (params) => Object.entries(params)
    .filter(([, val]) => val !== null && val !== undefined && val !== "")
    .map(([k, val]) => encodeURIComponent(k) + "=" + encodeURIComponent(String(val))).join("&");
  const outLink = "gtaxi://event-ride?" + q({
    leg: "there", event_id: show.g_event_id || undefined,
    event_name: show.name, arrive_by: show.show_start_iso,
    lat: v.lat, lng: v.lng, dropoff: [v.name, v.address].filter(Boolean).join(", "),
    pickup: buyer.pickup, ticket_ref: order.ref, source: "ticket-office"
  });
  const backLink = "gtaxi://event-ride?" + q({
    leg: "home", scheduled_for: show.show_end_iso,
    pickup_lat: v.lat, pickup_lng: v.lng, pickup: [v.name, v.address].filter(Boolean).join(", "),
    dropoff: buyer.pickup, ticket_ref: order.ref, source: "ticket-office",
    return_for: show.g_event_id || show.show_slug
  });
  const fallbackLink = "gtaxi://request?lat=" + encodeURIComponent(v.lat) + "&lng=" + encodeURIComponent(v.lng);
  return {
    show: show.name, show_start: show.show_start_iso, show_end: show.show_end_iso,
    venue: { name: v.name, address: v.address, lat: v.lat, lng: v.lng },
    ticket_order_ref: order.ref, test_order: !order.real,
    ride_there: {
      create_ride: outBody,
      deep_link: outLink,
      notes: [
        "event_id is the uuid of the row in G-Taxi public.events. It is null here because no such row exists yet for this TEST show; plan_event_ride refuses an event ride with no row ('Event not found').",
        "pickup_lat / pickup_lng are NOT in this payload: the ticket never invents coordinates for the buyer's home. The rider app geocodes pickup_address, or uses the buyer's saved home / live location.",
        "create_ride stamps rides.scheduled_for with the computed pickup (show start minus travel minus a 5-minute buffer) and sets status 'scheduled'. The driver is offered near pickup time, not at booking time.",
        "payment_method is chosen in the rider app (cash / wallet / card / wipay). The ticket money and the ride money are not one charge — they are one purchase flow: one page, one set of details, ticket plus both rides together."
      ]
    },
    ride_home: {
      create_ride: backBody,
      deep_link: backLink,
      notes: [
        "A plain scheduled ride, not an event ride: no event_id. scheduled_for is the show end, so the ride is released for the end of the show.",
        "pickup is the venue (known coordinates); dropoff is the buyer's home address text, geocoded by the rider app."
      ]
    },
    fallback_plain_ride_to_venue: {
      deep_link: fallbackLink,
      note: "Works today on the rider app's existing request route (lat/lng open the map booking). No event planning — a plain ride to the venue."
    }
  };
}

function buildRideOffer(order, lines, buyer) {
  const payload = buildRidePayload(order, lines, buyer);
  const v = show.venue;
  $("legOutText").textContent = "From " + buyer.pickup + " to " + v.name + " — arrive by " +
    fmtTimeShort(show.show_start_iso) + ", " + fmtDateLong(show.event_date) + ".";
  $("legBackText").textContent = "From " + v.name + " to " + buyer.pickup + " — leaving at the end of the show, " +
    fmtTimeShort(show.show_end_iso) + ".";
  const outBtn = $("legOutBtn");
  outBtn.href = payload.ride_there.deep_link;
  const backBtn = $("legBackBtn");
  backBtn.href = payload.ride_home.deep_link;
  const warn = $("legOutWarn");
  if (!show.g_event_id) {
    warn.textContent = "TEST link: no G-Taxi event row exists for this show yet, so this opens the ride with the show's fields and the rider app books a plain ride to the venue. Once the real show's event row exists, the same button carries event_id and the arrive-by planning switches on.";
    warn.classList.remove("hidden");
  } else warn.classList.add("hidden");
  $("payloadOut").textContent = JSON.stringify(payload, null, 2);
  $("copyPayload").onclick = () => copyText(JSON.stringify(payload, null, 2));
  $("copyOutLink").onclick = () => copyText(payload.ride_there.deep_link);
  $("copyBackLink").onclick = () => copyText(payload.ride_home.deep_link);
  $("rideBox").classList.remove("hidden");
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement("textarea");
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); } catch (e2) { /* clipboard unavailable */ }
    ta.remove();
  }
  const n = $("copyNote");
  n.classList.remove("hidden");
  clearTimeout(copyText._h); copyText._h = setTimeout(() => n.classList.add("hidden"), 2000);
}

document.addEventListener("DOMContentLoaded", () => {
  $("showForm").addEventListener("submit", submitOrder);
  boot();
});
