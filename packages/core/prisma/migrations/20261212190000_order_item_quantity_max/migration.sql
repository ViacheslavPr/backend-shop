-- Hand-written: business logic merges lines of one product into one row, so the per-line request
-- bound must also hold for the stored quantity. Equals MAX_ORDER_QUANTITY in @orders/contracts
-- (pinned by src/seams/contracts). order_items_quantity_check (quantity > 0) stays.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_max_check" CHECK ("quantity" <= 10000);
