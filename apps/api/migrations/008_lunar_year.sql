ALTER TABLE sessions ADD COLUMN lunar_year integer CHECK (lunar_year BETWEEN 1900 AND 2100);

-- Only authenticated reads use this schema. Year bounds and search_path are local
-- to their read-only transaction. Writes still check global stock and dependencies.
CREATE SCHEMA annual;
CREATE FUNCTION annual.in_year(day date) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT day BETWEEN current_setting('hairi.year_start')::date AND current_setting('hairi.year_end')::date
$$;
CREATE VIEW annual.documents AS
  SELECT * FROM public.documents WHERE annual.in_year(business_date);
CREATE VIEW annual.movements AS
  SELECT * FROM public.movements WHERE annual.in_year(business_date);
CREATE VIEW annual.lots AS
  SELECT l.id,l.category,l.item_id,l.warehouse_id,l.batch,l.snapshot,
    totals.quantity,totals.weight,l.origin_id
  FROM public.lots l JOIN annual.documents origin ON origin.id=l.origin_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(m.quantity),0)::numeric(18,3) quantity,
           COALESCE(sum(m.weight),0)::numeric(18,3) weight
    FROM annual.movements m WHERE m.lot_id=l.id
  ) totals;
CREATE VIEW annual.plans AS
  SELECT * FROM public.plans WHERE annual.in_year(business_date);
CREATE VIEW annual.payments AS
  SELECT * FROM public.payments WHERE annual.in_year(business_date);
CREATE VIEW annual.allocations AS
  SELECT a.* FROM public.allocations a JOIN annual.payments p ON p.id=a.payment_id
  JOIN public.charges c ON c.id=a.charge_id JOIN annual.documents d ON d.id=c.document_id;
CREATE VIEW annual.shipment_receipt_changes AS
  SELECT * FROM public.shipment_receipt_changes WHERE annual.in_year(business_date);
CREATE VIEW annual.tube_returns AS
  SELECT * FROM public.tube_returns WHERE annual.in_year(business_date);
CREATE VIEW annual.tube_deposit_receipts AS
  SELECT * FROM public.tube_deposit_receipts WHERE annual.in_year(business_date);
CREATE VIEW annual.tube_deposit_receipt_changes AS
  SELECT * FROM public.tube_deposit_receipt_changes WHERE annual.in_year((created_at AT TIME ZONE 'Asia/Shanghai')::date);
CREATE VIEW annual.audit AS
  SELECT * FROM public.audit WHERE annual.in_year((created_at AT TIME ZONE 'Asia/Shanghai')::date);
