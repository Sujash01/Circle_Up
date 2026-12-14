import type { Request, Response, NextFunction } from 'express';
import { THRIFTED_TREASURE_SUBCATEGORIES } from '@circleup/shared';
import { sendSuccess } from '../utils/apiResponse.js';
import { supabaseCatalogService } from '../services/supabaseCatalog.service.js';

const DEFAULT_CATEGORIES = [
  { slug: 'womens-one-piece', name: "Women's One Piece", subcategories: ['Co-ords', 'Dresses', 'Jumpsuits'] },
  { slug: 'womens-upperwear', name: "Women's Upperwear", subcategories: ['Corsets', 'Tops', 'Knits', 'Blouses'] },
  { slug: 'womens-bottomwear', name: "Women's Bottomwear", subcategories: ['Skirts', 'Trousers', 'Denim'] },
  { slug: 'mens-upperwear', name: "Men's Upperwear (Unisex)", subcategories: ['Varsity', 'Sweatshirts', 'Shirts'] },
  { slug: 'mens-bottomwear', name: "Men's Bottomwear (Unisex)", subcategories: ['Cargo', 'Pants', 'Denim'] },
  { slug: 'accessories', name: 'Accessories', subcategories: ['Handbags', 'Slings', 'Scarves', 'Belts'] },
  { slug: 'footwear', name: 'Footwear', subcategories: ['Sneakers', 'Boots', 'Loafers & Heels', 'Sandals'] },
  { slug: 'jewellery', name: 'Jewellery', subcategories: ['Rings', 'Earrings', 'Necklaces', 'Bracelets'] },
  { slug: 'rentals', name: 'Rentals', subcategories: ['Occasion Co-ords', 'Statement Blazers'] },
  {
    slug: 'thrifted-treasure',
    name: 'Small Finds',
    subcategories: [...THRIFTED_TREASURE_SUBCATEGORIES],
  },
  { slug: 'handcrafted', name: 'Handcrafted', subcategories: ['Artisan Knits', 'Bags'] },
  { slug: 'kurti', name: 'Kurti', subcategories: ['Short Kurti', 'Long Kurti', 'Tunics'] },
  { slug: 'ethnic-wear', name: 'Ethnic Wear', subcategories: ['Saree & Blouse', 'Blouses', 'Dupattas'] },
];

export const categoryController = {
  async listCategories(_req: Request, res: Response, next: NextFunction) {
    try {
      const countMap = await supabaseCatalogService.getCategoryCounts();
      const categoriesWithCounts = DEFAULT_CATEGORIES.map((c) => ({
        ...c,
        itemCount: countMap.get(c.slug) || 0,
      }));

      return sendSuccess(res, categoriesWithCounts);
    } catch (error) {
      next(error);
    }
  },

  async listCollections(_req: Request, res: Response, next: NextFunction) {
    try {
      const collections = [
        {
          id: 'col-rtw',
          slug: 'ready-to-wear',
          title: 'Ready-To-Wear',
          blurb: 'Co-ords, one-pieces and everyday tops, each one thrifted, checked and ready for a second life.',
          categorySlug: 'womens-one-piece',
        },
        {
          id: 'col-bags',
          slug: 'handbags',
          title: 'Handbags Collection',
          blurb: 'Structured satchels, slings and handhelds with plenty of life left in them.',
          categorySlug: 'accessories',
        },
        {
          id: 'col-winter',
          slug: 'winter-collection',
          title: 'Winter Collection',
          blurb: 'Layered knits, cardigan coats and varsity finds for the cold months.',
          categorySlug: 'thrifted-treasure',
        },
      ];
      return sendSuccess(res, collections);
    } catch (error) {
      next(error);
    }
  },
};

