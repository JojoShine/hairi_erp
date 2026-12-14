-- Partial corrections retain the original allocation for historical cutoff reports.
ALTER TABLE allocations ADD COLUMN replaces_id uuid REFERENCES allocations(id);
