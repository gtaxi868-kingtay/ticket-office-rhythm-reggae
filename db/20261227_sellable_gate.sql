-- G Pass step 1 (27 Dec 2026): correct at the source.
-- Applied to the Ticket Office project (sjrubwotogjaxzeapndh) through the
-- Management API after a rolled-back dry run. Kept here so a rebuild has it.
--
-- One rule decides whether an event may sit on a buyer surface or take an
-- order: public.event_sellable_reason(event_id) returns NULL when it may, or
-- the reason it may not. public_events, public_shop and place_order all use it.

create or replace function public.event_sellable_reason(p_event uuid)
returns text
language sql stable security definer
set search_path = public, extensions
as $$
  select case
    when e.id is null                                            then 'not_found'
    when not e.is_active                                         then 'not_on_sale'
    when t.claimed_at is null or t.licence_status = 'suspended'  then 'unavailable'
    when t.slug like 'demo%'                                     then 'demo'
    when e.event_date is null
      or e.event_date < (now() at time zone 'America/Port_of_Spain')::date then 'ended'
    when coalesce(trim(e.venue), '') = '' or coalesce(trim(e.start_time), '') = '' then 'incomplete'
    when not exists (select 1 from public.ticket_types ty
                      where ty.event_id = e.id and ty.is_active and not ty.is_addon)
                                                                 then 'incomplete'
    -- Anything with a price needs a way to be paid: bank details, or a real card link.
    when exists (select 1 from public.ticket_types ty
                  where ty.event_id = e.id and ty.is_active and ty.price > 0)
     and coalesce(trim(t.bank_details), '') = ''
     and not (coalesce(t.card_link, '') ~ '^https://' and coalesce(t.card_link, '') !~* 'example')
                                                                 then 'no_payment_details'
    else null end
  from (select p_event as id) k
  left join public.events e on e.id = k.id
  left join public.tenants t on t.id = e.tenant_id
$$;
revoke all on function public.event_sellable_reason(uuid) from public, anon, authenticated;

-- Data corrections
update public.events set is_active = false
 where is_active and event_date < (now() at time zone 'America/Port_of_Spain')::date;  -- the 27 and 28 Nov events
update public.events set name = 'Access Granted', start_time = '19:00', end_time = '02:00'
 where id = 'db6e347a-08c2-4130-8b73-2d5558668782';                                  -- was 'Accesss Granted', '7', '2'
update public.tenants set card_link = null
 where slug like 'demo%' and card_link ~* 'example';                                 -- placeholder card link

create or replace function public.public_events()
returns jsonb
language sql security definer
set search_path = public, extensions
as $$
  select jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object(
             'slug', t.slug, 'business_name', t.business_name, 'theme', t.theme,
             'id', e.id, 'name', e.name, 'event_date', e.event_date,
             'start_time', e.start_time, 'end_time', e.end_time,
             'venue', e.venue, 'flyer_url', e.flyer_url,
             'from_price', (select coalesce(min(ty.price) filter (where ty.price > 0), min(ty.price)) from public.ticket_types ty where ty.event_id = e.id and ty.is_active and not ty.is_addon),
             'types', coalesce((
               select jsonb_agg(jsonb_build_object('name', ty.name, 'price', ty.price, 'is_addon', ty.is_addon)
                                order by ty.price)
               from public.ticket_types ty
               where ty.event_id = e.id and ty.is_active), '[]'::jsonb))
           order by e.event_date)
    from public.events e
    join public.tenants t on t.id = e.tenant_id
    where public.event_sellable_reason(e.id) is null
  ), '[]'::jsonb))
$$;

create or replace function public.public_shop(p_slug text)
returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $$
declare v_t public.tenants%rowtype;
begin
  select * into v_t from public.tenants where slug = lower(trim(p_slug));
  if not found or v_t.claimed_at is null then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'This ticket shop was not found.');
  end if;
  if v_t.licence_status = 'suspended' then
    return jsonb_build_object('ok', false, 'error', 'unavailable', 'message', 'Ticket sales are paused for this organiser right now.');
  end if;
  return jsonb_build_object(
    'ok', true,
    'business_name', v_t.business_name,
    'owner_whatsapp', v_t.owner_whatsapp,
    'bank_details', v_t.bank_details,
    'card_link', v_t.card_link,
    'theme', v_t.theme,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id, 'name', e.name, 'event_date', e.event_date,
               'start_time', e.start_time, 'end_time', e.end_time,
               'venue', e.venue, 'flyer_url', e.flyer_url,
               'sold', (select count(*) from public.tickets tk where tk.event_id = e.id and not tk.voided),
               'plan_pct', e.payment_plan_pct,
               'questions', e.checkout_questions,
               'types', coalesce((
                 select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'price', t.price, 'is_addon', t.is_addon) order by t.price)
                 from public.ticket_types t
                 where t.event_id = e.id and t.is_active), '[]'::jsonb))
             order by e.event_date)
      from public.events e
      where e.tenant_id = v_t.id and public.event_sellable_reason(e.id) is null), '[]'::jsonb));
end
$$;

create or replace function public.place_order(p_slug text, p_event_id uuid, p_lines jsonb, p_buyer_name text, p_buyer_whatsapp text, p_receipt_url text DEFAULT NULL::text, p_answers jsonb DEFAULT NULL::jsonb)
returns jsonb
language plpgsql security definer
set search_path = public, extensions
as $fn$
declare
  v_t public.tenants%rowtype;
  v_e public.events%rowtype;
  v_group uuid := gen_random_uuid();
  v_total numeric := 0;
  v_line jsonb;
  v_ty public.ticket_types%rowtype;
  v_qty int;
  v_items int := 0;
  v_reason text;
begin
  select * into v_t from public.tenants where slug = lower(trim(p_slug));
  if not found or v_t.claimed_at is null or v_t.licence_status = 'suspended' then
    return jsonb_build_object('ok', false, 'error', 'unavailable', 'message', 'Ticket sales are not open right now.');
  end if;
  if length(trim(coalesce(p_buyer_name,''))) < 2 then
    return jsonb_build_object('ok', false, 'error', 'validation', 'message', 'Please enter your name.');
  end if;
  select * into v_e from public.events where id = p_event_id and tenant_id = v_t.id and is_active;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'That event is not on sale.');
  end if;
  v_reason := public.event_sellable_reason(p_event_id);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'error', v_reason, 'message', case v_reason
      when 'ended' then 'This event has already happened.'
      when 'incomplete' then 'This event is not ready for sale yet.'
      when 'no_payment_details' then 'This organiser has not set up a way to be paid yet, so tickets cannot be ordered here.'
      when 'demo' then 'This is a demo event and does not sell tickets.'
      else 'That event is not on sale.' end);
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    return jsonb_build_object('ok', false, 'error', 'validation', 'message', 'Choose at least one ticket.');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := least(greatest(coalesce((v_line->>'qty')::int, 0), 0), 20);
    if v_qty = 0 then continue; end if;
    select * into v_ty from public.ticket_types
     where id = (v_line->>'type_id')::uuid and event_id = p_event_id and is_active;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'One of those items is not on sale.');
    end if;
    v_total := v_total + v_ty.price * v_qty;
    v_items := v_items + v_qty;
  end loop;
  if v_items = 0 then
    return jsonb_build_object('ok', false, 'error', 'validation', 'message', 'Choose at least one ticket.');
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := least(greatest(coalesce((v_line->>'qty')::int, 0), 0), 20);
    if v_qty = 0 then continue; end if;
    select * into v_ty from public.ticket_types
     where id = (v_line->>'type_id')::uuid and event_id = p_event_id and is_active;
    insert into public.buyer_orders(tenant_id, event_id, type_id, qty, buyer_name,
      buyer_whatsapp, receipt_url, order_group, unit_price, is_addon, answers,
      total_amount, paid_amount)
    values (v_t.id, p_event_id, v_ty.id, v_qty, trim(p_buyer_name),
      trim(coalesce(p_buyer_whatsapp,'')), nullif(trim(coalesce(p_receipt_url,'')), ''),
      v_group, v_ty.price, v_ty.is_addon, p_answers, v_total, 0);
  end loop;

  return jsonb_build_object('ok', true, 'order_id', v_group,
    'ref', upper(substr(v_group::text, 1, 8)),
    'total', v_total,
    'deposit_due', case when v_e.payment_plan_pct is not null
                        then round(v_total * v_e.payment_plan_pct / 100.0, 2) end,
    'event_name', v_e.name,
    'owner_whatsapp', v_t.owner_whatsapp, 'bank_details', v_t.bank_details,
    'card_link', v_t.card_link);
end
$fn$;
