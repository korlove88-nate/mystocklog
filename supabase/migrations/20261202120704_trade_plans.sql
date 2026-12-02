-- One access-code-protected MyStockLog workspace. The browser never accesses
-- this table with a Supabase key; the authenticated Vercel API uses service_role.
create table if not exists public.trade_plans (
  ticker text primary key check (ticker ~ '^[A-Z][A-Z0-9.-]{0,14}$'),
  buy_target_price numeric check (buy_target_price > 0),
  sell_target_price numeric check (sell_target_price > 0),
  buy_mode text not null default 'ANALYSIS' check (buy_mode in ('ANALYSIS', 'MANUAL')),
  sell_mode text not null default 'ANALYSIS' check (sell_mode in ('ANALYSIS', 'MANUAL')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trade_plans_buy_mode_value check (buy_mode = 'MANUAL' or buy_target_price is null),
  constraint trade_plans_sell_mode_value check (sell_mode = 'MANUAL' or sell_target_price is null)
);

alter table public.trade_plans enable row level security;
revoke all on table public.trade_plans from public, anon, authenticated;
grant select, insert, update, delete on table public.trade_plans to service_role;
