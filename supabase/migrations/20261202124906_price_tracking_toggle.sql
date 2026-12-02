-- Tracking is opt-in for a single US trading date. Existing collector state is preserved.
alter table public.collector_status
  add column if not exists tracking_enabled boolean not null default false,
  add column if not exists tracking_market_date date;
