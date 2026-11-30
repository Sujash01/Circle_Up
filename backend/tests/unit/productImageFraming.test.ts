import { describe, expect, it } from 'vitest';
import { productImageSchema } from '@circleup/shared';

describe('product image framing schema', () => {
  it('defaults framing safely and validates uploaded original URLs', () => {
    const image = productImageSchema.parse({
      url: 'https://cdn.example.com/product-800.webp',
      originalUrl: 'https://cdn.example.com/product-original.png',
    });

    expect(image).toMatchObject({ focusX: 50, focusY: 50, zoom: 1 });
    expect(productImageSchema.safeParse({ ...image, focusX: -1 }).success).toBe(false);
    expect(productImageSchema.safeParse({ ...image, zoom: 2.1 }).success).toBe(false);
    expect(productImageSchema.safeParse({ ...image, originalUrl: 'not-a-url' }).success).toBe(false);
  });
});
