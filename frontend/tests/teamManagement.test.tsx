import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TeamManagementPage from '../src/admin/pages/TeamManagementPage';
import AdminApp from '../src/admin/AdminApp';
import CollectionsPage from '../src/admin/pages/CollectionsPage';
import { AdminSidebar } from '../src/admin/components/AdminSidebar';
import { ProductsPage } from '../src/admin/pages/ProductsPage';
import { adminApi } from '../src/admin/services/adminApi';
import { AdminToastProvider } from '../src/admin/context/AdminToastContext';
import { AdminAuthProvider } from '../src/admin/context/AdminAuthContext';
import { ALL_ADMIN_PERMISSIONS, getDefaultAdminRoute, type AdminUser, type Product } from '@circleup/shared';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Team Management & Granular Permissions UI', () => {
  let container: HTMLDivElement;
  let root: Root;

  const mockOwnerUser: AdminUser = {
    id: '11111111-1111-1111-1111-111111111111',
    name: 'Owner Admin',
    email: 'owner@circleup.in',
    role: 'owner',
    isActive: true,
    permissions: [],
  };

  const mockStaffUser: AdminUser = {
    id: '22222222-2222-2222-2222-222222222222',
    name: 'Staff Member',
    email: 'staff@circleup.in',
    role: 'staff',
    isActive: true,
    permissions: ['products:view', 'orders:view'],
  };

  const sampleTeamList: AdminUser[] = [
    mockOwnerUser,
    mockStaffUser,
    {
      id: '33333333-3333-3333-3333-333333333333',
      name: 'Catalog Assistant',
      email: 'catalog@circleup.in',
      role: 'staff',
      isActive: false,
      permissions: ['products:view', 'products:create', 'products:edit'],
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  function setInputValue(input: HTMLInputElement, value: string) {
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    nativeSetter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('renders Team Accounts in sidebar for owner, but hides it for staff', async () => {
    // 1. As owner
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: mockOwnerUser,
      csrfToken: 'test-csrf',
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <AdminAuthProvider>
            <AdminSidebar />
          </AdminAuthProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('Team Accounts');

    // Unmount before testing staff
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);

    // 2. As staff
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: mockStaffUser,
      csrfToken: 'test-csrf',
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <AdminAuthProvider>
            <AdminSidebar />
          </AdminAuthProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).not.toContain('Team Accounts');
  });

  it('renders team accounts list with roles and assigned permissions count', async () => {
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: mockOwnerUser,
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getAdminUsers').mockResolvedValue(sampleTeamList);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/team']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <TeamManagementPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).toContain('Team Accounts & Access Control');
    expect(container.textContent).toContain('Owner Admin');
    expect(container.textContent).toContain('Staff Member');
    expect(container.textContent).toContain('Catalog Assistant');
    expect(container.textContent).toContain('Full Access (Owner)');
    expect(container.textContent).toContain('2 of 21 permissions');
    expect(container.textContent).toContain('Deactivated');
  });

  it('opens add team member modal and saves new staff user with granular permissions', async () => {
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: mockOwnerUser,
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getAdminUsers').mockResolvedValue(sampleTeamList);

    const createSpy = vi.spyOn(adminApi, 'createAdminUser').mockResolvedValue({
      id: '44444444-4444-4444-4444-444444444444',
      name: 'New Mod',
      email: 'newmod@circleup.in',
      role: 'staff',
      isActive: true,
      permissions: ['overview:view', 'products:view', 'products:create'],
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/team']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <TeamManagementPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>
      );
    });

    // Click "Add Team Member"
    const addBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Add Team Member')
    );
    expect(addBtn).toBeDefined();

    await act(async () => {
      addBtn?.click();
    });

    expect(container.textContent).toContain('Create New Team Member');

    // Fill form
    const nameInput = container.querySelector('input[placeholder="e.g. Priyanshi Sharma"]') as HTMLInputElement;
    const emailInput = container.querySelector('input[placeholder="name@circleup.com"]') as HTMLInputElement;
    const passwordInput = container.querySelector('input[type="password"]') as HTMLInputElement;

    expect(nameInput).toBeDefined();
    expect(emailInput).toBeDefined();
    expect(passwordInput).toBeDefined();

    await act(async () => {
      setInputValue(nameInput, 'New Mod');
      setInputValue(emailInput, 'newmod@circleup.in');
      setInputValue(passwordInput, 'Password123!');
    });

    // Submit form
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    });

    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New Mod',
        email: 'newmod@circleup.in',
        password: 'Password123!',
        role: 'staff',
      })
    );
  });

  it('ProductsPage hides Add, Edit, Duplicate, and Delete buttons if staff lacks respective permissions', async () => {
    // User with view only
    const viewOnlyStaff: AdminUser = {
      id: '55555555-5555-5555-5555-555555555555',
      name: 'View Only Staff',
      email: 'viewer@circleup.in',
      role: 'staff',
      isActive: true,
      permissions: ['products:view'],
    };

    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: viewOnlyStaff,
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getProducts').mockResolvedValue({
      data: [
        {
          id: 'p-1',
          serialNumber: 'CU-VIEW-01',
          name: 'Vintage Tee',
          slug: 'vintage-tee-cu-view-01',
          price: 99900,
          stock: 1,
          category: 'tops',
          status: 'AVAILABLE',
          images: [],
          sizes: ['M'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as unknown as Product,
      ],
      meta: { total: 1, page: 1, limit: 100, totalPages: 1, hasNext: false },
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <ProductsPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>
      );
    });

    // "Add Thrift Piece" should NOT be rendered
    expect(container.textContent).not.toContain('Add Thrift Piece');

    // "Edit product", "Duplicate as draft copy", "Delete permanently" buttons should NOT be present
    expect(container.querySelector('button[title="Edit product"]')).toBeNull();
    expect(container.querySelector('button[title="Duplicate as draft copy"]')).toBeNull();
    expect(container.querySelector('button[title="Delete permanently"]')).toBeNull();
  });

  it('computes default post-login module route and blocks overview/orders/payments/collections for product-only staff', async () => {
    expect(getDefaultAdminRoute(mockOwnerUser)).toBe('/admin/overview');
    expect(getDefaultAdminRoute({ role: 'staff', permissions: ['overview:view', 'products:view'] })).toBe('/admin/overview');
    expect(getDefaultAdminRoute({ role: 'staff', permissions: ['products:view', 'products:create', 'products:edit'] })).toBe('/admin/products');
    expect(getDefaultAdminRoute({ role: 'staff', permissions: ['orders:view'] })).toBe('/admin/orders');
    expect(getDefaultAdminRoute({ role: 'staff', permissions: ['settings:view'] })).toBe('/admin/collections');
    expect(getDefaultAdminRoute({ role: 'staff', permissions: [] })).toBe('/admin/account');

    const productStaff: AdminUser = {
      id: '77777777-7777-7777-7777-777777777777',
      name: 'Product Staff',
      email: 'prodstaff@circleup.in',
      role: 'staff',
      isActive: true,
      permissions: ['products:view', 'products:create', 'products:edit'],
    };

    vi.spyOn(adminApi, 'getMe').mockResolvedValue({ user: productStaff, csrfToken: 'test-csrf' });
    vi.spyOn(adminApi, 'getProducts').mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 100, totalPages: 1, hasNext: false } });
    const overviewSpy = vi.spyOn(adminApi, 'getOverview');
    const ordersSpy = vi.spyOn(adminApi, 'getOrders');

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/overview']}>
          <AdminApp />
        </MemoryRouter>
      );
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(overviewSpy).not.toHaveBeenCalled();
    expect(ordersSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Product Catalog');
    expect(container.textContent).not.toContain('Overview');
    expect(container.textContent).not.toContain('Collections');
    expect(container.textContent).not.toContain('Payments & Refunds');
    expect(container.textContent).not.toContain('Team Accounts');
    expect(container.textContent).not.toContain('Recent Customer Orders');
  });

  it('preserves all 21 permissions, presets (Catalog Manager without revenue), edit, deactivate, password reset, last login, and delete', async () => {
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({ user: mockOwnerUser, csrfToken: 'test-csrf' });
    vi.spyOn(adminApi, 'getAdminUsers').mockResolvedValue([
      ...sampleTeamList,
      {
        id: '88888888-8888-8888-8888-888888888888',
        name: 'Inventory Helper',
        email: 'helper@circleup.in',
        role: 'staff',
        isActive: true,
        permissions: ['products:view'],
        lastLoginAt: '2026-12-09T10:30:00Z',
      },
    ]);

    const updateSpy = vi.spyOn(adminApi, 'updateAdminUser').mockImplementation(async (id, patch) => ({
      id,
      name: patch.name || 'Inventory Helper',
      email: patch.email || 'helper@circleup.in',
      role: patch.role || 'staff',
      isActive: patch.isActive ?? true,
      permissions: patch.permissions || ['products:view'],
    }));
    const deleteSpy = vi.spyOn(adminApi, 'deleteAdminUser').mockImplementation(async (id) => ({ success: true, deletedId: id }));

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/team']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <TeamManagementPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>
      );
    });

    expect(container.textContent).not.toContain('Never\nNever');

    // Open Edit modal on Inventory Helper
    const editButtons = container.querySelectorAll('button[title="Edit account & permissions"]');
    const helperEditBtn = editButtons[editButtons.length - 1] as HTMLButtonElement;
    await act(async () => {
      helperEditBtn.click();
    });

    // All 21 checkboxes present
    const permCheckboxes = container.querySelectorAll('input[type="checkbox"]:not(#user-active-toggle)');
    expect(permCheckboxes.length).toBe(ALL_ADMIN_PERMISSIONS.length);

    // Click Catalog Manager preset -> sets catalog permissions WITHOUT overview:view
    const catPresetBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Catalog Manager',
    );
    await act(async () => {
      catPresetBtn?.click();
    });
    expect(container.textContent).toContain('Granular Permissions (5 selected)');

    // Reset password in Edit modal and save
    const passwordInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(passwordInput, 'UpdatedPass99!');
    });
    const form = container.querySelector('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    });
    expect(updateSpy).toHaveBeenCalledWith(
      '88888888-8888-8888-8888-888888888888',
      expect.objectContaining({
        password: 'UpdatedPass99!',
        permissions: ['products:view', 'products:create', 'products:edit', 'products:archive', 'products:copy'],
      }),
    );

    // Deactivate account directly via action button
    const deactivateButtons = container.querySelectorAll('button[title="Deactivate account"]');
    const helperDeactivate = deactivateButtons[deactivateButtons.length - 1] as HTMLButtonElement;
    await act(async () => {
      helperDeactivate.click();
    });
    expect(updateSpy).toHaveBeenCalledWith('88888888-8888-8888-8888-888888888888', { isActive: false });

    // Delete account
    const deleteButtons = container.querySelectorAll('button[title="Delete member"]');
    const helperDelete = deleteButtons[deleteButtons.length - 1] as HTMLButtonElement;
    await act(async () => {
      helperDelete.click();
    });
    const confirmDelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Delete Account',
    );
    await act(async () => {
      confirmDelBtn?.click();
    });
    expect(deleteSpy).toHaveBeenCalledWith('88888888-8888-8888-8888-888888888888');
  });

  it('keeps CollectionsPage read-only for settings:view staff without settings:manage', async () => {
    vi.spyOn(adminApi, 'getMe').mockResolvedValue({
      user: {
        id: '99999999-9999-9999-9999-999999999999',
        name: 'View Settings Staff',
        email: 'settingsview@circleup.in',
        role: 'staff',
        isActive: true,
        permissions: ['settings:view'],
      },
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getSettings').mockResolvedValue({
      categoryTiles: [
        { to: '/rentals', title: 'Rentals', note: 'N1', img: '/assets/rtw-3.webp', alt: 'A1' },
        { to: '/thrifted-treasure', title: 'Small Finds', note: 'N2', img: '/assets/hero-detail-1.webp', alt: 'A2' },
        { to: '/accessories', title: 'Accessories', note: 'N3', img: '/assets/bag-3.webp', alt: 'A3' },
        { to: '/events', title: 'Social Circle', note: 'N4', img: '/assets/world-social-circle.webp', alt: 'A4' },
      ],
    } as Awaited<ReturnType<typeof adminApi.getSettings>>);

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/collections']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <CollectionsPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Manage Site Settings permission is required');
    expect(container.textContent).not.toContain('Save All Tiles');
    expect(container.textContent).not.toContain('Chest Picks');
  });

  it('ProductsPage hides bulk Archive button without products:archive and shows it when permitted', async () => {
    const sampleProductsPayload = {
      data: [
        {
          id: 'p-bulk-1',
          serialNumber: 'CU-BULK-01',
          name: 'Vintage Denim Jacket',
          slug: 'vintage-denim-jacket-cu-bulk-01',
          price: 199900,
          stock: 1,
          category: 'tops',
          status: 'AVAILABLE',
          images: [],
          sizes: ['M'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        } as unknown as Product,
      ],
      meta: { total: 1, page: 1, limit: 100, totalPages: 1, hasNext: false },
    };

    // Case 1: products:edit WITHOUT products:archive -> Publish/Unpublish visible, Archive hidden
    vi.spyOn(adminApi, 'getMe').mockResolvedValueOnce({
      user: {
        id: '99999999-9999-9999-9999-999999999991',
        name: 'Edit Only Staff',
        email: 'editonly@circleup.in',
        role: 'staff',
        isActive: true,
        permissions: ['products:view', 'products:edit'],
      },
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getProducts').mockResolvedValueOnce(sampleProductsPayload);

    await act(async () => {
      root.render(
        <MemoryRouter key="edit-only" initialEntries={['/admin/products']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <ProductsPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>,
      );
    });

    const selectRowBtn = container.querySelector('button[aria-label="Select Vintage Denim Jacket"]') as HTMLButtonElement;
    expect(selectRowBtn).toBeTruthy();
    await act(async () => {
      selectRowBtn.click();
    });

    const toolbarButtonsEditOnly = Array.from(container.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(toolbarButtonsEditOnly).toContain('Publish');
    expect(toolbarButtonsEditOnly).toContain('Unpublish');
    expect(toolbarButtonsEditOnly).not.toContain('Archive');
    expect(container.querySelector('button[title="Delete permanently"]')).toBeNull();

    // Case 2: products:archive WITHOUT products:edit -> Archive visible, Publish/Unpublish hidden
    vi.spyOn(adminApi, 'getMe').mockResolvedValueOnce({
      user: {
        id: '99999999-9999-9999-9999-999999999992',
        name: 'Archive Only Staff',
        email: 'archiveonly@circleup.in',
        role: 'staff',
        isActive: true,
        permissions: ['products:view', 'products:archive'],
      },
      csrfToken: 'test-csrf',
    });
    vi.spyOn(adminApi, 'getProducts').mockResolvedValueOnce(sampleProductsPayload);

    await act(async () => {
      root.render(
        <MemoryRouter key="archive-only" initialEntries={['/admin/products']}>
          <AdminToastProvider>
            <AdminAuthProvider>
              <ProductsPage />
            </AdminAuthProvider>
          </AdminToastProvider>
        </MemoryRouter>,
      );
    });

    const selectRowBtnArchive = container.querySelector('button[aria-label="Select Vintage Denim Jacket"]') as HTMLButtonElement;
    expect(selectRowBtnArchive).toBeTruthy();
    await act(async () => {
      selectRowBtnArchive.click();
    });

    const toolbarButtonsArchiveOnly = Array.from(container.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(toolbarButtonsArchiveOnly).toContain('Archive');
    expect(toolbarButtonsArchiveOnly).not.toContain('Publish');
    expect(toolbarButtonsArchiveOnly).not.toContain('Unpublish');
    expect(container.querySelector('button[title="Delete permanently"]')).toBeNull();
  });
});
