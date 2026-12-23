# Razorpay Checkout Lifecycle Candidate

This is an **unvalidated development candidate**, not an approved deployment migration. Do not apply it to production.

The prerequisite forward migrations are:

- `20261209010000_reconcile_razorpay_webhook_event_schema.sql`
- `20261223000000_inventory_release_order_lock_order.sql`
- `20261224000000_standard_razorpay_checkout_contract.sql`

The lifecycle keeps inventory reservations `HELD` after verified payment capture; fulfillment consumes them. Pre-shipment cancellation may release eligible `HELD` reservations. Refund processing does not independently restore stock.

SQL execution and isolated integration tests are still pending. Before applying anything, verify production and staging migration history and schema independently with the authorized database operator. Repository migration files or deployment records alone do not prove which migrations were applied. Existing historical migration-version conflicts are not resolved by these candidate files.
