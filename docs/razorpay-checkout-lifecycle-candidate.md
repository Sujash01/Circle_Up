# Razorpay checkout lifecycle candidate

This development candidate passed the Batch 2.2Q disposable SQL checks on PostgreSQL 18.4. Production deployment remains unapproved.

## Migration history and compatibility

Local history identifies 20261222 as a targeted cleanup of seven QA catalog entries. Those serials are a prerequisite of that one archival operation. They are not required by the payment journal. Preserve the archival guard. Never add synthetic products to an existing catalog to satisfy it.

The checkout contract and journal were introduced as development candidates in f3c3bd6 and 25e31c0. Local history does not establish where either version has been applied. The edited definitions are for a new replay only. Compare actual migration history and installed function and constraint definitions with an authorized database operator before any rollout. Historical duplicate migration prefixes still require separate review.

If either version is already installed, do not replay it or change migration history. Prepare a reviewed forward migration. Account for existing association or transition rows containing `REJECTED`, mismatched summaries and potentially missing observations from failed transactions. Review the original evidence before reconciling such rows. Never infer acceptance from a journal claim.

## Local SQL prerequisites

1. Use a fresh disposable PostgreSQL instance on IPv4 loopback with Supabase roles (`anon`, `authenticated`, `service_role`), Auth users and JWT helpers, Storage buckets and objects, and the extensions used by the migration sequence. The local checks used pgcrypto and pg_trgm.
2. Apply the SQL files in `supabase/migrations` in filename order through 20261221. The webhook schema reconciliation at 20261209010000 must be included.
3. On this empty disposable instance only, set `circleup.disposable_journal_test` to `on` for the fixture session and run `supabase/tests/fixtures/razorpay_journal_prerequisites.sql`. This supplies seven disposable serials and an active synthetic owner. The fixture refuses populated order, product and admin tables.
4. Continue with the original archival migration, 20261223 inventory lock ordering, 20261224 checkout contract and 20261225 journal. Stop on the first SQL error.
5. Run `supabase/tests/razorpay_durable_evidence_journal.sql` with error-stop enabled. Compare public table counts and row hashes before and after its rollback. The final fulfillment fixture exercises the local payment ledger separately from the evidence-only calls.

## Evidence state and concurrency

An observation is immutable. Its classification records what was known at insertion. A current association summarizes an order and provider-order pair in one mode. The two evidence RPCs use the same precedence, from lowest to highest.

- `CLAIMED` records a reported link.
- `CONSISTENT_CLAIM` means the evidence was consistent with local data. It does not authenticate or accept a payment.
- `UNRESOLVED` keeps mismatched evidence visible for review.
- `CONFLICT` records incompatible identity claims. Further evidence cannot silently clear a conflict.

An exact retry returns the historical observation and the current association and review state. Missing summaries are reported separately. Owner resolution changes the review case and audit trail. `REJECTED` is a case outcome, not an association transition.

When one payment ID appears under different provider orders in the same mode, both sets of affected associations must be conflicted. The first observation can legitimately remain historically consistent. Its current association must receive a transition linked to the competing observation. Unrelated providers on the same order are outside that conflict. The RPC locks provider identity, then payment identity, then candidate orders in UUID order. It updates affected summaries and records transitions and review events in the same transaction. A bind rejected before any evidence call cannot itself create an observation.

Verified capture keeps inventory reservations `HELD`. Packing preserves them and shipment consumes them. Pre-shipment cancellation and returns use their existing separate workflows.

## Batch 2.2S caller contract

The order and payment observation signatures are unchanged. Use the backend service role. An observation is identified by mode, original key and 32-byte fingerprint. The key is shared across observation kinds within a mode. A changed fingerprint takes the conflict path. An existing tuple must match the original request independently, including kind, order, provider and payment identities, source, amount, currency, status, receipt, order binding outcome and applicable capture fields. Contradictory reuse fails with SQLSTATE `22023`. A missing receipt is admissible mismatch evidence. A missing payment-order identity is invalid. Currency must have three uppercase letters. A well-formed non-INR observation or a failed payment is evidence to classify, never authorization to accept money.

Both primary and conflict retries return `duplicate=true`, `recorded=false`, the original `evidenceId` (order) or `observationId` (payment), `observationState`, current `associationState`, `currentAssociationMissing`, `reviewRequired`, `reviewCaseId`, `reviewCaseStatus` and `reviewRevision`. Missing summaries report `UNRESOLVED` and require review even when only closed history remains. A retry never recreates a missing summary or reopens a case. A genuinely new conflict after closure can open a separate case.

An open case advances by one revision for each distinct review event. New corroborating evidence on the reviewed order appends `ADDITIONAL_EVIDENCE` while a case is open. It does not open a case on its own. The revision freezes at closure. Fetch the case, linked evidence and revision from the same consistent snapshot when presenting the owner review. Do not substitute a later revision at submission time.

The required resolver signature is now
`public.razorpay_resolve_review_case(uuid,uuid,text,text,text,jsonb,bytea,bigint)`.
Pass the displayed case revision as the final argument `p_reviewed_revision`. Validate the authenticated active owner server-side and derive the actor ID from that session. The privileged resolver checks active owner membership, not human session identity. Keep the service credential private. A stale decision fails with SQLSTATE `P0001` and message `REVIEW_REFRESH_REQUIRED`. Reload the evidence and request a fresh decision. Never automatically resubmit it. A terminal retry must match the original case, actor, decision, key, exact justification, JSONB evidence, fingerprint and reviewed revision. The RPC returns `resolved`, `duplicate`, `status`, `caseId` and `reviewRevision`. A different terminal decision fails with `P0001`. Invalid inputs fail with `22023` and inactive or non-owner actors fail with `42501`.

No application resolver caller was found in the repository. Future CRM readers need an authorized way to retrieve a complete review snapshot. Direct journal grants remain revoked. This candidate refuses to install alongside a previous resolver. Existing deployments need a separate reviewed forward migration to retire the old signature, reconcile historical binding outcomes, case metadata and revisions, and migrate callers together. Never fabricate unknown historical values.

These changes do not settle the separate policies for conflict propagation or owner hold-clearance provenance.

## Batch 2.2T reconciliation and reservation protection (R-04 and R-14)

### State distinctions

- **Historical evidence** (`razorpay_evidence_observations`): immutable record of what was reported and how it classified at insertion. Never rewritten by later observations, captures, or owner resolutions.
- **Current review status** (`razorpay_review_cases` and `razorpay_claimed_associations`): active open/closed case lifecycle with monotonic association states (`CLAIMED < CONSISTENT_CLAIM < UNRESOLVED < CONFLICT`). `ACKNOWLEDGE` sets a case to `RESOLVED` and `REJECT` sets it to `REJECTED`; neither mutates association state, payment state, inventory state, or provider bindings.
- **Financial reconciliation status** (`admin_get_order_financial_summary`): single CRM read surface combining `is_payment_unresolved`, unresolved `payment_records`, paid-without-capture mismatch, `orders.razorpay_review_reason`, open journal review cases (`hasOpenJournalReview` / `openReviewCaseCount`), and blocking `CONFLICT`/`UNRESOLVED` associations (`hasBlockingAssociation`). It also reports `fulfillmentBlocked`, `isReservationHeld`, and `reservationHeldReason`.
- **Operational clearance** (`inventory_fulfillment_payment_verified` and `checkout_release_denied_creation`): requires all existing payment/reservation/token prerequisites **plus** absence of applicable blocking journal reviews, gateway review markers, inventory holds, and conflicting/unresolved associations.

### Provenance schema dependency

`orders.razorpay_review_reason` is a single scalar column shared by `checkout_flag_razorpay_review` and `razorpay_open_review` with no source/provenance tracking. Therefore, resolving the final open journal review case **cannot** safely clear `orders.razorpay_review_reason`, `orders.is_payment_unresolved`, `orders.is_reservation_held`, or `orders.reservation_held_reason`. A separate reviewed schema migration adding explicit hold/review provenance and an owner-clearance workflow is required before automated clearing of journal-only markers can be safe.

### Verified capture and review visibility

`checkout_record_razorpay` continues to record legitimate `GATEWAY_VERIFIED` captures even when an open journal review exists on the order. Under the `orders` row lock, it **never** clears `razorpay_review_reason` while an open journal review exists (setting `coalesce(razorpay_review_reason, 'UNCERTAIN')`) and returns `requiresReview: true` on both fresh captures and duplicate replays when either an open journal review or `razorpay_review_reason` is present.

### Automatic reservation release protection (R-14)

`checkout_release_denied_creation` acquires `orders FOR UPDATE` and then re-evaluates durable journal evidence via `razorpay_order_has_blocking_release_evidence(order_id, mode)` against the latest committed state. Release is rejected (preserving stock, reserved quantities, reservations, movement ledger, coupon redemptions, financial state, and journal history) if any of the following exist:

- Any `OPEN` journal review case for the order.
- Any `razorpay_claimed_associations` row for the order/mode (`CLAIMED`, `CONSISTENT_CLAIM`, `UNRESOLVED`, `CONFLICT`).
- Any `PAYMENT` or `ASSOCIATION_CONFLICT` observation for the order/mode, any `ORDER` observation with a binding outcome (`CREATED_UNBOUND`, `BIND_FAILED`, `BIND_AMBIGUOUS`, `RECONCILED`), any association state (`CLAIMED`, `CONSISTENT_CLAIM`, `UNRESOLVED`, `CONFLICT`), any provider status (`created`, `attempted`, `paid`), or `observed_captured = true`.

Malformed inputs are rejected with `22023` before inserting journal rows, and unrelated orders/modes do not match, so they cannot immobilize inventory. Legitimate release remains possible only when authentication failure is confirmed, the creation token matches, no authoritative binding/payment/hold exists, and no blocking journal evidence exists for the order/mode.

### Lock ordering and race guarantees

- Denied creation locks the order directly. Captures serialize event IDs, provider orders and payment IDs before locking the relevant order rows in UUID order.
- `checkout_bind_razorpay`, `razorpay_record_order_observation`, and `razorpay_record_payment_observation` acquire transaction advisory locks (provider, then payment if applicable) before locking candidate `orders` rows in UUID order.
- `razorpay_resolve_review_case` locks `admin_users FOR SHARE`, then `orders FOR UPDATE`, then `razorpay_review_cases FOR UPDATE`.
- **Ordering A (evidence commits before release/capture checks)**: after acquiring `orders FOR UPDATE`, both release and capture re-read committed journal state. Release rejects; capture records the verified payment while keeping `razorpay_review_reason` and `requiresReview: true`.
- **Ordering B (release commits before late evidence arrives)**: database locks cannot prevent unknown future external provider/payment activity. When late evidence subsequently arrives on a `CANCELLED` order, the evidence RPC still durably records the immutable observation and opens a review case; a late verified capture is recorded by `checkout_record_razorpay` as `is_unresolved = true` with `LATE_CAPTURE_ON_TERMINAL_ORDER`, setting `is_payment_unresolved = true` and `is_reservation_held = true` without silently restoring consumed inventory or creating negative stock.

## Batch 2.2T.2 review-marker preservation (F-01) and hold provenance

### F-01 fix: never auto-clear `orders.razorpay_review_reason`

In Batch 2.2T.1, `REPRO_1A` and `REPRO_1B` demonstrated that `checkout_record_razorpay` cleared `orders.razorpay_review_reason` to `NULL` whenever no open journal review case existed—clearing both independent `checkout_flag_razorpay_review` markers (`UNCERTAIN`/`ABANDONED`) and markers left behind after an owner `REJECT`ed a `BIND_FAILED`/`BIND_AMBIGUOUS` case.

`checkout_record_razorpay` now uses:
```sql
razorpay_review_reason = coalesce(
  razorpay_review_reason,
  case when public.razorpay_has_open_review(o.id) or public.razorpay_has_active_hold(o.id)
       then 'UNCERTAIN' else null end
)
```
and returns `requiresReview = (public.razorpay_has_open_review(o.id) or public.razorpay_has_active_hold(o.id) or o.razorpay_review_reason is not null)` on both fresh captures and duplicate replays. Legitimate verified payments remain recordable while operational restrictions stay intact.

### Hold provenance architecture (`razorpay_order_holds` & `razorpay_order_hold_events`)

- `public.razorpay_order_holds`: immutable hold identity recording `order_id`, `mode`, `hold_category` (`GATEWAY_REVIEW`, `JOURNAL_REVIEW`, `ASSOCIATION_CONFLICT`, `BINDING_REVIEW`, `UNKNOWN_LEGACY`), `source_operation`, deterministic `source_key` (`unique (order_id, source_key)`), optional `source_case_id`/`source_observation_id`, `original_reason`, `opened_at`, and `initial_evidence_revision`.
- `public.razorpay_order_hold_events`: append-only lifecycle table recording `OPENED`/`REFRESHED` events keyed uniquely by `(hold_id, event_type, evidence_revision)`.
- Both tables enforce RLS and revoke all direct privileges from `public`, `anon`, `authenticated`, and `service_role`.
- Pre-existing orders with `orders.razorpay_review_reason IS NOT NULL` at migration time are backfilled as `UNKNOWN_LEGACY` holds so ambiguous markers are never treated as safe automatically.
- `razorpay_open_review` and `checkout_flag_razorpay_review` create/refresh holds atomically under the `orders FOR UPDATE` lock.
- `ACKNOWLEDGE` and `REJECT` close review cases only and never clear operational holds.
- `public.razorpay_has_active_hold(order_id, mode)` is integrated into `checkout_record_razorpay`, `admin_get_order_financial_summary` (`activeHoldCount`, `hasActiveHold`, `manualReconciliationRequired`, `fulfillmentBlocked`), `inventory_fulfillment_payment_verified`, and `razorpay_order_has_blocking_release_evidence`.

### Mode isolation rationale (F-04)

`razorpay_record_order_observation` and `razorpay_record_payment_observation` reject mismatched `o.razorpay_mode` requests (`Order mode mismatch`). Order-wide checks for `razorpay_has_open_review(order_id, null)` and `razorpay_has_active_hold(order_id, null)` inside `razorpay_order_has_blocking_release_evidence`, `admin_get_order_financial_summary`, `checkout_record_razorpay`, and `inventory_fulfillment_payment_verified` are intentional fail-closed safeguards against anomalously seeded or migrated cross-mode review/hold rows. Association and observation scans inside release eligibility remain scoped to `mode = p_mode`.

### Remaining Batch 2.2T.3 recovery dependencies (F-02 / F-03)

No owner-clearance or manual reservation-release RPC is introduced in Batch 2.2T.2. Historical `CONFLICT`/`UNRESOLVED` associations and observation rows remain immutable, so affected orders require the planned Batch 2.2T.3 explicit clearance workflow:
- Extend `razorpay_order_hold_events.event_type` with explicit audited clearance events (`CLEARED_FOR_FULFILLMENT`, `CLEARED_FOR_RELEASE`).
- Require active `owner` membership, matching `reviewed_revision`, idempotent `(clearance_key, clearance_fingerprint)`, and synchronous `activity_audit_logs` entry.
- Automatically invalidate operational clearance if any new conflicting/unresolved evidence arrives (opening a new hold or incrementing revision).
- Keep fulfillment clearance (requires verified capture) strictly separate from reservation-release authorization (requires zero captured payments).

## Batch 2.2U conflict propagation and mode isolation (R-06, R-15, R-16, R-17)

### R-06: Deterministic discovery and post-lock revalidation

- Both `razorpay_record_order_observation` and `razorpay_record_payment_observation` acquire transaction advisory locks in canonical order (lexicographically sorted provider-order keys, then payment key when applicable) before locking candidate `public.orders` rows in ascending UUID order.
- After acquiring order row locks, candidate discovery is recomputed inside the same mode. If a concurrent transaction expanded the connected set during the lock wait, the RPC aborts explicitly with SQLSTATE `40001` (`CANDIDATE_SET_CHANGED_RETRY_REQUIRED`) rather than silently acquiring lower-ordered locks or succeeding on a stale candidate set. Callers may retry the transaction with the same observation key and fingerprint.
- Disconnected orders are never pulled into conflict discovery.

### R-15: Bidirectional provider conflicts

- `razorpay_record_order_observation` now detects both directions:
  1. One provider order claimed by multiple internal orders.
  2. One internal order claiming multiple provider orders (including when both claims are unbound).
- All affected summaries transition monotonically to `CONFLICT` with append-only `razorpay_association_state_events`, review cases, and hold provenance.
- `checkout_bind_razorpay` rejects binding an order to a new provider ID when the order already has a durable journal claim for a different provider ID in the same mode (same-order, same-ID retries remain idempotent).

### R-16: Test and Live Mode isolation

- All `public.orders.razorpay_order_id` candidate-discovery and conflict checks inside `razorpay_record_order_observation` and `razorpay_record_payment_observation` now filter by `razorpay_mode = p_mode and payment_method = 'RAZORPAY'`.
- Advisory locks and identity tables remain mode-scoped (`(mode, provider_order_id)`, `(mode, payment_id)`).
- Existing global unique indexes (`uq_orders_razorpay_order_id`, `uq_orders_razorpay_payment_id`, `uq_payment_records_payment_id`) are intentionally retained; an attempted cross-mode duplicate authoritative binding fails deterministically with `unique_violation` (`23505`).
- Order-wide fail-closed checks for open reviews and active holds documented in Batch 2.2T.2 remain preserved.

### R-17: Payment-order mismatch (`p_provider_order_id <> p_payment_order_id`)

- Both identifiers are preserved immutably on `razorpay_evidence_observations`.
- When they differ, both provider-order advisory locks are acquired in sorted lexicographical order before the payment advisory lock.
- The mismatch is classified `UNRESOLVED` / `PAYMENT_EVIDENCE_MISMATCH` on the caller order.
- An unrelated internal order authoritatively bound to `p_payment_order_id` is pulled into review **only** when the observation carries credible trust (`p_captured = true` or `p_provider_status in ('authorized','captured','refunded')`). Untrusted/failed mismatches do not contaminate unrelated orders.

## Batch 2.2T.3 audited owner clearance and order recovery (F-02, F-03)

### Clearance lifecycle (`event_seq` monotonic order)

`public.razorpay_order_hold_events` now carries a monotonic `event_seq bigint generated always as identity` and supports explicit clearance events: `CLEARED_FOR_FULFILLMENT` and `CLEARED_FOR_RELEASE` (with `actor_id`, `clearance_key`, `clearance_fingerprint`, and `clearance_evidence`). A hold is active iff its latest event by `event_seq` is not a clearance event.

- Exact retries of `razorpay_record_*_observation` never append `REFRESHED` events, so they never invalidate an existing clearance.
- New conflicting/unresolved evidence appends `OPENED`/`REFRESHED` with a higher `event_seq`, automatically invalidating prior clearance without mutating historical clearance rows.

### RPC signatures (`service_role`-only, active `owner` required)

- `public.razorpay_owner_clear_fulfillment(p_order_id, p_mode, p_actor_id, p_hold_ids, p_reviewed_revision, p_clearance_key, p_clearance_reason, p_clearance_evidence, p_clearance_fingerprint)`
  - Recovers verified paid orders (**F-02**) whose historical `CONFLICT`/`UNRESOLVED` associations or `razorpay_review_reason` markers stay immutable.
  - Requires exact `p_hold_ids` and `p_reviewed_revision` matching the current `admin_get_order_financial_summary` snapshot (`REVIEW_REFRESH_REQUIRED` if stale), zero open review cases, verified single `GATEWAY_VERIFIED` `CAPTURED` payment, zero competing captured payments, zero refunds, and zero independent holds.
- `public.razorpay_owner_release_unpaid_order(p_order_id, p_mode, p_actor_id, p_hold_ids, p_reviewed_revision, p_clearance_key, p_clearance_reason, p_clearance_evidence, p_clearance_fingerprint)`
  - Validates the owner and evidence but refuses unpaid release. See the Batch 2.2X safety boundary below.

### Backend integration dependencies

- Derive `p_actor_id` strictly from the authenticated active owner session on the trusted server; never accept caller-supplied actor IDs from browsers.
- Treat `PROVIDER_CLOSURE_UNVERIFIED` as a refusal. Keep the reservation held.
- Retry `40001` (`CANDIDATE_SET_CHANGED_RETRY_REQUIRED`) with a bounded whole-transaction retry loop.

## Batch 2.2V operational safeguards and scalability (R-08, R-10, R-11, R-12, R-13, R-18)

### Batch 2.2X unpaid release and late captures

**W-01 through W-06.** No supported evidence proves permanent closure. Even a matching, recent `created` observation and an owner attestation leave inventory and coupons reserved. The separate token-based creation rejection path remains available under its existing checks.

The owner RPC traces mode-scoped provider and payment links across orders, observations, gateway events, unassigned captures and payment records. It locks provider and payment identities followed by sorted orders and checks the component again. A changed component requires a whole-transaction retry. Payment attempts, conflicting bindings, multiple providers, historical receipt, currency or amount mismatches, and future or stale reconciliation data block recovery. The 15-minute ingestion window is a screening check only. A trusted provider verification time and irreversible closure evidence are still unavailable.

**W-07.** The backend uses `checkout_bind_razorpay`. Application roles cannot execute `storefront_attach_razorpay_order_id`.

**W-08.** An unbound or conflicting capture enters `razorpay_capture_exceptions` with its supplied identifiers and amount. An identical retry reuses the evidence. The response includes `fresh=false`, `requiresReview=true` and `reconciliationRequired=true`. Linked financial summaries report `hasCaptureException` and block fulfillment. Unmatched rows remain available for service-role review. Recording evidence never re-reserves stock or credits an unbound order. A bound terminal order retains an unresolved payment record.

**W-09.** Both owner RPCs require a nonempty one-dimensional array of distinct, non-null hold IDs matching the current revision and active set.

### R-08 audit reason accuracy

`razorpay_record_order_observation` now preserves `'OBSERVATION_KEY_CONFLICT'` as its exact review-case event reason instead of collapsing it into `'PAYMENT_ASSOCIATION_CONFLICT'`.

### R-10 mode-scoped indexes

Added partial mode-scoped indexes for bounded candidate discovery at scale:
- `idx_rzp_evidence_mode_payment_id` on `razorpay_evidence_observations(mode, observed_payment_id) where observed_payment_id is not null`
- `idx_rzp_evidence_mode_provider_id` on `razorpay_evidence_observations(mode, observed_provider_order_id) where observed_provider_order_id is not null`

### R-11 authorization and actor attribution

Every privileged RPC (`razorpay_record_order_observation`, `razorpay_record_payment_observation`, `razorpay_resolve_review_case`, `razorpay_owner_clear_fulfillment`, `razorpay_owner_release_unpaid_order`, `checkout_release_denied_creation`, `checkout_flag_razorpay_review`) is `SECURITY DEFINER`, `set search_path = ''`, revoked from `public`/`anon`/`authenticated`, and restricted to `service_role`. Owner RPCs additionally lock and verify an active `owner` row in `public.admin_users`. End-to-end actor attribution requires the backend server to derive `p_actor_id` from the authenticated owner session (not yet wired in backend code).

### R-12 read-only hosted migration compatibility checklist

Before any authorized operator rollout (never replay candidate migrations onto an already-migrated database):
1. Verify installed migration history through `20261223000000`.
2. Inspect whether `razorpay_mode`, `razorpay_creation_hash`, `razorpay_review_reason`, `checkout_gateway_events`, or any `razorpay_*` journal tables/RPCs already exist.
3. Verify existing duplicate identities in `orders(razorpay_order_id)`, `orders(razorpay_payment_id)`, `payment_records(payment_id)`, and `refunds(razorpay_refund_id)`.
4. Verify no legacy `razorpay_resolve_review_case` 7-arg signature exists (must use 8-arg signature with `p_reviewed_revision`).
5. Inspect any pre-existing `orders.razorpay_review_reason IS NOT NULL` rows (backfilled as `UNKNOWN_LEGACY` holds—never auto-cleared).
6. Inspect any legacy `razorpay_claimed_associations` or transition rows containing `REJECTED`.
7. Author and review forward-only migrations if any earlier candidate version is already installed.

### R-13 disposable fixture isolation

**W-10.** Use an isolated, disposable PostgreSQL database on D: with a name matching `test[a-z0-9_]+`. Set `CIRCLEUP_TEST_SYSTEM_ID` and `CIRCLEUP_TEST_DATA` from independently verified cluster metadata. Supply `--port`, matching `--db` and `--expect-db`, and `--disposable` to `supabase/tests/razorpay_concurrency_harness.py`. The harness uses IPv4 loopback, one fixture connection and three independent application sessions running as `service_role`. Keep other writers out of this database during rollback comparisons.

The canonical run covers 38 scenarios with 20 commit and 5 rollback runs each. The mode-isolation scenario must progress independently. All other scenarios require the specific waiting backend to be blocked by the leader. Check the process exit status as well as the final count. Rollback comparisons cover public table rows and exclude sequence counters.
