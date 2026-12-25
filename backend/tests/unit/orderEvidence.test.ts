import { describe, expect, it } from 'vitest';
import { fulfillmentSchema } from '@circleup/shared';
import { orderEvidence } from '../../src/services/orderEvidence.js';

describe('Order evidence', () => {
  it('uses one CRM shipment, keeping the latest correction and ignoring cancelled records', () => {
    const row = {
      courier: 'Previous', tracking_number: 'OLD',
      fulfillments: [
        { carrier: 'Test A', tracking_number: 'A1', shipped_at: '2026-01-01' },
        { carrier: 'Test B', tracking_number: 'B2', shipped_at: '2026-01-02' },
        { carrier: 'Test C', tracking_number: 'C3', shipped_at: '2026-01-03', status: 'CANCELLED' },
      ],
    };
    expect(orderEvidence(row)).toMatchObject({ courier: 'Test B', trackingNumber: 'B2' });
    expect(orderEvidence({ ...row, fulfillments: [{ carrier: 'New' }] }).trackingNumber).toBe('');
    expect(orderEvidence({})).toMatchObject({ courier: '', trackingNumber: '' });
  });

  it('requires both staff inputs and rejects unknown status writes', () => {
    expect(fulfillmentSchema.safeParse({ carrier: ' ', trackingNumber: 'A' }).success).toBe(false);
    expect(fulfillmentSchema.safeParse({ carrier: 'Test', trackingNumber: ' ' }).success).toBe(false);
    expect(fulfillmentSchema.safeParse({ carrier: 'Test', trackingNumber: 'A', status: 'PAID' }).success).toBe(false);
  });

  it('does not trust a paid flag without the database review result', () => {
    const paid = { payment_method: 'RAZORPAY', payment_status: 'PAID' };
    expect(orderEvidence(paid).requiresReview).toBe(true);
    expect(orderEvidence({ ...paid, order_requires_review: true }).requiresReview).toBe(true);
    expect(orderEvidence({ ...paid, order_requires_review: false }).requiresReview).toBe(false);
  });
});
