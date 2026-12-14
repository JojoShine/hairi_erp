ALTER TABLE allocations ADD COLUMN request_key uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE allocations ADD CONSTRAINT allocation_request_unique UNIQUE(created_by,request_key);
