import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  createProduct: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../src/admin/services/adminApi', () => ({
  adminApi: {
    createProduct: mocks.createProduct,
    getProduct: vi.fn(),
    updateProduct: vi.fn(),
    uploadMedia: vi.fn(),
    deleteMedia: vi.fn(),
  },
}));

vi.mock('../src/admin/context/AdminToastContext', () => ({
  useAdminToast: () => ({
    showToast: mocks.showToast,
  }),
}));

import { ProductFormPage } from '../src/admin/pages/ProductFormPage';

describe('Phase 5 Client Requirements (CRM ProductFormPage)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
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

  it('exposes Footwear, Jewellery, Brand New, Minor Defects, multi-category checkboxes, and optional defect description', async () => {
    mocks.createProduct.mockResolvedValue({ id: 'new-1', name: 'Test Shirt' });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/admin/products/new']}>
          <Routes>
            <Route path="/admin/products/new" element={<ProductFormPage />} />
            <Route path="/admin/products" element={<div>Products List</div>} />
          </Routes>
        </MemoryRouter>,
      );
    });

    expect(container.textContent).toContain('Footwear');
    expect(container.textContent).toContain('Jewellery');
    expect(container.textContent).toContain('Brand New');
    expect(container.textContent).toContain('Minor Defects (Minor Imperfections)');

    // Optional defect description should only appear when Minor Defects is selected
    expect(container.textContent).not.toContain('Defect Description (Optional)');

    const conditionSelect = Array.from(container.querySelectorAll('select')).find((sel) =>
      Array.from(sel.options).some((opt) => opt.value === 'Minor Defects'),
    ) as HTMLSelectElement;
    expect(conditionSelect).toBeTruthy();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(conditionSelect, 'Minor Defects');
      conditionSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(container.textContent).toContain('Defect Description (Optional)');

    const defectInput = container.querySelector(
      'input[placeholder*="Small faint mark"]',
    ) as HTMLInputElement;
    expect(defectInput).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(defectInput, 'Small faint mark near cuff');
      defectInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Verify Men's Upperwear and Women's Upperwear multi-category checkboxes exist
    expect(container.textContent).toContain("Men's Upperwear (Unisex)");
    expect(container.textContent).toContain("Women's Upperwear");
  });
});
