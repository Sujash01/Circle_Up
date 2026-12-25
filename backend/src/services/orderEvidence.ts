import { cancellationInfoSchema } from '@circleup/shared';

// Keep the provider ledger private. Only expose the review flag and one intact shipping pair.
export const orderRelations = '*, order_items(*), fulfillments(id,carrier,tracking_number,shipped_at,status), order_requires_review, order_cancellation_info';

type Row = Record<string, unknown>;

export function orderEvidence(row: Row) {
  const latest = (Array.isArray(row.fulfillments) ? row.fulfillments as Row[] : [])
    .filter((entry) => entry.status !== 'CANCELLED')
    .sort((a, b) => String(b.shipped_at ?? '').localeCompare(String(a.shipped_at ?? ''))
      || String(b.id).localeCompare(String(a.id)))[0];
  return {
    cancellation: cancellationInfoSchema.optional().parse(row.order_cancellation_info),
    trackingNumber: String((latest ? latest.tracking_number : row.tracking_number) ?? '').trim(),
    courier: String((latest ? latest.carrier : row.courier) ?? '').trim(),
    requiresReview: row.order_requires_review === true || (row.payment_method === 'RAZORPAY'
      && row.payment_status === 'PAID' && row.order_requires_review !== false),
  };
}
