/**
 * Locked-in operational defaults per Section 24.4 of CIRCLEUP_SYSTEM_DESIGN.md.
 */
export const STORE_DEFAULTS = {
  CURRENCY: 'INR',
  TIMEZONE: 'Asia/Kolkata',
  ALLOW_GUEST_CHECKOUT: false,
  REQUIRE_EMAIL_VERIFICATION_FOR: {
    CHECKOUT: false,
    RENTALS: true,
    REVIEWS: true,
    COMMUNITY_POSTS: true,
  },
  RENTAL_TURNAROUND_BUFFER_DAYS: 2,
  RESERVATION_EXPIRY_HOURS: 24,
  CHECKOUT_REQUEST_EXPIRY_DAYS: 7,
  DEFAULT_PAGINATION_LIMIT: 20,
  MAX_PAGINATION_LIMIT: 100,
  MAX_USER_ADDRESSES: 10,
  FEATURE_FLAGS: {
    COUPONS_ENABLED: false,
    STAFF_MANAGEMENT_ENABLED: false,
    RAZORPAY_ENABLED: false,
  },
} as const;

// Mirrors the standard delivery rule charged by process_storefront_checkout.
export const CHECKOUT_SHIPPING = {
  freeThresholdPaise: 100_000,
  standardFeePaise: 9_000,
} as const;

export function calculateCheckoutDeliveryFee(discountedSubtotalPaise: number, itemCount: number): number {
  return itemCount === 0 || discountedSubtotalPaise >= CHECKOUT_SHIPPING.freeThresholdPaise
    ? 0
    : CHECKOUT_SHIPPING.standardFeePaise;
}

export const PUBLIC_STOREFRONT_CATEGORY_SLUGS = [
  'womens-upperwear',
  'womens-bottomwear',
  'womens-one-piece',
  'mens-upperwear',
  'mens-bottomwear',
  'kurti',
  'footwear',
  'ethnic-wear',
  'thrifted-treasure',
  'jewellery',
  'accessories',
  'handcrafted',
] as const;

export type PublicStorefrontCategorySlug =
  (typeof PUBLIC_STOREFRONT_CATEGORY_SLUGS)[number];

export const THRIFTED_TREASURE_SUBCATEGORIES = [
  'Books',
  'Toys & Games',
  'Electronics & Gadgets',
  'Home & Decor',
  'Collectibles',
  'Miscellaneous',
  'Toys',
  'Electronics & Radio',
  'Home & Living',
  'One-Off Finds',
  'Other',
] as const;

export const THRIFTED_TREASURE_LEGACY_SUBCATEGORIES = [
  'Toys',
  'Electronics & Radio',
  'Home & Living',
  'One-Off Finds',
  'Other',
  'Retro Toys & Trinkets',
  'Retro Keepsakes',
] as const;

