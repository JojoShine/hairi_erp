-- Separate arrivals may share a raw-material batch label; lot IDs retain their identity.
ALTER TABLE lots DROP CONSTRAINT lots_category_item_id_warehouse_id_batch_key;
CREATE UNIQUE INDEX lots_non_raw_batch_unique
  ON lots(category,item_id,warehouse_id,batch) WHERE category <> 'raw';
CREATE INDEX lots_raw_batch_lookup
  ON lots(item_id,warehouse_id,batch) WHERE category = 'raw';
