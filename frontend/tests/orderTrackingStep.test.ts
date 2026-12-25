import type { OrderStatus } from '@circleup/shared';
import { describe, expect, it } from 'vitest';
import { orderHistoryLabel } from '../src/services/orderService';

describe('Order history payment labels', () => {
  it('never infers payment from PENDING', () => {
    expect(orderHistoryLabel({ status: 'PENDING' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
    expect(orderHistoryLabel({ status: 'CONFIRMED' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
  });

  it('never infers payment from PACKED', () => {
    expect(orderHistoryLabel({ status: 'PACKED' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
  });

  it('never infers payment from shipping statuses', () => {
    expect(orderHistoryLabel({ status: 'SHIPPED' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
    expect(orderHistoryLabel({ status: 'IN_TRANSIT' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
    expect(orderHistoryLabel({ status: 'OUT_FOR_DELIVERY' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
  });

  it('never infers payment from DELIVERED', () => {
    expect(orderHistoryLabel({ status: 'DELIVERED' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
  });

  it('never infers payment from unknown or initial statuses', () => {
    expect(orderHistoryLabel({ status: 'PENDING' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
    expect(orderHistoryLabel({ status: 'UNKNOWN' as OrderStatus, paymentStatus: 'PENDING' })).toBe('Payment pending');
  });
});
