# Coutain show pages — promoter link + ticket sells the lanes

A promoter (or Taylor) shares a link. The link is the promoter's door into
selling Coutain's show. The link is a Ticket Office event page:
`show.html?show=<slug>`. The buyer picks a lane (ticket type), gives name +
WhatsApp + home address, places the order, and on the same page is offered
both rides — there and home after — as part of the ticket. The ticket and
the ride are one purchase flow, not two things the buyer has to figure out.

## How the show gets in — the upload, not Taylor

The show is uploaded in the app, self-service: "Add a show" in Coutain's
seat/app. What goes in is a picture (the poster or flyer) and a few details
from the promoter: date, venue, start time, and the ticket/lane prices.
Coutain gets them from the promoter and puts them in, or the promoter puts
them in directly through the promoter link. Either way, Taylor does not
have to enter the show. He is not the bottleneck.

The upload and the show record are being built in parallel in the G-Taxi
repo. This page only READS the record and renders it. No show is invented
by this build: the page hard-codes no date, venue, lane or price, and the
only show file shipped here is a clearly-marked TEST record in the upload's
shape, so the mechanism can be proven before any real show is uploaded.

## What is mechanism, what is waiting on the upload

MECHANISM (built, in this PR):

- `show.html` + `show.js` — the promoter-link event page. It reads the
  uploaded show record through one function, `loadShowRecord()` in
  `show.js`, and renders the show's picture, date, venue, start time and
  lanes, plus its checkout. It wears the Ticket Office look (existing
  `styles.css` classes).
- The checkout — lane steppers, buyer details, pickup (home) address,
  order summary. When the record carries a real Ticket Office event id and
  tenant slug, checkout calls the existing `place_order` RPC exactly as the
  shop does. Until then it runs the TEST checkout (below).
- The ride offer — after the order, both legs on the same page with deep
  links into the G-Taxi rider app and the exact handoff payload, copyable.
- `shows/coutain-test.json` — a TEST show record in the upload's shape
  only, so the mechanism can be proven before a real show is uploaded.

WAITING ON THE UPLOAD / THE PROMOTER (nothing here invents a show):

- The real show, through the upload: the poster picture, date, venue,
  start time, and the lane prices. The promoter supplies them; Coutain or
  the promoter puts them in.
- The real venue's pinned position (latitude/longitude) in the record.
  Dispatch cannot plan without it — `plan_event_ride` refuses an event
  with no venue position. If the upload captures only a venue name, the
  position must be pinned before the ride planning switches on; the page
  says so on the ride offer until it is there.
- A row in G-Taxi `public.events` for the show (name, `event_date` = show
  start, `lat`, `lng`). Its uuid goes in the record as `g_event_id`.
  Until it exists, the ride links carry the show fields and book a plain
  ride to the venue; the arrive-by planning switches on the moment the id
  is set.
- The real Ticket Office event (created by the owner in the app) and its
  tenant slug, as `ticket_office_event_id` / `ticket_office_slug`. Until
  they are set, checkout is the TEST checkout.
- Phone proof: a real purchase on a real phone, both ride links opening the
  rider app with the trip filled in.

## The show record — exact fields this page needs

The record is what the upload writes. The page reads it through
`loadShowRecord()` in `show.js`. Today that function fetches
`shows/<slug>.json` — the record in exactly this shape, written into this
repo. Where the upload writes the real record is the parallel worker's
call; when that lands, only that function's fetch target changes. The
shape it must return is fixed here:

| Field | Type | Who fills it | What it is |
| --- | --- | --- | --- |
| `show_slug` | string | upload | The slug in the link: `show.html?show=<slug>`. |
| `artist` | string | upload | Who, e.g. `Coutain`. |
| `name` | string | upload | The show name as the buyer sees it. |
| `poster_url` | string or `null` | upload | The picture — poster or flyer URL. `null` = no picture; the page renders without one and never invents art. |
| `event_date` | `YYYY-MM-DD` | upload | The date. The page works out the weekday itself. |
| `start_time`, `end_time` | string | upload | Free text as the buyer sees it, e.g. `7:00 PM`. |
| `show_start_iso`, `show_end_iso` | ISO 8601 with offset, e.g. `2026-12-19T19:00:00-04:00` | upload (or derived at upload) | These are what the ride handoff carries — the start is the arrive-by time, the end is when the ride home is set for. |
| `timezone` | string | upload | e.g. `America/Port_of_Spain`. |
| `venue.name`, `venue.address` | string | upload | As the buyer sees them. |
| `venue.lat`, `venue.lng` | number | upload (pinned position) | REQUIRED for dispatch. See above. |
| `lanes[]` | array | upload | The ticket types: `id`, `name`, `price` (TT$), `description`. |
| `promoter.name` | string | upload | Who is sharing the link. |
| `test_show` | boolean | upload | `true` = TEST record. The page shows the TEST banner and runs the TEST checkout. `false` (or absent) = real show. |
| `ticket_office_event_id` | string or `null` | filled when linked | The Ticket Office event id. `null` = TEST checkout. |
| `ticket_office_slug` | string | filled when linked | The tenant slug for `place_order`. `""` = TEST checkout. |
| `g_event_id` | string (uuid) or `null` | filled when the G-Taxi events row exists | The uuid of the row in G-Taxi `public.events`. `null` = plain ride to the venue, no arrive-by planning. |

If the record is missing, incomplete, or has no lanes or no venue, the
page says so plainly: either no show has been added on this link yet (the
promoter adds it through the upload) or the record is incomplete (the
promoter finishes it in the upload). The page never fills a gap with a
guess.

## The handoff contract — what a ticket hands dispatch

Anchored on the G-Taxi side built in parallel: PR #475
(`gtaxi868-kingtay/G-Taxi-868-R1-`, branch `event-dispatch-arrive-by-07dec`,
tip `c6a5f4f5`), "Event dispatch: arrive-by scheduling, closest-driver zone
match, traffic-aware travel, five-minute notification". Do not rebuild
dispatch — this page hands it exactly what it already reads.

### What dispatch reads

- `create_ride` (edge function) takes a JSON body. For an event ride it
  takes `event_id` — the uuid of a row in `public.events` — plus the normal
  ride fields (`pickup_lat`, `pickup_lng`, `pickup_address`, `dropoff_lat`,
  `dropoff_lng`, `dropoff_address`, `payment_method`, `source`,
  `source_metadata`). It stores `event_id` in `rides.metadata`, sets the
  ride `scheduled`, does NOT dispatch at booking time, and calls
  `plan_event_ride(p_event_id, p_ride_id)`.
- `plan_event_ride` reads the event row: `name`, `event_date` (show start,
  timestamptz) and `lat`/`lng` (venue position). It refuses the ride with
  `Event not found`, `Event has no start time` or `Event has no venue
  position` if any is missing. Pickup = show start − travel − 300s buffer,
  stamped onto `rides.scheduled_for`; the plan records `show_start`,
  `pickup_zone`, `venue_lat`, `venue_lng` and the ride metadata gains
  `event_show_start`, `event_pickup_zone`, `event_id`.
- The rider app scheme is `gtaxi` (verified in
  `apps/rider/app.config.js` at the PR #475 tip: `scheme: "gtaxi"`). Its
  linking config (`apps/rider/App.tsx`) already has a `request` route —
  `gtaxi://request?lat=<n>&lng=<n>` opens the map booking — but no event
  route. The route below is new and is the parallel G-Taxi side's work.

### Leg 1 — ride there (event ride, arrive-by)

Deep link (to be added on the rider app as the `event-ride` route):

```
gtaxi://event-ride?leg=there
  &event_id=<uuid of public.events row>
  &event_name=<show name>
  &arrive_by=<ISO 8601 show start, e.g. 2026-12-19T19:00:00-04:00>
  &lat=<venue latitude>&lng=<venue longitude>
  &dropoff=<venue name, address>
  &pickup=<buyer home address, text>
  &ticket_ref=<Ticket Office order reference>
  &source=ticket-office
```

`create_ride` body the rider app sends from it:

```json
{
  "event_id": "<uuid>",
  "pickup_address": "<buyer home address, text>",
  "dropoff_lat": 10.6677,
  "dropoff_lng": -61.5155,
  "dropoff_address": "<venue name, address>",
  "payment_method": "<chosen in the rider app: cash | wallet | card | wipay>",
  "source": "ticket-office",
  "source_metadata": {
    "ticket_order_ref": "<ref>",
    "show_name": "<show name>",
    "show_start": "<ISO show start>",
    "lanes": "<e.g. 2 × General>"
  }
}
```

Notes:

- `pickup_lat` / `pickup_lng` are deliberately NOT in the payload. The
  ticket never invents coordinates for the buyer's home. The rider app
  geocodes `pickup_address`, or uses the buyer's saved home / live
  location. Dispatch plans from the pickup the rider app sends.
- `arrive_by` in the link is the show start for display and cross-check
  against the event row's `event_date`. The plan itself is computed from
  the row, not from the link.
- While `g_event_id` is null (TEST record, or a real show whose events row
  does not exist yet), the link omits `event_id`. The rider app then books
  a plain ride to the venue from the `lat`/`lng`/`dropoff` fields. The
  arrive-by planning cannot switch on without the row.

### Leg 2 — ride home (scheduled ride, not an event ride)

Deep link:

```
gtaxi://event-ride?leg=home
  &scheduled_for=<ISO 8601 show end, e.g. 2026-12-19T23:00:00-04:00>
  &pickup_lat=<venue latitude>&pickup_lng=<venue longitude>
  &pickup=<venue name, address>
  &dropoff=<buyer home address, text>
  &ticket_ref=<Ticket Office order reference>
  &source=ticket-office
  &return_for=<event uuid, or show slug while the row does not exist>
```

`create_ride` body:

```json
{
  "scheduled_for": "<ISO show end>",
  "pickup_lat": 10.6677,
  "pickup_lng": -61.5155,
  "pickup_address": "<venue name, address>",
  "dropoff_address": "<buyer home address, text>",
  "payment_method": "<chosen in the rider app>",
  "source": "ticket-office",
  "source_metadata": {
    "ticket_order_ref": "<ref>",
    "show_name": "<show name>",
    "show_start": "<ISO show start>",
    "lanes": "<e.g. 2 × General>",
    "return_for_event_id": "<uuid or null>",
    "leg": "home"
  }
}
```

No `event_id`: the return is a plain scheduled ride (`create_ride` sets
status `scheduled` when `scheduled_for` is present), released for the end
of the show. The pickup is the venue, whose coordinates are known; the
dropoff is the home address text, geocoded by the rider app.

### Fallback that works today

```
gtaxi://request?lat=<venue latitude>&lng=<venue longitude>
```

The rider app's existing `request` route. A plain ride to the venue, no
event planning. The page offers it alongside the event links so a buyer is
never stranded by the new route not existing yet.

### Money, stated plainly

The ticket money and the ride money are not one charge. They are one
purchase flow: one page, one set of details, ticket plus both rides
together. The ticket is paid the way Ticket Office already takes it (bank
transfer, or card link where the organiser has one); the ride fare is
settled in the rider app by the payment method the buyer chooses there
(cash / wallet / card / wipay, the `create_ride` allowlist). A combined
single charge does not exist and is not claimed.

## Verification done for this PR

- The TEST record renders at phone size (390×844) — screenshot in the PR
  checks. The record has no poster, and the page renders without one.
- A TEST ticket purchase was walked through in a headless browser: lane
  chosen, buyer details + pickup address entered, TEST order placed, the
  ride offer appears with both legs, and the payload carries show, date,
  venue, start time and both deep links.
- The real `place_order` path and the live Ticket Office back end are NOT
  verified here — no real show has been uploaded to order against, and the
  live DB state is unverified from this side. That is phone + real-show
  work.
- The `gtaxi://event-ride` route does not exist in the rider app yet. The
  receiving side (parallel G-Taxi work) adds it to match this contract.
  Until then the fallback `gtaxi://request` link is the working ride.
- The upload itself is the parallel worker's piece, not this PR's. What
  this PR fixes is the shape the upload must write (the table above) and
  the single read point (`loadShowRecord()`); where the upload writes the
  real record is still that worker's call.

## The trigger — the purchase fills the G868 flow (8 Dec 2026)

Until this trigger, the page only deep-linked the rider app: nothing on
the G868 side ever heard about the purchase. Now the purchase is the
trigger. One contract, both surfaces.

### What the buyer sees

A bar at the top of this page, before any ticket is bought: "This ticket
is part of G868 — your ride there and back is included. Your ticket
carries a G868 code." It links to G868 — before the order, to G868
itself (`https://g868.vercel.app`); after the order, to the show's ride
page inside G868 with this ticket already on it
(`https://g868.vercel.app/ride-to-event?ticket_ref=…&show_id=…`). There
is no separate G868 events web page: the events page inside G868 is the
rider app, reached through that address.

After a real order, a "Your G868 ticket" panel shows the G868 code
(`G868-` + the Ticket Office order reference), the ride request opened
with the pickup address, and the sale recorded for the split (driver,
artist, platform, promoter). A TEST order never calls G868 and says so.

### What the purchase does (show.js: sendPurchaseToG868)

One call to G868's `record_ticket_purchase` (G-Taxi repo, migration
`20261208160000_ticket_purchase_trigger.sql`), over the same public
REST/RPC path this page already uses, against the G868 project
(`TO_CONFIG.G868_*` in config.js — the public anon key, same as the
seat page's). One G868 transaction, idempotent on the order reference:

- the ticket is linked to its show (`resolve_ticket_event`, PR #476);
- one sale row is recorded per lane line, for the split
  (`record_show_ticket_sale`, PR #479);
- the flow row is written: the G868 code, and the ride request, open,
  carrying the pickup address.

The ride itself is NOT booked by this call: a ride needs a rider
account, and the buyer is anonymous until they open the rider app. The
rider app books the scheduled ride from the deep link (PR #480), without
the buyer re-typing the address. The open request is the pre-booking;
the ride row is born when the buyer taps the ride button.

If the call fails, the ticket still stands in Ticket Office and the
ride buttons still work; the panel says so plainly and offers a retry.
If the venue is not pinned yet there is no G868 show id (seam S3), and
the panel says that plainly too — the flow fills once the venue is
pinned and the show is linked.

### What the organiser sees (app.js: renderG868Link)

The dashboard, under the analytics for the active event, shows a
"Linked to G868" box: which G868 show the event is linked to, how many
purchases filled the flow and for how much, and how many rides there
and home are booked — with one line per purchase (ticket reference,
G868 code, tickets, total, ride there/home booked or open). It reads
G868's `get_g868_link_for_ticket_office_event`, which returns counts
and references only, never buyer names, addresses or phones. An
unlinked event says so. If G868 cannot be reached, the box says so and
the rest of the dashboard stands.

### The linking step

The upload (PR #478) takes no Ticket Office event id, so nothing could
say "this G868 show is that Ticket Office event". An admin links them
once per show with G868's `admin_link_show_to_ticket_office` (show slug
+ Ticket Office event id + slug). The dashboard read above, and the
show record's `ticket_office_event_id`, both hang off that link.

### Merge order

G-Taxi: #478 (Add a show), #476 (ticket to ride), #479 (concert
money), then the trigger migration. Ticket Office: PR #1 (this page),
then this trigger. Neither side invents a rate: the three ticket rates
stay Taylor's to set, and the release stays the admin screen in #479.
