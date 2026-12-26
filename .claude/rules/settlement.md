---
paths:
  - "src/features/order/**"
  - "src/features/invoice/**"
  - "src/features/order-settlement/**"
  - "src/features/cash-flow/**"
  - "src/features/shipping/**"
  - "src/features/cart/cart.service.ts"
  - "src/features/client-ledger/**"
  - "src/features/subscription/**"
---

# Order Settlement Protocol

**Order, invoice, payment and ledger run one way, through hooks each writer declares for its own
rows** - `order.hooks.ts`, `cash-flow.hooks.ts`, `shipping.hooks.ts`, `invoice.hooks.ts` (built on
`helpers/hook.helper.ts`; the chain's design notes are in `invoice.hooks.ts`). Four features
register:

- **`invoice` - billing.** `invoice.bootstrap.ts` owns order confirmed, cash flow completed and
  shipping changed: it raises documents and spreads money over them (`InvoiceSettlementService`),
  then announces every order it touched with `notifyOrderStateChanged` - plus, on a completed
  payment, the order it was filed under. It never moves an order's status. **Order placed is
  deliberately unanswered**: a pending order is still editable and an issued document could only
  be reversed, so nothing is billed before confirmation.
- **`order-settlement` - order status, optional** (`src/features/order-settlement/`, depends on
  `order`, `invoice`, `product`, `shipping`, `cash-flow`). Its bootstrap registers the order-state-changed
  handler → `OrderSettlementService.evaluateMany`. Absent → billing and allocation run the same,
  orders change status by hand only. Anything in `invoice` that may move an order's standing
  (issue, allocate, a delivery change) calls `notifyOrderStateChanged`, never the service.
- **`shipping` - fulfillment.** `shipping.bootstrap.ts` answers `notifyOrderFulfillmentReleased`,
  announced right after order confirmed (after billing, in its own slot - one handler per slot):
  the order's `delivery` movements still `pending` move to `preparing` through
  `ShippingService.updateStatus`, so each is announced as shipping changed like an operator's move.
- **`subscription` - recurring billing, optional.** `subscription.bootstrap.ts` answers
  `notifyOrderSubscriptionsReleased` (`order.hooks.ts`), announced after order confirmed and before
  fulfillment: `SubscriptionService.startForOrder` starts one subscription per order line whose
  variant has an active `subscription_plan`. It also registers the `subscription` billable source
  provider. Details in "Subscriptions" below.

## Documents

- Invoice scopes (`invoice.scope`, `InvoiceScopeEnum`): `order` (goods, `product` lines), `shipping` (one movement's fee, `shipping`
  line - the fee lives on `shipping.price`, never in the order total), `subscription` (one period,
  as the one `adjustment` line its provider states - raised by the renewal cron or by hand), `custom` (built by hand for a client, no order: `adjustment` lines
  written through `PUT /invoices/:id` - `POST /invoices/custom` raises it empty, and a bare
  revenue movement through `raiseForCashFlow` raises one with a single line). Every invoice,
  reversals included, numbers from the `invoice` series (`INVOICE_DOCUMENT_TYPE`).
- **Reversal (storno) is a flag, not a scope**: `is_reversal = true` + `parent_invoice_id`, same
  scope as the original (DB check: `is_reversal = (parent_invoice_id IS NOT NULL)`). Raised with
  `POST /invoices/:id/reverse`, full or partial, each reversal line pointing at its original
  through `invoice_line.parent_line_id`. A line is taken back by `quantity` (goods returned, units
  billable again) or by net `amount` (`is_value_reversal`: a price correction, one unit at the
  line's VAT rate, no `order_line_id`/`shipping_id`, so nothing becomes billable). Caps per original
  line, over every non-canceled reversal: quantity by quantity reversals, net by all of them. A reversal cannot be reversed, gets no hand-added lines, and
  its line figures are locked. Figures stay positive; the flag carries the sign.
- An order carries many documents. `getBilledQuantities` (order lines) / `getBilledSourceIds`
  (rows of a source type, read from `invoice_source`) say what is already billed - originals count
  from `draft`, reversals only once `issued`, and a value-only reversal releases no source.
  `raiseForOrder` bills the remainder and returns null when nothing is left; that null is the
  duplicate guard every automatic caller relies on.
- Pending orders *can* be invoiced (`INVOICEABLE_ORDER_STATUSES`, by hand); a live `order`
  document locks the order's lines (`isOrderInvoiced`) and the dashboard read reports it as
  `is_invoiced`, read past the cache. Nothing invoices a pending order automatically.
- **The client is pinned once anything is held under it** - a live order document, or a payment
  filed under the order that is pending, authorized or completed (`isOrderClientLocked`, answered
  by `invoice`; the read reports `is_client_locked`). A different `client_id` then answers 409:
  documents are raised for one client and money is matched per client, so neither can follow a
  move.
- **`invoice.client_id` is the one link column** - every invoice has a client. What it was raised
  from lives in `invoice_source` (`invoice-source.entity.ts`): `(invoice_id, source_type, source_id)`
  for `order` / `shipping` / `subscription`, no key to the target (like `operational_record`), one
  per type, written once at raise and copied onto reversals. A new billable feature adds a
  `source_type`, not a column. Read a loaded invoice's sources only through
  `InvoiceService.withSources` / `findById`, which return `InvoiceWithSources` - a row loaded any
  other way does not carry them, and anything needing `order_id` asks for that type. Query "documents
  of source X" with `sourceFilter` (a subquery) or `findIdsBySource`. TODO on the entity: nothing
  stops a hard delete of an invoiced order since the `RESTRICT` went with the column.
- An `order` document carries `product` lines only - every movement is billed on its own
  `shipping` document, whose `shipping` source and one `shipping` line name the same movement.
- **Billable sources other than the order go through the keyed provider in `invoice.hooks.ts`.**
  A feature depending on `invoice` registers its provider from its own bootstrap
  (`subscription.bootstrap.ts`); one `invoice` depends on cannot import back, so `invoice`
  registers it itself from `sources/` (`sources/shipping.source.ts`, labels under
  `invoice.label.shipping_*`). A provider has: `billedOnce`, `listBillable(orderId)` (auto-raised rows),
  `findBillable(id)` (null = not billable), `getLineCaps(ids)`. `invoice` keeps the generic side:
  `getBilledSourceIds`, `getUnbilledSources`, `buildLinesForSource`, `raiseForSource(type, id)`.
  No provider → the type is never auto-raised and a manual create is refused
  (`source_not_installed`). A new billable feature = a `source_type` enum value + an
  `InvoiceScopeEnum` value + an entry in `SOURCE_INVOICE_SCOPES` + its provider. `invoice` still
  depends on `shipping` for the `invoice_line.shipping_id` key and its `ShippingEntity` relation;
  the delivery evaluation lives in `order-settlement` (`OrderSettlementService.isDelivered`).

## Chain

- **Checkout** writes order + its deliveries + a `pending` `cash_flow` (filed under the client and
  the order via `operational_record`), then `notifyOrderPlaced` - which bills nothing. The order
  stays `pending`, unbilled and editable. A split checkout (several warehouses, `shipping.md` §5)
  prices **only the first delivery** - the rest are `price = 0`, so `findBillable` never bills them
  and the payable total stays the one fee the checkout screen showed.
- **Editing a pending order's lines** restates its still-`pending` payment request at the new
  total, inside the line-replace transaction: `syncOrderPayment` (`order.hooks.ts`, in-transaction
  query) answered by `cart.bootstrap.ts` → `CashFlowService.restatePendingForOrder`. A captured
  movement is never touched; the payable figure is `ShippingService.computeOrderPayable` (goods
  gross + priced, non-failed movements gross - what checkout asked for).
- **Capture** (`cash_flow` → `completed`) → `notifyCashFlowCompleted` → ledger entry, then
  `invoiceSettlementService.settleClient` → `invoicePaymentService.settleClient`: **strict FIFO by client**, per currency, oldest money to
  the document falling due first, under a client advisory lock. The order a payment names plays
  no part in the allocation - but it is announced afterwards.
- **Settled orders** (`order-settlement`, on `notifyOrderStateChanged`) - `OrderSettlementService.evaluate`:
  - `pending` with **no live order document** → `confirmed` once completed money filed under the
    order (`CashFlowService.sumCompletedForOrder`, refunds netted) covers its payable gross. That
    confirm is what bills it; FIFO then allocates the captured money to the new documents.
  - `pending` already billed (by hand) → `confirmed` when fully invoiced and every live billing
    document paid.
  - → `completed` when also every delivery arrived and covers the physical lines. Never
    backwards, never a canceled order.
- **Operator confirm** → `notifyOrderConfirmed` → bill the order and its priced movements
  (`raiseForOrderDocuments`), on either path - cash on delivery and bank transfer get here this
  way. **Shipping created / status changed** → `notifyShippingChanged` → bill a new priced
  movement on an already billed order, then announce the order for re-evaluation.
- **By hand** - `POST /invoices/:id/payments` allocates one movement to one document;
  `DELETE /invoices/:id/payments` clears every allocation, `DELETE .../payments/:payment_id`
  one. **Money never moves between clients**: the movement's client (`cashFlowService.findClientId`)
  must be the invoice's. An allocation is capped by what is left of the movement and by what the
  document still asks for; every write to a client's allocations (FIFO included) takes the same
  client advisory lock. Clearing is refused on a reversal (its allocations are refunds paid out)
  and on an original with an issued reversal (open money is amount less allocations, no refund
  subtracted, so freeing them would double-spend refunded money). Clearing re-spreads nothing and
  never moves the order back; the next capture or issue spreads what is still unallocated, FIFO.
- Every step runs **after** the previous write commits and logs rather than throws. Cash on
  delivery stays `pending` until the operator confirms it.

## Subscriptions

`src/features/subscription/` - a `subscription_plan` per variant (interval, grace, retries; no
price; `status` `draft` -> `active` <-> `inactive`, a new plan starting as a draft), a
`subscription` per order line, and `subscription_evidence`, one row per collection
attempt.

- **Plans are for `digital` / `service` products only.** A renewal raises a `subscription` invoice
  and nothing else - no delivery, no reservation, no shipping fee. `SubscriptionPlanService` refuses
  a `physical` product on create, restore and activation, and `findByVariantIds` leaves one out, so
  a product switched to `physical` later starts no new subscription.
- **Started** when an order is confirmed (the slot above), or by hand (`POST /subscriptions`,
  order `confirmed` / `completed`, the variant's plan `active` or `inactive` - never a `draft`). Either way the order is
  locked and one live subscription per order line is enforced. The terms are **copied** at start:
  `price` is `order_line.price` before discount (a first-period promotion is not renewed), plus
  currency, VAT rate, quantity and interval. A plan edit changes no running subscription. Numbered
  from the `S` series.
- **No hook marks a renewal paid.** `notifyOrderStateChanged` has one handler, owned by
  `order-settlement`, so `renew-subscription.cron.ts` (hourly, `SubscriptionRenewalService.run`)
  polls instead. It works in three passes, each per row under a row lock:
  1. **Ends** a subscription with `auto_renew` off once its period is over (`canceled`).
  2. **Extends** a subscription whose open renewal invoice is issued and paid.
  3. **Collects** the rest that are due: raises the `subscription` document
     (`invoiceService.create` → `issue` → `invoiceSettlementService.afterIssued`, which spreads
     the client's free money over it FIFO), or re-checks the open one.
- **Renewal state lives on the row.** `renewal_invoice_id` holds the open document, and
  `retry_attempts` counts the failed attempts. Each attempt writes evidence. A settlement failure
  after issue only logs: the money is spread on the next capture.
  - Paid → the period moves forward and both reset.
  - Unpaid → the next attempt is `retry_interval` days later while retries remain, then the end of
    `grace_period`.
  - **Expires only once both have run out.**
  - A raise that fails without a document still counts as an attempt, so a subscription that can
    never be billed ends rather than loops.
  - A canceled renewal document is released and raised again.
- A renewal invoice is a normal document: the order is its source for client and currency. Its
  exchange rate is **the one in force the day it is raised** (`orderService.resolveExchangeRate`
  in `InvoiceService.create`), not the order's - every other scope keeps the order's rate. A
  currency with no published rate refuses the raise, which counts as a failed attempt.
- Pausing clears `next_billing_at`. A cancel takes effect at the end of the period unless asked
  otherwise or a renewal is open.

## Client ledger (`client_ledger`)

- **The money that moved with a client, nothing else**: one entry per **completed** cash flow
  filed under a client (`operational_record` `client`; a refund under its parent's client).
  `payment` + (money in), `refund` - (money out); the sum is the net money received. Documents
  write nothing - what a client was charged or owes is read from their invoices. `amount <> 0`;
  one entry per movement (unique `cash_flow_id`).
- **Its own, optional feature** (`src/features/client-ledger/`, depends on `client`, `cash-flow`).
  `cash-flow` books through `cash-flow.hooks.ts`
  (`recordLedgerMovement`) from `cashFlowService.completeWithin`, **inside the transaction that
  completes the movement** - `updateStatus` and a reversal's refund both complete through it.
  `client-ledger.bootstrap.ts` registers the recorder; feature absent → no-op. Never write
  `status = completed` on a cash flow by hand: go through `completeWithin`, or the entry is
  missed until `client-ledger-reconcile.cron.ts` (and the demo seed) back-fill it.
- Allocation writes nothing to it - matching moves no money.
- `cash-flow` holds the order a movement is filed under only as an id: reads name it through
  `resolveOperationalRecordOrder` (`cash-flow.hooks.ts`), answered by `invoice`.
- **An issued invoice is never canceled** - `STATUS_TRANSITIONS` gives `issued` no move. It is taken
  back only by a reversal, which numbers a document and refunds what was paid. Only a draft
  cancels, and a draft has no number or allocation to undo.
- An issued reversal counts toward its parent's `payment_status` (`getReversedAmount`); a reversal's
  own `payment_status` counts only refunds (outgoing movements).
- **Issuing a reversal refunds** (`InvoiceService.refundReversal`, inside the issue transaction):
  owed back = paid on the original - (original total - issued reversals) - refunds earlier
  reversals made, capped at the reversal's total. Each refund is a **completed** `refund` cash flow
  naming the incoming movement it returns (`parent_id`, newest allocation first), completed
  through `completeWithin` (so booked on the ledger as `refund -`) and allocated to the reversal.
  An unpaid original moves no money. Always refunded, never offset against the client's other
  documents. A received customer return drafts its reversals automatically (`order-return`,
  `shipping.md` §7; the delivery fee by value, when `refund_shipping`) - drafted, never issued, so the refund stays an operator's act. FIFO and order settlement read
  originals only (`is_reversal = false`).
