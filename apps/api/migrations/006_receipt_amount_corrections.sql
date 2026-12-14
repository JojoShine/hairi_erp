ALTER TABLE payment_corrections DROP CONSTRAINT payment_corrections_amount_check;
ALTER TABLE payment_corrections ADD CONSTRAINT payment_corrections_amount_check CHECK(amount<>0);
-- A correction of an old receipt takes effect when recorded, rather than rewriting its prior cutoff balance.
ALTER TABLE allocations ADD COLUMN effective_at timestamptz;
