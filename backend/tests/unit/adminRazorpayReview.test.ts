import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { adminAuthService, type AdminSessionData } from '../../src/services/adminAuth.service.js';
import { adminOrderService } from '../../src/services/adminOrder.service.js';
import * as supabaseService from '../../src/services/supabase.service.js';

const ORDER_UUID = '11111111-1111-4111-8111-111111111111';
const CASE_UUID = '22222222-2222-4222-8222-222222222222';
const HOLD_UUID_1 = '33333333-3333-4333-8333-333333333333';
const HOLD_UUID_2 = '44444444-4444-4444-8444-444444444444';
const OWNER_UUID = '55555555-5555-4555-8555-555555555555';

const ownerSession: AdminSessionData = {
  userId: OWNER_UUID,
  email: 'owner@example.test',
  name: 'Owner',
  role: 'owner',
  permissions: ['*'],
  csrfToken: 'csrf-owner-token',
  expiresAt: Date.now() + 60_000,
  sessionId: 'sess-owner',
};

const staffSession: AdminSessionData = {
  userId: '66666666-6666-4666-8666-666666666666',
  email: 'staff@example.test',
  name: 'Staff',
  role: 'staff',
  permissions: ['orders:view', 'orders:manage'],
  csrfToken: 'csrf-staff-token',
  expiresAt: Date.now() + 60_000,
  sessionId: 'sess-staff',
};

describe('Batch 2.3D — CRM Razorpay Review & Owner Controls', () => {
  const app = createApp();

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects non-owner staff on review snapshot, resolve, and fulfillment clearance routes', async () => {
    vi.spyOn(adminAuthService, 'validateSession').mockResolvedValue(staffSession);

    const getRes = await request(app)
      .get(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-review`)
      .set('Cookie', 'admin_session=sess-staff');
    expect(getRes.status).toBe(403);

    const resolveRes = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-review/${CASE_UUID}/resolve`)
      .set('Cookie', 'admin_session=sess-staff')
      .set('x-csrf-token', 'csrf-staff-token')
      .send({
        decision: 'ACKNOWLEDGE',
        reason: 'Reviewed provider evidence carefully.',
        reviewedRevision: 1,
        idempotencyKey: 'res-key-0001',
        password: 'fixture-password',
      });
    expect(resolveRes.status).toBe(403);

    const clearRes = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-fulfillment/clear`)
      .set('Cookie', 'admin_session=sess-staff')
      .set('x-csrf-token', 'csrf-staff-token')
      .send({
        holdIds: [HOLD_UUID_1],
        reviewedRevision: 2,
        reason: 'All independent checks verified.',
        idempotencyKey: 'clear-key-0001',
        password: 'fixture-password',
      });
    expect(clearRes.status).toBe(403);
  });

  it('rejects browser-supplied actorId via strict Zod validation', async () => {
    vi.spyOn(adminAuthService, 'validateSession').mockResolvedValue(ownerSession);
    const reauthSpy = vi.spyOn(adminAuthService, 'reauthenticateOwner').mockResolvedValue(undefined);

    const res = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-review/${CASE_UUID}/resolve`)
      .set('Cookie', 'admin_session=sess-owner')
      .set('x-csrf-token', 'csrf-owner-token')
      .send({
        actorId: '99999999-9999-4999-8999-999999999999',
        decision: 'ACKNOWLEDGE',
        reason: 'Attempted spoofed actor ID.',
        reviewedRevision: 1,
        idempotencyKey: 'res-key-spoof',
        password: 'fixture-password',
      });

    expect(res.status).toBe(400);
    expect(reauthSpy).not.toHaveBeenCalled();
  });

  it('calls razorpay_resolve_review_case with session actor ID and maps REVIEW_REFRESH_REQUIRED to 409', async () => {
    vi.spyOn(adminAuthService, 'validateSession').mockResolvedValue(ownerSession);
    vi.spyOn(adminAuthService, 'reauthenticateOwner').mockResolvedValue(undefined);
    vi.spyOn(supabaseService, 'isSupabaseConfigured').mockReturnValue(true);

    const rpc = vi.fn(async () => ({
      data: null,
      error: { code: 'P0001', message: 'REVIEW_REFRESH_REQUIRED' },
    }));
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

    const res = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-review/${CASE_UUID}/resolve`)
      .set('Cookie', 'admin_session=sess-owner')
      .set('x-csrf-token', 'csrf-owner-token')
      .send({
        decision: 'ACKNOWLEDGE',
        reason: 'Acknowledged after checking provider dashboard.',
        reviewedRevision: 1,
        idempotencyKey: 'res-key-stale-001',
        password: 'fixture-password',
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REVIEW_REFRESH_REQUIRED');
    expect(rpc).toHaveBeenCalledWith('razorpay_resolve_review_case', expect.objectContaining({
      p_case_id: CASE_UUID,
      p_actor_id: OWNER_UUID,
      p_resolution_code: 'ACKNOWLEDGE',
      p_reviewed_revision: 1,
      p_resolution_fingerprint: expect.stringMatching(/^\\x[0-9a-f]{64}$/),
    }));
  });

  it('calls razorpay_owner_clear_fulfillment with exact sorted hold IDs and maps stale revision to 409', async () => {
    vi.spyOn(adminAuthService, 'validateSession').mockResolvedValue(ownerSession);
    vi.spyOn(adminAuthService, 'reauthenticateOwner').mockResolvedValue(undefined);
    vi.spyOn(supabaseService, 'isSupabaseConfigured').mockReturnValue(true);

    const rpc = vi.fn(async () => ({
      data: {
        cleared: true,
        duplicate: false,
        orderId: ORDER_UUID,
        scope: 'CLEARED_FOR_FULFILLMENT',
        clearanceKey: 'clear-key-001',
        clearedHoldCount: 2,
        reviewedRevision: 5,
      },
      error: null,
    }));
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({
        data: {
          id: ORDER_UUID,
          order_number: 'ORD-261224-ABCDEF123456',
          razorpay_mode: 'test',
          payment_method: 'RAZORPAY',
        },
        error: null,
      }),
    };
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({
      from: () => chain,
      rpc,
    } as never);

    const res = await request(app)
      .post(`/api/v1/admin/orders/${ORDER_UUID}/razorpay-fulfillment/clear`)
      .set('Cookie', 'admin_session=sess-owner')
      .set('x-csrf-token', 'csrf-owner-token')
      .send({
        holdIds: [HOLD_UUID_2, HOLD_UUID_1, HOLD_UUID_1],
        reviewedRevision: 5,
        reason: 'Verified capture and resolved review case.',
        idempotencyKey: 'clear-key-001',
        password: 'fixture-password',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.cleared).toBe(true);
    expect(rpc).toHaveBeenCalledWith('razorpay_owner_clear_fulfillment', expect.objectContaining({
      p_order_id: ORDER_UUID,
      p_mode: 'test',
      p_actor_id: OWNER_UUID,
      p_hold_ids: [HOLD_UUID_1, HOLD_UUID_2],
      p_reviewed_revision: 5,
      p_clearance_key: 'clear-key-001',
      p_clearance_fingerprint: expect.stringMatching(/^\\x[0-9a-f]{64}$/),
    }));
  });

  it('A-12: passes exactly 4 SQL arguments to admin_authorize_reservation_release', async () => {
    vi.spyOn(supabaseService, 'isSupabaseConfigured').mockReturnValue(true);
    const rpc = vi.fn(async () => ({
      data: { status: 'RELEASED', orderNumber: 'ORD-MANUAL-001', restoredItemsCount: 1 },
      error: null,
    }));
    vi.spyOn(supabaseService, 'getSupabaseAdminClient').mockReturnValue({ rpc } as never);

    await adminOrderService.authorizeReservationRelease(
      'ORD-MANUAL-001',
      { reason: 'Verified unpaid manual WhatsApp order cancellation.' },
      ownerSession,
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );

    const calledArgs = rpc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(calledArgs).sort()).toEqual([
      'p_actor_id',
      'p_cancellation_proof',
      'p_order_ref',
      'p_reason',
    ]);
    expect(calledArgs.p_actor_id).toBe(OWNER_UUID);
  });
});
