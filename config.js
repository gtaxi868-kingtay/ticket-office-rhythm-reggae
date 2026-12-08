window.TO_CONFIG = {
  SUPABASE_URL: "https://sjrubwotogjaxzeapndh.supabase.co",
  ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNqcnVid290b2dqYXh6ZWFwbmRoIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUxNTE2MjEsImV4cCI6MjExMDcyNzYyMX0.nOlBc9vOEz_aSoGjybqTdo5cRk8s4wcWjmzCn66uEc4",
  TENANT_SLUG: "",
  /* G868 — the other side of the trigger (8 Dec 2026). Ticket Office is
     a static page, so it reaches G868 the same way it reaches its own
     project: the public anon key over the REST/RPC path. This key is
     public by design (it is already published in the G-Taxi repo, e.g.
     the seat page that calls create_show); the G868 intake RPCs are
     the only writers, and the public reads return no buyer details. */
  G868_SUPABASE_URL: "https://pvbjpqudsrmpfdsnirfz.supabase.co",
  G868_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB2YmpwcXVkc3JtcGZkc25pcmZ6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTUxMjk1NzMsImV4cCI6MjExMDcwNTU3M30.Ap_d5QyH8VVVsAJRVLCqwOc_m65-2asJw1nv0qovWy8"
};
