import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapRawProductToStorefront, productService } from '../src/services/productService';
import { getCartItemSerialNumber } from '../src/services/cartService';

describe('new product checkout identity', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uses the persisted serial number for synthesized variant IDs sent to checkout', () => {
    const product = mapRawProductToStorefront({
      id: 'f097bd71-2c9c-4a30-bbb2-c8817ccb2481', serial_number: 'TCE-01010101',
      name: 'Test product', slug: 'test-product', price: 24000, stock: 1,
      sizes: ['Standard'], variants: [], status: 'AVAILABLE', images: [],
    });
    expect(product.serialNumber).toBe('TCE-01010101');
    expect(product.variants[0]?.id).toBe('TCE-01010101-0-standard');
    // The RPC's fallback ownership check uses this exact serial/index/size key.
  });

  it('prefers the current catalog serial over a stale persisted cart serial', () => {
    vi.spyOn(productService, 'getProductById').mockReturnValue({
      id: 'product-uuid', serialNumber: 'TCE-01010101',
    } as never);
    expect(getCartItemSerialNumber({
      key: 'product-uuid::variant', productId: 'product-uuid', serialNumber: 'OLD-0001',
      slug: 'test-product', name: 'Test product', image: '', size: 'Standard',
      variantLabel: 'Standard', unitPrice: 24000, quantity: 1, maxStock: 1,
    })).toBe('TCE-01010101');
  });
});
