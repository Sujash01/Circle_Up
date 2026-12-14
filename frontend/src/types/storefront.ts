/**
 * Frontend storefront domain types structured for straightforward future API integration.
 */

import type { ProductImage, ProductMeasurements, RentalDateRange } from '@circleup/shared';

export type ProductCategorySlug =
  | 'womens-upperwear'
  | 'womens-bottomwear'
  | 'womens-one-piece'
  | 'mens-upperwear'
  | 'mens-bottomwear'
  | 'kurti'
  | 'footwear'
  | 'ethnic-wear'
  | 'thrifted-treasure'
  | 'jewellery'
  | 'accessories'
  | 'handcrafted';

export type ProductCondition =
  | 'Brand New'
  | 'New With Tags'
  | 'New Without Tags'
  | 'Mint'
  | 'Gently Used'
  | 'Vintage Wear'
  | 'Minor Defects'
  | 'Artisan Made';

export type GenderTag = 'Women' | 'Men' | 'Unisex';

export interface ProductVariant {
  id: string;
  label: string;
  size: string;
  color?: string;
  stock: number;
  priceOverride?: number;
  measurements?: ProductMeasurements;
}

export interface Product {
  id: string;
  serialNumber?: string;
  categoryCode?: string;
  sizeCategory?: string;
  measurementsData?: Record<string, string>;
  name: string;
  slug: string;
  description: string;
  price: number;
  originalPrice?: number;
  compareAtPrice?: number;
  images: string[];
  imageDetails?: ProductImage[];
  category: ProductCategorySlug;
  categories?: ProductCategorySlug[];
  categoryLabel: string;
  subcategory: string;
  productType: 'Pre-Loved' | 'Fresh Find' | 'Handcrafted' | 'Rental';
  condition: ProductCondition;
  gender: GenderTag;
  sizes: string[];
  variants: ProductVariant[];
  stock: number;
  tags: string[];
  badge?: string;
  featured: boolean;
  chestPick?: boolean;
  isNewArrival: boolean;
  availability: 'In Stock' | 'Low Stock' | 'Sold Out';
  status?: string;
  makerNote?: string;
  measurements?: string;
  createdAt: string;
}

export interface CategoryMeta {
  slug: ProductCategorySlug;
  title: string;
  subtitle: string;
  subcategories: string[];
  supportsGenderFilter?: boolean;
}

export interface RentalProduct {
  id: string;
  name: string;
  slug: string;
  description: string;
  images: string[];
  categoryLabel: string;
  condition: ProductCondition;
  sizes: string[];
  dailyRate: number;
  durationRates?: Partial<Record<3 | 7 | 14, number>>;
  securityDeposit: number;
  minDays: number;
  maxDays: number;
  unavailableDates: string[]; // YYYY-MM-DD
  unavailableRanges?: RentalDateRange[];
  terms: string[];
  availabilityLabel: 'Available' | 'Limited Dates';
  isAvailable?: boolean;
  categoryCode?: string;
  serialNumber?: string;
  measurements?: string;
  measurementsData?: Record<string, string>;
}

export interface SimulatedRentalRequest {
  id: string;
  rentalProductId: string;
  rentalProductName: string;
  size: string;
  startDate: string;
  endDate: string;
  durationDays: number;
  estimatedRentalFee: number;
  securityDeposit: number;
  estimatedTotal: number;
  customerName: string;
  customerPhone: string;
  notes?: string;
  createdAt: string;
}

export interface CartItem {
  key: string; // `${productId}::${variantId}`
  productId: string;
  serialNumber?: string;
  slug: string;
  name: string;
  image: string;
  size: string;
  variantLabel: string;
  unitPrice: number;
  quantity: number;
  maxStock: number;
}

export interface CartState {
  cartId: string;
  items: CartItem[];
  promoCode?: string;
}

export interface ReviewItem {
  id: string;
  displayName: string;
  rating: number;
  title: string;
  comment: string;
  productSlug?: string;
  productName?: string;
  createdAt: string;
  isLocalSubmission?: boolean;
}

export interface EventItem {
  id: string;
  title: string;
  description: string;
  fullDetails: string;
  date: string;
  time: string;
  location: string;
  image: string;
  photoUrls?: string[];
  spotsLabel: string;
  highlights: string[];
}

export interface EventRegistration {
  id: string;
  eventId: string;
  eventTitle: string;
  name: string;
  email: string;
  phone: string;
  notes?: string;
  createdAt: string;
}

export interface CommunitySubmission {
  id: string;
  displayName: string;
  handle: string;
  caption: string;
  image: string;
  taggedPiece?: string;
  createdAt: string;
  isLocalSubmission?: boolean;
}

export interface ContactSubmission {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  createdAt: string;
}

