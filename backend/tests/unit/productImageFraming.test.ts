import { describe, expect, it } from 'vitest';
import { alignProductImageDetails, productImageFramingSchema, productImageSchema } from '@circleup/shared';

describe('product image framing schema', () => {
  it('keeps legacy framing unset and validates explicitly supplied fields and original URLs', () => {
    const image = productImageSchema.parse({
      url: 'https://cdn.example.com/product-800.webp',
      originalUrl: 'https://cdn.example.com/product-original.png',
    });

    expect(productImageFramingSchema.safeParse(image).success).toBe(false);
    expect(productImageFramingSchema.safeParse({ focusX: 50, focusY: 50, zoom: 1 }).success).toBe(true);
    expect(productImageSchema.safeParse({ ...image, focusX: -1 }).success).toBe(false);
    expect(productImageSchema.safeParse({ ...image, zoom: 2.1 }).success).toBe(false);
    expect(productImageSchema.safeParse({ ...image, originalUrl: 'not-a-url' }).success).toBe(false);
  });

  it('keeps metadata attached to the referenced image and calculates cover and order from the image list', () => {
    const first = { url: '/first.webp', originalUrl: 'https://cdn.example.com/first.png', focusX: 4, focusY: 25, zoom: 1.4 };
    const second = { url: '/second.webp', originalUrl: 'https://cdn.example.com/second.png', width: 800, height: 1000 };
    expect(alignProductImageDetails([second.url, '/replacement.webp'], [first, second])).toEqual([
      expect.objectContaining({ ...second, isCover: true, order: 0 }),
    ]);
  });
});
