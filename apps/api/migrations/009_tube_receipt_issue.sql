ALTER TABLE tube_issues ADD UNIQUE (document_id, id);
ALTER TABLE tube_deposit_receipts
  ADD COLUMN issue_id uuid,
  ADD FOREIGN KEY (document_id, issue_id) REFERENCES tube_issues(document_id, id);

-- Only an unambiguous historical receipt can be linked without an operator.
UPDATE tube_deposit_receipts r SET issue_id = t.id
FROM tube_issues t
WHERE r.document_id = t.document_id
  AND NOT EXISTS (
    SELECT 1 FROM tube_issues other
    WHERE other.document_id = t.document_id AND other.id <> t.id
  );

CREATE OR REPLACE VIEW annual.tube_deposit_receipts AS
  SELECT * FROM public.tube_deposit_receipts WHERE annual.in_year(business_date);
