export interface IProductItem {
  id?: string;
  serialNumber: string;
  name: string;
  slug: string;
  description: string;
  price: number;
  originalPrice?: number;
  stock: number;
  images: string[];
  sizes: string[];
  category: string;
  categories?: string[];
  categoryLabel?: string;
  subcategory?: string;
  productType?: 'Pre-Loved' | 'Fresh Find' | 'Handcrafted' | 'Rental';
  condition?: 'Brand New' | 'New With Tags' | 'New Without Tags' | 'Mint' | 'Gently Used' | 'Vintage Wear' | 'Minor Defects' | 'Artisan Made';
  gender?: 'Women' | 'Men' | 'Unisex';
  measurements?: string;
  makerNote?: string;
  tags?: string[];
  featured?: boolean;
  isNewArrival?: boolean;
  status?: 'ACTIVE' | 'SOLD_OUT' | 'DRAFT' | 'ARCHIVED';
  variants?: Array<{
    id: string;
    label: string;
    size: string;
    stock: number;
    priceOverride?: number;
  }>;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProductListQuery {
  category?: string;
  subcategory?: string;
  condition?: string;
  gender?: string;
  size?: string;
  minPrice?: number;
  maxPrice?: number;
  inStockOnly?: boolean;
  newArrivalsOnly?: boolean;
  featuredOnly?: boolean;
  search?: string;
  sort?: 'newest' | 'price-asc' | 'price-desc';
  status?: string;
  page?: number;
  limit?: number;
}

