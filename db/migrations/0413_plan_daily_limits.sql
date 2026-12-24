-- 0413 — how many mailing messages a business on each plan may send in a day.
-- release: compatible
-- Before this every business got the platform default (300), so a plan of 100,000 a month could not be delivered. The rule the
-- numbers follow: a full list (the plan's limit and its 10% overage) goes out in at most two days, and the month's volume fits
-- in the month, both AFTER the part kept for confirmations. Data, not code; PROPOSED, for the founder to confirm.
-- `tenants.daily_send_budget` (operator only) overrides it for one business; the provider's quota bounds everything.
-- The trial's 500 stays where it was (`billing_plans.daily_broadcast_sends`); a row here wins over that column.
CREATE TABLE plan_daily_limits (
  plan_code  text    PRIMARY KEY,
  daily_sends integer NOT NULL CHECK (daily_sends > 0)
);
INSERT INTO plan_daily_limits (plan_code, daily_sends) VALUES ('basic', 600), ('business', 1600), ('pro', 6500);
