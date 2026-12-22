# CircleUp Standard Checkout review

The storefront offers Razorpay Checkout and WhatsApp Enquiry. WhatsApp opens the store contact link. The storefront SQL rejects WhatsApp before the idempotency claim. The old manual order fixtures in historical tests do not represent an enabled payment option.

## Configuration after review

Use an isolated storefront, Express API and Supabase project containing only synthetic customers and reconciled test products. Keep production unchanged. The only new SQL file is [razorpay_standard_checkout.sql](../supabase/patches/razorpay_standard_checkout.sql). It expects the current inventory, payment/refund, cancellation and coupon integrity functions. It replaces the disabled checkout gate inside the existing transaction, preserving product locks, coupon checks, shipping and reservation movements. It also narrows the owner cancellation hold for fully refunded gateway orders. Inspect the deployed function definitions against these prerequisites before applying once. The initial preflight checks 14 function body fingerprints and the required triggers before DDL. The fingerprints come from repository reference SQL. An existing schema-only export is still needed to confirm the actual deployed definitions. Unexpected definitions abort the transaction. Do not replay migrations or grant access to retired payment functions.

Set the following in the **isolated Express environment** or its ignored `backend/.env`. The example file keeps activation disabled. Never put secrets in browser variables.

| Variable | Required value or purpose |
| --- | --- |
| `RAZORPAY_MODE` | `test`. The live path requires a matching live key, NODE_ENV and VERCEL_ENV both set to production, and all three gates. Vercel production rejects Test Mode. The database checks the recorded mode on every binding, capture, review and refund. |
| `RAZORPAY_KEY_ID` | Test Mode key ID beginning with `rzp_test_` |
| `RAZORPAY_KEY_SECRET` | Matching Test Mode secret |
| `RAZORPAY_WEBHOOK_SECRET` | Separate secret shared with this Test Mode webhook |
| `RAZORPAY_ENABLED` | `true` only after review in isolation |
| `STOREFRONT_CHECKOUT_ENABLED` | `true` only after verifying the isolated database contract |
| `MONETARY_RECONCILIATION_VERIFIED` | `true` only after verifying paise amounts in that project |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Isolated project and server-only key |
| `SUPABASE_ANON_KEY`, `SUPABASE_JWT_SECRET` | Existing customer authentication settings for the isolated project. The anon key supports remote validation and the JWT secret supports local HS256 validation. |
| `SESSION_SECRET`, `JWT_ACCESS_SECRET`, `JWT_ADMIN_ACCESS_SECRET`, `GUEST_ORDER_TOKEN_SECRET` | Existing Express startup secrets, each independently generated with at least 32 characters |
| `CORS_ALLOWED_ORIGINS` | Include the isolated storefront origin |
| `CRON_SECRET`, `RESERVATION_EXPIRY_HOURS` | Private scheduled-job bearer secret and reconciliation age in hours, default 24 |

Use the existing frontend `VITE_API_BASE_URL` pointing to the isolated API including `/api/v1` (or the same-origin proxy), `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for that project. No frontend Razorpay environment variable is needed. The order response provides the public key.

## Test Mode webhook

Register **POST https://<isolated-api-host>/api/v1/payments/razorpay/webhook** in the existing merchant account's Test Mode. Use the public HTTPS Express origin. The repository's API hostname would give `https://api.circleuponline.com/api/v1/payments/razorpay/webhook`. Do not direct tests there unless isolation is established.

Subscribe to `payment.authorized`, `payment.failed`, `payment.captured`, `order.paid` and `refund.processed`. Use automatic capture in Test Mode. Preserve the exact JSON body, `X-Razorpay-Signature` and `X-Razorpay-Event-Id`. The handler verifies the raw signature and fetches capture evidence. The journal and ledger commit together. Conflicting identifiers or unmatched refunds require review. A refund webhook can settle only an approved refund already linked to that provider refund and payment. The existing manual settlement and return workflows remain available.

## Holds and retries

- Reopen the same bag in the same tab with unchanged details to reuse a pending provider order. The server checks for pending payment attempts first. A timeout or empty provider search leaves the reservation intact. Automatic restoration requires an explicit authentication rejection on first creation plus a successful, empty [receipt query](https://razorpay.com/docs/api/orders/fetch-all/), the single-use creation token, no provider binding, no protective hold and verified unpaid evidence. If the same credentials cannot authenticate the query, the order stays held. The cancellation trigger restores coupon quota in the same transaction.
- Dismissal, failed attempts and age cannot prove that a payable order is permanently closed. Stock and coupon usage remain reserved. Check unresolved holds in the merchant dashboard and CRM. Never release a hold solely because a payment attempt failed.
- Schedule `POST /api/v1/cron/expire-reservations` with `Authorization: Bearer <CRON_SECRET>` and JSON `{}` in the isolated environment. It checks older pending payments and records validated captures. It reports holds needing review. It does not call the revoked generic expiry function.
- Captures update the CRM order and financial ledger once. Reconciliation reads the same records. Only an owner can cancel after full verified refund settlement, subject to existing shipping and inventory checks.

## PowerShell commands for an isolated Test Mode run

### Local PostgreSQL regression suite

Run from the repository root with dependencies installed and a free loopback port. This creates a new disposable cluster. Local trust authentication is only for this temporary test instance on a single-user development machine. The harness creates a randomly named database, loads test fixtures and selected reference definitions, exercises the corrected patch, runs the three PostgreSQL tests and removes its own database. No merchant keys are needed.

```powershell
Set-Location D:\circle-up
$pg = 'C:\Program Files\PostgreSQL\18\bin'
$env:CIRCLEUP_TEST_PSQL = Join-Path $pg 'psql.exe'
$env:CIRCLEUP_TEST_PGPORT = '58379'
$env:CIRCLEUP_TEST_PGUSER = 'postgres'
$cluster = Join-Path $env:TEMP ('circleup-rzp-' + [guid]::NewGuid())
& "$pg\initdb.exe" -D $cluster -U postgres -A trust -E UTF8 --locale=C
if ($LASTEXITCODE) { throw 'initdb failed' }
Add-Content "$cluster\postgresql.conf" "listen_addresses='127.0.0.1'"
Add-Content "$cluster\postgresql.conf" 'port=58379'
& "$pg\pg_ctl.exe" -D $cluster -l "$cluster\test.log" -w start
if ($LASTEXITCODE) { throw 'Local PostgreSQL startup failed' }
try {
  node scripts/test_postgres_inventory_transactions.mjs --razorpay-standard
  if ($LASTEXITCODE) { throw 'Payment tests failed' }
} finally {
  & "$pg\pg_ctl.exe" -D $cluster -m fast -w stop
}
```

### Existing merchant account in Test Mode

Use fresh local shells without inherited production credentials. The isolated Supabase project must already have the reviewed schema and this patch applied once. The disposable fixture above is separate and has no PostgREST server. Do not pull Vercel production variables.

```powershell
Set-Location D:\circle-up
if (!(Test-Path backend/.env.razorpay.local)) {
  Copy-Item backend/.env.example backend/.env.razorpay.local
}
if (!(Test-Path frontend/.env.razorpay.local)) {
  Copy-Item frontend/.env.example frontend/.env.razorpay.local
}
```

Fill both ignored files with the isolated values from the table. In the backend file use `NODE_ENV=development`, `VERCEL_ENV=development`, `PORT=5001`, `FRONTEND_URL=http://localhost:5173`, `RAZORPAY_MODE=test` and a fresh `rzp_test_` key pair and webhook secret. Set `UPSTASH_REDIS_REST_URL=`, `UPSTASH_REDIS_REST_TOKEN=`, `SENTRY_DSN=` and `EMAIL_API_KEY=` to prevent fallback to existing services. Use the isolated Supabase URL for both applications. After confirming the test catalog is in paise and reviewing the patch, set the three gates to `true` **only in the isolated backend file**. Keep the frontend API path at `/api/v1`.

In the API terminal, supply the expected test project reference independently. This command checks the file before importing Express and overrides inherited variables from it.

```powershell
Set-Location D:\circle-up\backend
$env:TEST_PROJECT_REF = Read-Host 'Isolated Supabase project reference'
node --import tsx --input-type=module -e "
  import { parseEnv } from 'node:util';
  import { readFileSync } from 'node:fs';
  const cfg = parseEnv(readFileSync('.env.razorpay.local','utf8'));
  if (!process.env.TEST_PROJECT_REF || cfg.SUPABASE_URL !== 'https://'+process.env.TEST_PROJECT_REF+'.supabase.co'
    || cfg.NODE_ENV !== 'development' || cfg.VERCEL_ENV !== 'development'
    || cfg.RAZORPAY_MODE !== 'test' || !cfg.RAZORPAY_KEY_ID?.startsWith('rzp_test_')
    || !cfg.RAZORPAY_KEY_SECRET || !cfg.RAZORPAY_WEBHOOK_SECRET
    || [cfg.MONETARY_RECONCILIATION_VERIFIED,cfg.STOREFRONT_CHECKOUT_ENABLED,cfg.RAZORPAY_ENABLED].some(x=>x!=='true'))
      throw Error('Check isolated project, credentials and gates');
  Object.assign(process.env,cfg,{VERCEL:''});
  await import('./src/server.ts');
"
```

In the storefront terminal, verify the API and start Vite with the isolated mode file.

```powershell
Set-Location D:\circle-up
$available = Invoke-RestMethod http://127.0.0.1:5001/api/v1/payments/razorpay/availability
if (!$available.data.available) { throw 'Checkout is disabled' }
$env:VITE_BACKEND_URL = 'http://127.0.0.1:5001'
$env:VITE_API_BASE_URL = '/api/v1'
npm.cmd run dev --workspace=@circleup/frontend -- --mode razorpay --port 5173 --strictPort
```

### CRM review

Run the authenticated review endpoint from a trusted local terminal with the isolated cron secret supplied by the test environment.

```powershell
if (!$env:CRON_SECRET) { throw 'Missing isolated cron secret' }
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:5001/api/v1/cron/expire-reservations -Headers @{ Authorization = "Bearer $env:CRON_SECRET" } -ContentType application/json -Body '{"expiryHours":24}'
```

In CRM Payments, look for manual reconciliation, then search for the order number in Orders. Compare the provider receipt (rightmost 40 characters), payment ID, INR amount and state in the same merchant mode. An abandoned or uncertain order stays reserved. Run review again after capture or restore webhook delivery. A verified capture clears the gateway review marker without clearing a separate owner hold. Escalate contradictory evidence for manual investigation. Never mark gateway payments as manual receipts or override the hold using direct SQL.

## Verification

Run `npm run typecheck`, `npm run lint`, and `npm test`. For local payment integration use a disposable loopback PostgreSQL cluster with permission to create test databases and roles. Set `CIRCLEUP_TEST_PSQL`, `CIRCLEUP_TEST_PGPORT` and `CIRCLEUP_TEST_PGUSER` as needed and run `node scripts/test_postgres_inventory_transactions.mjs --razorpay-standard`. It creates and drops a dedicated database from the inventory fixture and reference function definitions. It runs Express and PostgreSQL with synthetic signatures and simulated Razorpay and PostgREST HTTP responses.

Merchant acceptance remains separate. Verify availability, logo and prefill on the actual hosted window. Complete a Test Mode payment and a failed attempt, dismiss and resume checkout, delay capture, and resend a signed webhook. Check the dashboard IDs against one CRM order, one captured payment, one coupon debit, one reservation per line and the net collected amount. Verify refund settlement and owner cancellation on a test order. Keep production disabled pending review.

See [Standard Checkout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/), [order creation and receipt constraints](https://razorpay.com/docs/api/orders/create/) and [webhook validation](https://razorpay.com/docs/webhooks/validate-test/).
