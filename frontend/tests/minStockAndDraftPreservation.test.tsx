import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminLayout } from '../src/admin/components/AdminLayout';
import { ProductFormPage } from '../src/admin/pages/ProductFormPage';

const { mockShowToast, mockCreateProduct, mockGetProduct, mockUpdateProduct, mockAuthState } = vi.hoisted(() => ({
  mockShowToast: vi.fn(),
  mockCreateProduct: vi.fn(),
  mockGetProduct: vi.fn(),
  mockUpdateProduct: vi.fn(),
  mockAuthState: vi.fn(),
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({ showToast: mockShowToast }),
}));

vi.mock('../src/admin/context/AdminAuthContext', () => ({
  useAdminAuth: () => mockAuthState(),
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: {
    createProduct: mockCreateProduct,
    updateProduct: mockUpdateProduct,
    getProduct: mockGetProduct,
    uploadMedia: vi.fn(),
    deleteMedia: vi.fn().mockResolvedValue(undefined),
  },
}));

function setField(control: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(control, value);
  control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

async function openForm(route = '/admin/products/new') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/admin/products/new" element={<ProductFormPage />} />
          <Route path="/admin/products/:id/edit" element={<ProductFormPage />} />
          <Route path="/admin/products" element={null} />
        </Routes>
      </MemoryRouter>,
    );
  });
  return {
    container,
    close: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const storedProduct = {
  id: 'product-1', serialNumber: 'CU-101', name: 'Fixture Piece', slug: 'fixture-piece', price: 150000,
  category: 'womens-one-piece', condition: 'Brand New', stock: 7, status: 'ACTIVE', sizes: ['M'],
  images: ['/fixture.webp'], variants: [{ id: 'variant-1', size: 'M', label: 'M', stock: 7 }],
};

describe('Flexible product stock, Product Draft Preservation & Session Warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    document.body.innerHTML = '';
    mockCreateProduct.mockResolvedValue({ id: 'new-1' });
    mockUpdateProduct.mockResolvedValue({ id: 'product-1' });
    mockAuthState.mockReturnValue({
      user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: [] },
      isOwner: true,
      hasPermission: () => true,
      sessionExpired: false,
      sessionWarningRemainingMs: null,
      renewSession: vi.fn().mockResolvedValue(true),
      login: vi.fn().mockResolvedValue(undefined),
      logout: vi.fn().mockResolvedValue(undefined),
    });
  });

  it.each([
    ['FW', 'UK 7', 'UK 8', 0],
    ['EX', 'One Size', 'L', 0],
    ['FW', 'UK 7', 'UK 8', 7],
    ['EX', 'One Size', 'L', 7],
  ] as const)('keeps %s size %s and additional size %s synchronized with %i units', async (code, preset, extra, quantity) => {
    const form = await openForm();
    try {
      const total = [...form.container.querySelectorAll('label')]
        .find((label) => label.textContent?.includes('Total Stock'))!.parentElement!.querySelector('input')!;
      const codeSelect = form.container.querySelector('select')!;
      const button = (label: string) =>
        [...form.container.querySelectorAll('button')].find((el) => el.textContent?.trim() === label)!;
      act(() => setField(total, String(quantity)));
      act(() => setField(codeSelect, code));
      expect(total.value).toBe(String(quantity));
      if (code === 'EX') {
        // EX never auto-selects One Size; selecting it manually allocates Total Stock cleanly.
        expect(button(`${preset} ✓`)).toBeUndefined();
        act(() => button(preset).click());
      }
      expect(button(`${preset} ✓`)).toBeDefined();
      act(() => button(extra).click());
      const quantities = () => [...form.container.querySelectorAll('label')]
        .filter((label) => label.textContent?.trim() === 'Stock')
        .map((label) => Number(label.parentElement!.querySelector('input')!.value));
      expect(quantities()).toEqual([quantity, 0]);
      const custom = form.container.querySelector<HTMLInputElement>('input[placeholder^="Custom size"]')!;
      act(() => setField(custom, 'Custom Fit'));
      act(() => button('Add Size').click());
      expect(quantities()).toEqual([quantity, 0, 0]);
      expect(total.value).toBe(String(quantity));
    } finally {
      form.close();
    }
  });

  it.each(['Fresh Find', 'Pre-Loved', 'Handcrafted', 'Rental'] as const)(
    'restores an explicit %s classification change and submits it without replacing stock',
    async (classification) => {
      vi.useFakeTimers();
      const route = '/admin/products/CU-101/edit';
      const key = 'circleup_admin_product_draft:edit:CU-101';
      mockGetProduct.mockResolvedValue({
        ...storedProduct, productType: classification === 'Pre-Loved' ? 'Fresh Find' : 'Pre-Loved',
      });
      let form = await openForm(route);
      try {
        act(() => setField(form.container.querySelector('#product-classification-select')!, classification));
        act(() => vi.advanceTimersByTime(450));
        expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
          productType: classification, productTypeModified: true,
        });
        form.close();
        form = await openForm(route);
        const restore = [...form.container.querySelectorAll('button')].find((el) => el.textContent?.includes('Restore Draft'))!;
        act(() => restore.click());
        expect(form.container.querySelector<HTMLSelectElement>('#product-classification-select')?.value).toBe(classification);
        await act(async () => {
          form.container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        });
        const update = mockUpdateProduct.mock.calls[0]?.[1];
        expect(update).toMatchObject({ productType: classification });
        expect(update).not.toHaveProperty('stock');
        expect(update).not.toHaveProperty('variants');
      } finally {
        form.close();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    ['footwear', 'Insole Length'],
    ['top-bralette', 'Bust'],
    ['item-dimensions', 'Length'],
  ])('preserves %s measurements during unrelated saves and explicitly clears them on request', async (sizeCategory, field) => {
    const route = '/admin/products/CU-101/edit';
    mockGetProduct.mockResolvedValue({
      ...storedProduct, productType: 'Handcrafted', sizeCategory,
      measurements: `${field}: 12`,
      measurementsData: { [field]: '12' },
      variants: [{ ...storedProduct.variants[0], measurements: { [field]: '12' } }],
    });
    const submit = async (container: HTMLDivElement) => {
      await act(async () => {
        container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
    };
    const original = await openForm(route);
    try {
      await submit(original.container);
      const update = mockUpdateProduct.mock.calls[0]?.[1];
      for (const fieldName of ['measurements', 'measurementsData', 'productType', 'stock', 'variants']) {
        expect(update).not.toHaveProperty(fieldName);
      }
    } finally {
      original.close();
    }
    const clear = await openForm(route);
    try {
      act(() => setField(clear.container.querySelector('#product-silhouette-select')!, 'none'));
      await submit(clear.container);
      const update = mockUpdateProduct.mock.calls[1]?.[1];
      expect(update).toMatchObject({ sizeCategory: 'none', measurements: null, measurementsData: {} });
      expect(update).not.toHaveProperty('stock');
      expect(update).not.toHaveProperty('variants');
    } finally {
      clear.close();
    }
  });

  it('allows a New With Tags product to be stocked one unit at a time', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <Routes>
            <Route path="/admin/products/new" element={<ProductFormPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    const findFieldByLabel = <T extends HTMLElement>(labelText: string, selector: string): T => {
      const label = Array.from(container.querySelectorAll('label')).find((l) =>
        l.textContent?.includes(labelText),
      );
      const field = label?.parentElement?.querySelector(selector);
      if (!field) throw new Error(`Missing field for label: ${labelText}`);
      return field as T;
    };

    const nameInput = findFieldByLabel<HTMLInputElement>('Product Name', 'input');
    const priceInput = findFieldByLabel<HTMLInputElement>('Selling Price', 'input');
    const stockInput = findFieldByLabel<HTMLInputElement>('Total Stock', 'input');
    const conditionSelect = findFieldByLabel<HTMLSelectElement>('Condition', 'select');

    act(() => {
      const setVal = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        setter?.call(el, value);
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
      };
      setVal(nameInput, 'Fresh Studio Shirt');
      setVal(priceInput, '1499');
      setVal(stockInput, '1');
      setVal(conditionSelect, 'New With Tags');
    });

    expect(stockInput.value).toBe('1');
    expect(container.textContent).not.toContain('minimum total stock');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('offers Restore Draft when an unsaved draft exists without storing auth tokens', async () => {
    localStorage.setItem(
      'circleup_admin_product_draft:new',
      JSON.stringify({
        savedAt: '2026-11-28T14:00:00.000Z',
        name: 'Saved Radio Draft',
        slug: 'saved-radio-draft',
        autoSlug: false,
        serialNumber: 'CU-EX-099',
        description: 'Restored draft description',
        priceRupees: '2200',
        originalPriceRupees: '',
        compareAtPriceRupees: '',
        stock: '1',
        categoryCode: 'EX',
        sizeCategory: '',
        measurementsData: {},
        category: 'thrifted-treasure',
        subcategory: 'Electronics & Radio',
        condition: 'Vintage Wear',
        gender: 'Unisex',
        badge: '',
        tagsStr: 'thrift',
        featured: false,
        chestPick: false,
        status: 'AVAILABLE',
        selectedSizes: ['One Size'],
        sizeStocks: { 'One Size': 1 },
        variantPrices: {},
        variantMeasurements: {},
        images: [],
      }),
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <Routes>
            <Route path="/admin/products/new" element={<ProductFormPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Unsaved product draft found');
    const restoreBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Restore Draft'),
    );
    expect(restoreBtn).toBeDefined();

    act(() => {
      restoreBtn?.click();
    });

    const nameLabel = Array.from(container.querySelectorAll('label')).find((l) =>
      l.textContent?.includes('Product Name'),
    );
    const nameInput = nameLabel?.parentElement?.querySelector('input') as HTMLInputElement | null;
    expect(nameInput?.value).toBe('Saved Radio Draft');
    expect(container.querySelector<HTMLSelectElement>('#product-classification-select')?.value).toBe('Pre-Loved');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('shows session expiry warning banner with Continue Session and preserves form children when expired', async () => {
    const renewSession = vi.fn().mockResolvedValue(true);
    mockAuthState.mockReturnValue({
      user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: [] },
      isOwner: true,
      hasPermission: () => true,
      sessionExpired: false,
      sessionWarningRemainingMs: 3 * 60 * 1000,
      renewSession,
      login: vi.fn().mockResolvedValue(undefined),
      logout: vi.fn().mockResolvedValue(undefined),
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <AdminLayout>
            <div data-testid="form-sentinel">Unsaved Form Content</div>
          </AdminLayout>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('will expire in about 3 minutes');
    const continueBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Continue Session'),
    );
    await act(async () => {
      continueBtn?.click();
    });
    expect(renewSession).toHaveBeenCalledTimes(1);

    mockAuthState.mockReturnValue({
      user: { id: 'u1', email: 'owner@circleup.in', name: 'Owner', role: 'owner', permissions: [] },
      isOwner: true,
      hasPermission: () => true,
      sessionExpired: true,
      sessionWarningRemainingMs: null,
      renewSession,
      login: vi.fn().mockResolvedValue(undefined),
      logout: vi.fn().mockResolvedValue(undefined),
    });

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <AdminLayout>
            <div data-testid="form-sentinel">Unsaved Form Content</div>
          </AdminLayout>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Session Expired');
    expect(container.textContent).toContain('Unsaved Form Content');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});
