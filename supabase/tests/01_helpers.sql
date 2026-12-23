-- Test helpers. Not part of the product.
create schema t;
grant usage on schema t to public;
create function t.login(uid uuid, aal text default 'aal2') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', uid, 'role', 'authenticated', 'aal', aal)::text, true);
  set local role authenticated;
end $$;
create function t.anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  set local role anon;
end $$;
create function t.logout() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;
create function t.ok(cond boolean, name text) returns void language plpgsql as $$
begin
  if cond is true then raise notice 'ok - %', name; else raise exception 'FAIL - %', name; end if;
end $$;
create function t.eq(a anyelement, b anyelement, name text) returns void language plpgsql as $$
begin
  if a is not distinct from b then raise notice 'ok - %', name; else raise exception 'FAIL - %: expected %, got %', name, b, a; end if;
end $$;
-- Runs q and expects an error whose message contains frag.
create function t.throws(q text, frag text, name text) returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    if sqlerrm like '%' || frag || '%' then raise notice 'ok - %', name; return; end if;
    raise exception 'FAIL - %: expected an error containing "%", got: %', name, frag, sqlerrm;
  end;
  raise exception 'FAIL - %: no error was raised (expected "%")', name, frag;
end $$;
-- A small snapshot with the fields the server checks.
create function t.snap(org uuid, bld text, journals jsonb default '[]', audit jsonb default '[]') returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'orgId', org::text, 'buildingId', bld, 'name', 'Synthetic', 'units', jsonb_build_array(jsonb_build_object('id', 'U1')),
    'journals', journals, 'audit', audit, 'payments', '[]'::jsonb)
$$;
create function t.jr(n int, amount int default 1000) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', 'J-' || n, 'seq', n, 'eventKey', 'e' || n, 'at', '2027-02-10T09:00:00Z', 'memo', 'm', 'source', jsonb_build_object('type', 't', 'id', 'x'),
    'lines', jsonb_build_array(jsonb_build_object('account', 'cash', 'debit', amount, 'credit', 0), jsonb_build_object('account', 'rev', 'debit', 0, 'credit', amount)))
$$;
