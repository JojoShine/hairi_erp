-- Immutable corrections preserve original bank/cash entries and shared allocations.
CREATE TABLE shipment_receipt_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id),
  before_amount numeric(18,2) NOT NULL,
  after_amount numeric(18,2) NOT NULL CHECK(after_amount>=0),
  business_date date NOT NULL,
  reason text NOT NULL,
  input jsonb NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(created_by,request_key)
);
CREATE TABLE payment_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  change_id uuid NOT NULL REFERENCES shipment_receipt_changes(id),
  amount numeric(18,2) NOT NULL CHECK(amount<0),
  UNIQUE(payment_id,change_id)
);
CREATE INDEX payment_corrections_payment ON payment_corrections(payment_id);
CREATE INDEX shipment_receipt_changes_document ON shipment_receipt_changes(document_id);
