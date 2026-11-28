import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authDb = vi.hoisted(() => {
  let user: Record<string, unknown> | null = null;
  let session: Record<string, unknown> | null = null;
  const builder: Record<string, (...args: any[]) => any> = {};
  let table = '';
  const chain = () => builder;
  Object.assign(builder, {
    select: chain,
    eq: chain,
    is: chain,
    gt: chain,
    order: chain,
    limit: chain,
    update: (values: Record<string, unknown>) => {
      if (table === 'admin_users' && user) Object.assign(user, values);
      if (table === 'admin_auth_sessions' && session) Object.assign(session, values);
      return builder;
    },
    insert: (values: Record<string, unknown>) => {
      if (table === 'admin_auth_sessions') session = { ...values, revoked_at: null, admin_users: user };
      return builder;
    },
    maybeSingle: async () => ({
      data: table === 'admin_users' ? user : session?.revoked_at ? null : session,
      error: null,
    }),
    single: async () => ({ data: user, error: null }),
  });
  return {
    setUser: (value: Record<string, unknown> | null) => {
      user = value;
    },
    setSession: (value: Record<string, unknown> | null) => {
      session = value;
    },
    client: {
      from: (name: string) => {
        table = name;
        return builder;
      },
    },
    reset: () => {
      user = null;
      session = null;
    },
  };
});

vi.mock('../../src/config/supabase.js', () => ({
  getSupabaseServiceClient: () => authDb.client,
}));

import {
  adminAuthService,
  IDLE_REFRESH_INTERVAL_MS,
  IDLE_TIMEOUT_MS,
  refreshSessionTokenIfNeeded,
  signSessionToken,
} from '../../src/services/adminAuth.service.js';
import { requireAdminAuth } from '../../src/middleware/adminAuth.js';
import { MAX_PRODUCT_STOCK, productSchema } from '@circleup/shared';

describe('Backend CRM Issues Regression', () => {
  beforeEach(() => authDb.reset());
  afterEach(() => vi.restoreAllMocks());

  it('Issue A: productSchema accepts stock 5, 6, 10, 100, 1000 and rejects negative/fractional/NaN values', () => {
    const base = {
      serialNumber: 'CU-500',
      name: 'Curated Linen Jacket',
      slug: 'curated-linen-jacket',
      price: 150000,
      images: ['https://example.com/jacket.jpg'],
      category: 'womens-upperwear',
    };

    for (const qty of [5, 6, 10, 100, 1000]) {
      const parsed = productSchema.safeParse({ ...base, stock: qty });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.stock).toBe(qty);
    }

    for (const badQty of [-1, 1.5, Number.NaN, 'abc', MAX_PRODUCT_STOCK + 1]) {
      const parsed = productSchema.safeParse({ ...base, stock: badQty });
      expect(parsed.success).toBe(false);
    }
    expect(productSchema.safeParse({ ...base, stock: MAX_PRODUCT_STOCK }).success).toBe(true);
  });

  it('Issue B: validateSession + refreshSessionTokenIfNeeded refreshes cookie after idle interval and refreshed token remains valid', async () => {
    const now = Date.now();
    const userId = '43b92f3c-38ba-4aa2-b840-4965125fe876';
    const sessionId = '99b92f3c-38ba-4aa2-b840-4965125fe876';
    authDb.setUser({
      id: userId,
      email: 'owner@example.com',
      full_name: 'Owner',
      role: 'owner',
      permissions: [],
      is_active: true,
    });

    const staleActivityToken = signSessionToken({
      userId,
      email: 'owner@example.com',
      name: 'Owner',
      role: 'owner',
      permissions: [],
      csrfToken: 'csrf-1',
      expiresAt: now + 6 * 3600_000,
      lastActiveAt: now - (IDLE_REFRESH_INTERVAL_MS + 5_000),
      sessionId,
    });

    authDb.setSession({
      id: sessionId,
      user_id: userId,
      revoked_at: null,
      expires_at: new Date(now + 6 * 3600_000).toISOString(),
      admin_users: {
        id: userId,
        email: 'owner@example.com',
        full_name: 'Owner',
        role: 'owner',
        permissions: [],
        is_active: true,
      },
    });

    const validated = await adminAuthService.validateSession(staleActivityToken);
    expect(validated).not.toBeNull();

    const refreshed = refreshSessionTokenIfNeeded(validated!, now);
    expect(refreshed).not.toBeNull();

    // Refreshed token must also pass validateSession
    const revalidated = await adminAuthService.validateSession(refreshed!.token);
    expect(revalidated).not.toBeNull();
    expect(revalidated!.sessionId).toBe(sessionId);

    // Idle-expired token must be rejected
    const idleExpiredToken = signSessionToken({
      userId,
      email: 'owner@example.com',
      name: 'Owner',
      role: 'owner',
      permissions: [],
      csrfToken: 'csrf-1',
      expiresAt: now + 6 * 3600_000,
      lastActiveAt: now - (IDLE_TIMEOUT_MS + 1_000),
      sessionId,
    });
    await expect(adminAuthService.validateSession(idleExpiredToken)).resolves.toBeNull();
  });

  it('Issue B middleware: expired and revoked sessions return 401 UnauthorizedError via requireAdminAuth', async () => {
    const now = Date.now();
    const userId = '43b92f3c-38ba-4aa2-b840-4965125fe876';
    const sessionId = '88b92f3c-38ba-4aa2-b840-4965125fe876';

    const expiredToken = signSessionToken({
      userId,
      email: 'owner@example.com',
      name: 'Owner',
      role: 'owner',
      permissions: [],
      csrfToken: 'csrf-1',
      expiresAt: now - 1_000,
      lastActiveAt: now - 2_000,
      sessionId,
    });

    const middleware = requireAdminAuth();
    const expiredErr = await new Promise<unknown>((resolve) => {
      middleware(
        { cookies: { admin_session: expiredToken }, headers: {}, originalUrl: '/api/admin/products' } as never,
        {} as never,
        (err?: unknown) => resolve(err),
      );
    });
    expect(expiredErr).toMatchObject({ statusCode: 401, code: 'INVALID_SESSION' });

    const validToken = signSessionToken({
      userId,
      email: 'owner@example.com',
      name: 'Owner',
      role: 'owner',
      permissions: [],
      csrfToken: 'csrf-1',
      expiresAt: now + 6 * 3600_000,
      lastActiveAt: now,
      sessionId,
    });
    authDb.setSession({
      id: sessionId,
      user_id: userId,
      revoked_at: new Date().toISOString(),
      expires_at: new Date(now + 6 * 3600_000).toISOString(),
    });

    const revokedErr = await new Promise<unknown>((resolve) => {
      middleware(
        { cookies: { admin_session: validToken }, headers: {}, originalUrl: '/api/admin/products' } as never,
        {} as never,
        (err?: unknown) => resolve(err),
      );
    });
    expect(revokedErr).toMatchObject({ statusCode: 401, code: 'INVALID_SESSION' });
  });
});
