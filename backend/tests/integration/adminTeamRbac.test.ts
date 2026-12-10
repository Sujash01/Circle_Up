import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { adminAuthService, signSessionToken, type AdminSessionData } from '../../src/services/adminAuth.service.js';
import { orderService } from '../../src/modules/orders/order.service.js';
import { settingsRepository } from '../../src/repositories/settings.repository.js';
import { supabaseCatalogService } from '../../src/services/supabaseCatalog.service.js';

const app = createApp();

describe('Admin Team RBAC & Granular Permission Enforcement', () => {
  const activeSessions = new Map<string, AdminSessionData>();
  const usersDb = new Map<string, {
    id: string;
    email: string;
    name: string;
    role: 'owner' | 'staff';
    permissions: string[];
    isActive: boolean;
  }>();

  let ownerToken: string;
  let ownerCsrf: string;
  let viewOnlyStaffToken: string;
  let viewOnlyStaffCsrf: string;
  let catalogStaffToken: string;
  let catalogStaffCsrf: string;
  let noOverviewStaffToken: string;
  let settingsStaffToken: string;
  let settingsStaffCsrf: string;
  let ordersStaffToken: string;
  let issueUserSession: (user: {
    id: string;
    email: string;
    name: string;
    role: 'owner' | 'staff';
    permissions: string[];
    isActive: boolean;
  }) => { token: string; csrf: string };

  beforeAll(async () => {
    // Mock audit service to prevent external calls
    vi.mock('../../src/services/audit.service.js', () => ({
      auditService: { record: async () => undefined, list: async () => [] },
    }));

    // Mock catalog service operations
    vi.spyOn(supabaseCatalogService, 'listAdminProducts').mockResolvedValue({
      products: [
        {
          id: 'prod-001',
          serialNumber: 'CU-TEST-001',
          name: 'Vintage Silk Shirt',
          slug: 'vintage-silk-shirt-cu-test-001',
          price: 180000,
          stock: 1,
          category: 'tops',
          status: 'AVAILABLE',
          images: [],
          sizes: ['M'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as any,
      ],
      total: 1,
      page: 1,
      limit: 20,
    });

    vi.spyOn(supabaseCatalogService, 'createProduct').mockResolvedValue({
      id: 'prod-002',
      serialNumber: 'CU-TEST-002',
      name: 'Created Thrift Item',
      slug: 'created-thrift-item-cu-test-002',
      price: 250000,
      stock: 1,
      category: 'bottoms',
      status: 'AVAILABLE',
      images: [],
      sizes: ['L'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as any);

    vi.spyOn(supabaseCatalogService, 'permanentDeleteProduct').mockResolvedValue({
      success: true,
      id: 'prod-001',
      serialNumber: 'CU-TEST-001',
    });
    vi.spyOn(supabaseCatalogService, 'updateProduct').mockResolvedValue({
      id: 'prod-001',
      serialNumber: 'CU-TEST-001',
      name: 'Updated Thrift Item',
    } as any);
    vi.spyOn(supabaseCatalogService, 'softDeleteProduct').mockResolvedValue({
      success: true,
      id: 'prod-001',
      serialNumber: 'CU-TEST-001',
    } as any);
    vi.spyOn(supabaseCatalogService, 'bulkAction').mockResolvedValue({
      modifiedCount: 1,
    });
    vi.spyOn(orderService, 'listOrders').mockResolvedValue({
      orders: [{ orderNumber: 'CU-ORD-100', totalAmount: 250000 } as any],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1, hasNext: false },
    });
    vi.spyOn(orderService, 'getOrderByNumber').mockResolvedValue({
      orderNumber: 'CU-ORD-100',
      customerId: 'cust-999',
      totalAmount: 250000,
    } as any);
    vi.spyOn(settingsRepository, 'updateSettings').mockImplementation(async (patch) => ({
      announcementText: '',
      announcementLink: '/new-arrivals',
      isAnnouncementActive: false,
      announcementCouponCode: '',
      marqueePhrases: ['Circular fashion'],
      customDrop: { label: 'Curated Drop', description: '', badge: '', to: '/new-arrivals', enabled: false },
      storeAddress: 'CircleUp Studio',
      contactEmail: 'hello@circleuponline.com',
      contactPhone: '+91 9876543210',
      whatsappNumber: '+919876543210',
      isWhatsappVerified: true,
      contentVersion: 2,
      categoryTiles: patch.categoryTiles || [],
    }) as any);

    // Seed database
    const owner = {
      id: '11111111-1111-1111-1111-111111111111',
      email: 'owner@circleuponline.com',
      name: 'Store Owner',
      role: 'owner' as const,
      permissions: [] as string[],
      isActive: true,
    };
    usersDb.set(owner.id, owner);

    const viewStaff = {
      id: '22222222-2222-2222-2222-222222222222',
      email: 'viewer@circleuponline.com',
      name: 'Viewer Staff',
      role: 'staff' as const,
      permissions: ['overview:view', 'products:view'],
      isActive: true,
    };
    usersDb.set(viewStaff.id, viewStaff);

    const catalogStaff = {
      id: '33333333-3333-3333-3333-333333333333',
      email: 'catalog@circleuponline.com',
      name: 'Catalog Staff',
      role: 'staff' as const,
      permissions: ['overview:view', 'products:view', 'products:create', 'products:edit', 'products:delete'],
      isActive: true,
    };
    usersDb.set(catalogStaff.id, catalogStaff);

    const noOverviewStaff = {
      id: '44444444-4444-4444-4444-444444444444',
      email: 'inventory@circleuponline.com',
      name: 'Inventory Staff',
      role: 'staff' as const,
      permissions: ['products:view', 'products:create', 'products:edit'],
      isActive: true,
    };
    usersDb.set(noOverviewStaff.id, noOverviewStaff);

    const settingsStaff = {
      id: '55555555-5555-5555-5555-555555555555',
      email: 'curator@circleuponline.com',
      name: 'Collections Curator',
      role: 'staff' as const,
      permissions: ['settings:view', 'settings:manage'],
      isActive: true,
    };
    usersDb.set(settingsStaff.id, settingsStaff);

    const ordersStaff = {
      id: '66666666-6666-6666-6666-666666666666',
      email: 'orders@circleuponline.com',
      name: 'Orders Helper',
      role: 'staff' as const,
      permissions: ['orders:view'],
      isActive: true,
    };
    usersDb.set(ordersStaff.id, ordersStaff);

    // Mock validateSession to check activeSessions and usersDb
    vi.spyOn(adminAuthService, 'validateSession').mockImplementation(async (token: string) => {
      const parsed = activeSessions.get(token);
      if (!parsed) return null;
      const user = usersDb.get(parsed.userId);
      if (!user || !user.isActive) return null;
      return {
        ...parsed,
        role: user.role,
        permissions: user.permissions,
      };
    });

    // Helper to issue tokens
    const issueSession = (user: typeof owner) => {
      const csrf = `csrf-${user.id}`;
      const sessionData: AdminSessionData = {
        userId: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        permissions: user.permissions,
        csrfToken: csrf,
        expiresAt: Date.now() + 3600000,
        sessionId: `session-${user.id}`,
      };
      const token = signSessionToken(sessionData);
      activeSessions.set(token, sessionData);
      return { token, csrf };
    };

    const ownerSession = issueSession(owner);
    ownerToken = ownerSession.token;
    ownerCsrf = ownerSession.csrf;

    const viewSession = issueSession(viewStaff);
    viewOnlyStaffToken = viewSession.token;
    viewOnlyStaffCsrf = viewSession.csrf;

    const catSession = issueSession(catalogStaff);
    catalogStaffToken = catSession.token;
    catalogStaffCsrf = catSession.csrf;

    issueUserSession = issueSession;
    noOverviewStaffToken = issueSession(noOverviewStaff).token;
    const setSession = issueSession(settingsStaff);
    settingsStaffToken = setSession.token;
    settingsStaffCsrf = setSession.csrf;
    ordersStaffToken = issueSession(ordersStaff).token;

    // Mock adminAuthService methods for user management
    vi.spyOn(adminAuthService, 'listAdminUsers').mockImplementation(async () => {
      return Array.from(usersDb.values()).map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        permissions: u.permissions,
        isActive: u.isActive,
      }));
    });

    vi.spyOn(adminAuthService, 'createAdminUser').mockImplementation(async (input) => {
      const id = randomUUID();
      const created = {
        id,
        email: input.email.toLowerCase(),
        name: input.name,
        role: input.role,
        permissions: input.role === 'owner' ? [] : (input.permissions || []),
        isActive: true,
      };
      usersDb.set(id, created);
      return created;
    });

    vi.spyOn(adminAuthService, 'updateAdminUser').mockImplementation(async (targetId, actorId, patch) => {
      if (targetId === actorId && (patch.role !== undefined || patch.isActive === false)) {
        throw new Error('SELF_ADMIN_CHANGE_FORBIDDEN');
      }
      const target = usersDb.get(targetId);
      if (!target) throw new Error('USER_NOT_FOUND');
      if (patch.name) target.name = patch.name;
      if (patch.email) target.email = patch.email;
      if (patch.role) target.role = patch.role;
      if (patch.isActive !== undefined) target.isActive = patch.isActive;
      if (patch.permissions) target.permissions = patch.permissions;

      // Revoke sessions on deactivation, role change, password reset, or permission change
      if (
        patch.isActive === false ||
        patch.role !== undefined ||
        patch.password !== undefined ||
        patch.permissions !== undefined
      ) {
        for (const [token, session] of activeSessions.entries()) {
          if (session.userId === targetId) {
            activeSessions.delete(token);
          }
        }
      }
      return { ...target };
    });

    vi.spyOn(adminAuthService, 'deleteAdminUser').mockImplementation(async (targetId, actorId) => {
      if (targetId === actorId) {
        const err = new Error('You cannot delete your own account.');
        (err as any).code = 'SELF_ADMIN_CHANGE_FORBIDDEN';
        throw err;
      }
      const target = usersDb.get(targetId);
      if (!target) {
        const err = new Error('Admin user not found.');
        (err as any).code = 'USER_NOT_FOUND';
        throw err;
      }
      if (target.role === 'owner') {
        const err = new Error('Owner accounts cannot be deleted.');
        (err as any).code = 'CANNOT_DELETE_OWNER';
        throw err;
      }
      usersDb.delete(targetId);
      for (const [token, session] of activeSessions.entries()) {
        if (session.userId === targetId) activeSessions.delete(token);
      }
      return { success: true, deletedId: targetId };
    });
  });

  describe('User Management Access Control', () => {
    it('allows owner to list team users', async () => {
      const res = await request(app)
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(3);
    });

    it('denies staff member access to /api/admin/users with 403 FORBIDDEN_ROLE', async () => {
      const res = await request(app)
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${viewOnlyStaffToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN_ROLE');
    });

    it('allows owner to create staff user with assigned permissions', async () => {
      const res = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({
          name: 'New Helper',
          email: 'helper@circleuponline.com',
          password: 'Password123!',
          role: 'staff',
          permissions: ['products:view', 'inquiries:view'],
        });

      expect(res.status).toBe(201);
      expect(res.body.data.name).toBe('New Helper');
      expect(res.body.data.permissions).toEqual(['products:view', 'inquiries:view']);
    });
  });

  describe('Granular Permission Checks on Catalog Endpoints', () => {
    it('allows staff with products:view to browse products', async () => {
      const res = await request(app)
        .get('/api/admin/products')
        .set('Authorization', `Bearer ${viewOnlyStaffToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.length).toBe(1);
    });

    it('denies staff WITHOUT products:create from creating a product with 403 FORBIDDEN_PERMISSION', async () => {
      const res = await request(app)
        .post('/api/admin/products')
        .set('Authorization', `Bearer ${viewOnlyStaffToken}`)
        .set('X-CSRF-Token', viewOnlyStaffCsrf)
        .send({
          name: 'Unauthorized Product',
          price: 150000,
          category: 'tops',
          stock: 1,
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN_PERMISSION');
      expect(res.body.error.message).toContain('products:create');
    });

    it('allows staff WITH products:create to create a product', async () => {
      const res = await request(app)
        .post('/api/admin/products')
        .set('Authorization', `Bearer ${catalogStaffToken}`)
        .set('X-CSRF-Token', catalogStaffCsrf)
        .send({
          name: 'Authorized Product',
          price: 250000,
          category: 'bottoms',
          stock: 1,
        });

      expect(res.status).toBe(201);
      expect(res.body.data.name).toBe('Created Thrift Item');
    });

    it('denies staff WITHOUT products:delete from permanently deleting a product with 403 FORBIDDEN_PERMISSION', async () => {
      const res = await request(app)
        .delete('/api/admin/products/CU-TEST-001/permanent')
        .set('Authorization', `Bearer ${viewOnlyStaffToken}`)
        .set('X-CSRF-Token', viewOnlyStaffCsrf);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN_PERMISSION');
      expect(res.body.error.message).toContain('products:delete');
    });

    it('allows staff WITH products:delete to permanently delete an unordered product', async () => {
      const res = await request(app)
        .delete('/api/admin/products/CU-TEST-001/permanent')
        .set('Authorization', `Bearer ${catalogStaffToken}`)
        .set('X-CSRF-Token', catalogStaffCsrf);

      expect(res.status).toBe(200);
      expect(res.body.data.success).toBe(true);
    });

    it('enforces products:archive for bulk archive/delete, keeps products:edit for ordinary bulk edits, and keeps products:delete for permanent deletion', async () => {
      const editOnlyUser = {
        id: '77777777-7777-7777-7777-777777777771',
        email: 'bulkedit@circleuponline.com',
        name: 'Bulk Edit Only',
        role: 'staff' as const,
        permissions: ['products:view', 'products:edit'],
        isActive: true,
      };
      const archiveOnlyUser = {
        id: '77777777-7777-7777-7777-777777777772',
        email: 'bulkarchive@circleuponline.com',
        name: 'Bulk Archive Only',
        role: 'staff' as const,
        permissions: ['products:view', 'products:archive'],
        isActive: true,
      };
      usersDb.set(editOnlyUser.id, editOnlyUser);
      usersDb.set(archiveOnlyUser.id, archiveOnlyUser);

      const editSess = issueUserSession(editOnlyUser);
      const archiveSess = issueUserSession(archiveOnlyUser);

      // 1. products:edit still allows ordinary bulk edits (publish / unpublish / changeCategory)
      const bulkPublish = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${editSess.token}`)
        .set('X-CSRF-Token', editSess.csrf)
        .send({ action: 'publish', ids: ['CU-TEST-001'] });
      expect(bulkPublish.status).toBe(200);
      expect(bulkPublish.body.data.modifiedCount).toBe(1);

      // 2. products:edit alone CANNOT bulk archive or bulk soft-delete
      const deniedBulkArchive = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${editSess.token}`)
        .set('X-CSRF-Token', editSess.csrf)
        .send({ action: 'archive', ids: ['CU-TEST-001'] });
      expect(deniedBulkArchive.status).toBe(403);
      expect(deniedBulkArchive.body.error.code).toBe('FORBIDDEN_PERMISSION');
      expect(deniedBulkArchive.body.error.message).toContain('products:archive');

      const deniedBulkSoftDelete = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${editSess.token}`)
        .set('X-CSRF-Token', editSess.csrf)
        .send({ action: 'delete', ids: ['CU-TEST-001'] });
      expect(deniedBulkSoftDelete.status).toBe(403);
      expect(deniedBulkSoftDelete.body.error.code).toBe('FORBIDDEN_PERMISSION');
      expect(deniedBulkSoftDelete.body.error.message).toContain('products:archive');

      // 3. products:archive allows bulk archive and bulk soft-delete
      const allowedBulkArchive = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${archiveSess.token}`)
        .set('X-CSRF-Token', archiveSess.csrf)
        .send({ action: 'archive', ids: ['CU-TEST-001'] });
      expect(allowedBulkArchive.status).toBe(200);
      expect(allowedBulkArchive.body.data.modifiedCount).toBe(1);

      const allowedBulkSoftDelete = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${archiveSess.token}`)
        .set('X-CSRF-Token', archiveSess.csrf)
        .send({ action: 'delete', ids: ['CU-TEST-001'] });
      expect(allowedBulkSoftDelete.status).toBe(200);
      expect(allowedBulkSoftDelete.body.data.modifiedCount).toBe(1);

      // 4. products:archive alone cannot trigger ordinary bulk edits or permanent deletion
      const deniedBulkPublish = await request(app)
        .post('/api/admin/products/bulk')
        .set('Authorization', `Bearer ${archiveSess.token}`)
        .set('X-CSRF-Token', archiveSess.csrf)
        .send({ action: 'publish', ids: ['CU-TEST-001'] });
      expect(deniedBulkPublish.status).toBe(403);
      expect(deniedBulkPublish.body.error.code).toBe('FORBIDDEN_PERMISSION');

      const deniedPermDeleteFromArchive = await request(app)
        .delete('/api/admin/products/CU-TEST-001/permanent')
        .set('Authorization', `Bearer ${archiveSess.token}`)
        .set('X-CSRF-Token', archiveSess.csrf);
      expect(deniedPermDeleteFromArchive.status).toBe(403);
      expect(deniedPermDeleteFromArchive.body.error.code).toBe('FORBIDDEN_PERMISSION');
      expect(deniedPermDeleteFromArchive.body.error.message).toContain('products:delete');

      const deniedPermDeleteFromEdit = await request(app)
        .delete('/api/admin/products/CU-TEST-001/permanent')
        .set('Authorization', `Bearer ${editSess.token}`)
        .set('X-CSRF-Token', editSess.csrf);
      expect(deniedPermDeleteFromEdit.status).toBe(403);
      expect(deniedPermDeleteFromEdit.body.error.code).toBe('FORBIDDEN_PERMISSION');
    });
  });

  describe('Session Invalidation and Owner Protection', () => {
    it('immediately rejects requests from deactivated staff member (401 INVALID_SESSION)', async () => {
      // Deactivate viewer staff
      await request(app)
        .patch('/api/admin/users/22222222-2222-2222-2222-222222222222')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({ isActive: false });

      // Immediate subsequent call using viewOnlyStaffToken
      const res = await request(app)
        .get('/api/admin/products')
        .set('Authorization', `Bearer ${viewOnlyStaffToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_SESSION');
    });

    it('reactivate viewer staff restores session issuance after deactivation', async () => {
      await request(app)
        .patch('/api/admin/users/22222222-2222-2222-2222-222222222222')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({ isActive: true })
        .expect(200);

      const newSession = issueUserSession(usersDb.get('22222222-2222-2222-2222-222222222222')!);
      const res = await request(app)
        .get('/api/admin/products')
        .set('Authorization', `Bearer ${newSession.token}`);
      expect(res.status).toBe(200);
    });
  });

  describe('Legacy Order/Product APIs, Collections Settings, Overview & Full Team Lifecycle', () => {
    it('blocks staff without orders:view from legacy GET /api/orders and /api/orders/:orderNumber while allowing orders:view staff', async () => {
      const deniedList = await request(app)
        .get('/api/orders')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`);
      expect(deniedList.status).toBe(403);
      expect(deniedList.body.error.code).toBe('FORBIDDEN_PERMISSION');

      const deniedDetail = await request(app)
        .get('/api/v1/orders/CU-ORD-100')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`);
      expect(deniedDetail.status).toBe(403);

      const allowedList = await request(app)
        .get('/api/orders')
        .set('Authorization', `Bearer ${ordersStaffToken}`);
      expect(allowedList.status).toBe(200);

      const allowedDetail = await request(app)
        .get('/api/orders/CU-ORD-100')
        .set('Authorization', `Bearer ${ordersStaffToken}`);
      expect(allowedDetail.status).toBe(200);
    });

    it('enforces granular permissions on legacy product create/edit/archive endpoints', async () => {
      const denyCreate = await request(app)
        .post('/api/products')
        .set('Authorization', `Bearer ${ordersStaffToken}`)
        .set('X-CSRF-Token', 'csrf-66666666-6666-6666-6666-666666666666')
        .send({ name: 'Test', price: 100000, category: 'tops', stock: 1 });
      expect(denyCreate.status).toBe(403);

      const denyEdit = await request(app)
        .put('/api/products/CU-TEST-001')
        .set('Authorization', `Bearer ${ordersStaffToken}`)
        .set('X-CSRF-Token', 'csrf-66666666-6666-6666-6666-666666666666')
        .send({ name: 'Hack' });
      expect(denyEdit.status).toBe(403);

      const denyArchive = await request(app)
        .delete('/api/products/CU-TEST-001')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`)
        .set('X-CSRF-Token', 'csrf-44444444-4444-4444-4444-444444444444');
      expect(denyArchive.status).toBe(403);
    });

    it('blocks staff without overview:view from /api/admin/overview and financial endpoints', async () => {
      const overviewRes = await request(app)
        .get('/api/admin/overview')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`);
      expect(overviewRes.status).toBe(403);
      expect(overviewRes.body.error.code).toBe('FORBIDDEN_PERMISSION');

      const finRes = await request(app)
        .get('/api/admin/financials')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`);
      expect(finRes.status).toBe(403);
      expect(finRes.body.error.code).toBe('FORBIDDEN_ROLE');
    });

    it('requires settings:manage for category tiles while keeping sensitive /settings Owner-only', async () => {
      const validTiles = [
        { to: '/rentals', title: 'Rentals', note: 'N1', img: '/assets/rtw-3.webp', alt: 'A1' },
        { to: '/thrifted-treasure', title: 'Small Finds', note: 'N2', img: '/assets/hero-detail-1.webp', alt: 'A2' },
        { to: '/accessories', title: 'Accessories', note: 'N3', img: '/assets/bag-3.webp', alt: 'A3' },
        { to: '/events', title: 'Social Circle', note: 'N4', img: '/assets/world-social-circle.webp', alt: 'A4' },
      ];

      const deniedTiles = await request(app)
        .put('/api/admin/settings/category-tiles')
        .set('Authorization', `Bearer ${noOverviewStaffToken}`)
        .set('X-CSRF-Token', 'csrf-44444444-4444-4444-4444-444444444444')
        .send({ categoryTiles: validTiles });
      expect(deniedTiles.status).toBe(403);
      expect(deniedTiles.body.error.code).toBe('FORBIDDEN_PERMISSION');

      const allowedTiles = await request(app)
        .put('/api/admin/settings/category-tiles')
        .set('Authorization', `Bearer ${settingsStaffToken}`)
        .set('X-CSRF-Token', settingsStaffCsrf)
        .send({ categoryTiles: validTiles });
      expect(allowedTiles.status).toBe(200);

      const deniedSensitiveSettings = await request(app)
        .put('/api/admin/settings')
        .set('Authorization', `Bearer ${settingsStaffToken}`)
        .set('X-CSRF-Token', settingsStaffCsrf)
        .send({ storeAddress: 'Overwritten' });
      expect(deniedSensitiveSettings.status).toBe(403);
      expect(deniedSensitiveSettings.body.error.code).toBe('FORBIDDEN_ROLE');
    });

    it('completes Owner staff lifecycle: create, edit permissions & revoke session, reset password, prevent privilege escalation, and delete', async () => {
      // 1. Reject invalid arbitrary permissions
      const badPerm = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({
          name: 'Invalid',
          email: 'invalid@circleuponline.com',
          password: 'Password123!',
          role: 'staff',
          permissions: ['superadmin:root'],
        });
      expect(badPerm.status).toBe(400);

      // 2. Owner creates custom staff user
      const createRes = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({
          name: 'Lifecycle Staff',
          email: 'lifecycle@circleuponline.com',
          password: 'InitialPassword123!',
          role: 'staff',
          permissions: ['products:view'],
        })
        .expect(201);

      const createdId = createRes.body.data.id as string;
      const initialSess = issueUserSession(usersDb.get(createdId)!);

      // Initially denied products:edit
      await request(app)
        .put('/api/products/CU-TEST-001')
        .set('Authorization', `Bearer ${initialSess.token}`)
        .set('X-CSRF-Token', initialSess.csrf)
        .send({ name: 'Try Edit' })
        .expect(403);

      // Staff cannot grant themselves additional permissions or create an Owner
      const selfElevate = await request(app)
        .patch(`/api/admin/users/${createdId}`)
        .set('Authorization', `Bearer ${initialSess.token}`)
        .set('X-CSRF-Token', initialSess.csrf)
        .send({ role: 'owner', permissions: ['team:manage'] });
      expect(selfElevate.status).toBe(403);

      const createOwnerAttempt = await request(app)
        .post('/api/admin/users')
        .set('Authorization', `Bearer ${initialSess.token}`)
        .set('X-CSRF-Token', initialSess.csrf)
        .send({ name: 'Rogue', email: 'rogue@circleuponline.com', password: 'Password123!', role: 'owner' });
      expect(createOwnerAttempt.status).toBe(403);

      // 3. Owner edits permissions and resets password -> revokes prior session
      const editRes = await request(app)
        .patch(`/api/admin/users/${createdId}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .send({
          permissions: ['products:view', 'products:create', 'products:edit'],
          password: 'ResetPassword456!',
        })
        .expect(200);
      expect(editRes.body.data.permissions).toEqual(['products:view', 'products:create', 'products:edit']);

      // Old session revoked immediately when permissions/password updated
      await request(app)
        .get('/api/admin/products')
        .set('Authorization', `Bearer ${initialSess.token}`)
        .expect(401);

      // Fresh session reflects newly granted products:edit
      const refreshedSess = issueUserSession(usersDb.get(createdId)!);
      await request(app)
        .put('/api/products/CU-TEST-001')
        .set('Authorization', `Bearer ${refreshedSess.token}`)
        .set('X-CSRF-Token', refreshedSess.csrf)
        .send({ name: 'Authorized Edit' })
        .expect(200);

      // 4. Owner cannot delete owner account, staff cannot delete, Owner deletes staff cleanly
      await request(app)
        .delete(`/api/admin/users/${createdId}`)
        .set('Authorization', `Bearer ${refreshedSess.token}`)
        .set('X-CSRF-Token', refreshedSess.csrf)
        .expect(403);

      const delRes = await request(app)
        .delete(`/api/admin/users/${createdId}`)
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-CSRF-Token', ownerCsrf)
        .expect(200);
      expect(delRes.body.data.deletedId).toBe(createdId);
    });
  });
});
