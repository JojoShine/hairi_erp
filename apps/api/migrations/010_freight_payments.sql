CREATE TABLE freight_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_id uuid NOT NULL REFERENCES masters(id),
  business_date date NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL,
  reason text NOT NULL,
  shipment_start date NOT NULL,
  shipment_end date NOT NULL CHECK (shipment_end >= shipment_start),
  created_by uuid NOT NULL REFERENCES users(id),
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  UNIQUE(created_by, request_key)
);
CREATE INDEX freight_payments_carrier ON freight_payments(carrier_id,business_date);

CREATE TABLE freight_payment_lines (
  payment_id uuid NOT NULL REFERENCES freight_payments(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY(payment_id, document_id)
);
CREATE INDEX freight_payment_lines_document ON freight_payment_lines(document_id);

CREATE VIEW annual.freight_payments AS
  SELECT * FROM public.freight_payments WHERE annual.in_year(business_date);
CREATE VIEW annual.freight_payment_lines AS
  SELECT l.* FROM public.freight_payment_lines l JOIN annual.freight_payments p ON p.id=l.payment_id
  JOIN annual.documents d ON d.id=l.document_id;
