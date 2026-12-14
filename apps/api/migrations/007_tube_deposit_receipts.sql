CREATE TABLE tube_deposit_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id),
  original_amount numeric(18,2) NOT NULL CHECK(original_amount > 0),
  amount numeric(18,2) NOT NULL CHECK(amount >= 0),
  business_date date NOT NULL,
  method text NOT NULL,
  reference text NOT NULL DEFAULT '',
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(created_by, request_key)
);
CREATE INDEX tube_deposit_receipts_document ON tube_deposit_receipts(document_id);

CREATE TABLE tube_deposit_receipt_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES tube_deposit_receipts(id),
  version uuid NOT NULL,
  before_amount numeric(18,2) NOT NULL CHECK(before_amount >= 0),
  after_amount numeric(18,2) NOT NULL CHECK(after_amount >= 0),
  created_by uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(created_by, request_key)
);
CREATE INDEX tube_deposit_receipt_changes_receipt ON tube_deposit_receipt_changes(receipt_id);
