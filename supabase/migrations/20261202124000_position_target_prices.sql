-- Strategy target prices for legacy D1 transactions. Existing holdings and
-- Fixed snapshots stay in the original store during the compatibility phase.
create table if not exists public.position_target_prices (
  transaction_id text primary key,
  target_price numeric not null check (target_price > 0),
  updated_at timestamptz not null default now()
);

alter table public.position_target_prices enable row level security;
revoke all on table public.position_target_prices from public, anon, authenticated;
grant select, insert, update, delete on table public.position_target_prices to service_role;
