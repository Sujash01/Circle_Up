import { ServiceUnavailableError } from '../errors/AppError.js';
import { getSupabaseAdminClient, isSupabaseConfigured } from './supabase.service.js';

export interface OverviewMetrics {
  liveProductsCount: number;
  lowStockCount: number;
  activeOrdersCount: number;
  totalRevenuePaise: number;
  totalOrdersCount: number;
}

function isNewInventoryProduct(product: {
  product_type?: string | null;
  condition?: string | null;
}): boolean {
  return product.product_type === 'Fresh Find' || product.condition === 'New With Tags';
}

export const adminOverviewService = {
  async getMetrics(): Promise<OverviewMetrics> {
    if (!isSupabaseConfigured()) {
      throw new ServiceUnavailableError('Database is unavailable.', 'DATABASE_UNAVAILABLE');
    }

    const client = getSupabaseAdminClient();

    // 1. Prefer server-side RPC if available (Resolves P1-6; lowStockCount already excludes pre-loved items per 20261215 migration)
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rpcRes = await (client as any).rpc('admin_get_overview_metrics');
      if (!rpcRes?.error && rpcRes?.data && typeof rpcRes.data === 'object') {
        return {
          liveProductsCount: Number(rpcRes.data.liveProductsCount || 0),
          lowStockCount: Number(rpcRes.data.lowStockCount || 0),
          activeOrdersCount: Number(rpcRes.data.activeOrdersCount || 0),
          totalRevenuePaise: Number(rpcRes.data.totalRevenuePaise || 0),
          totalOrdersCount: Number(rpcRes.data.totalOrdersCount || 0),
        };
      }
    } catch {
      // Fall through to query aggregates
    }

    // 2. Fallback: use targeted count/filtered queries when supported; minimal select fallback for unit mocks
    try {
      const probe = client.from('products').select('id', { count: 'exact', head: true }) as unknown as {
        in?: unknown;
      };
      if (typeof probe?.in === 'function') {
        const [liveRes, lowStockRes, activeOrderRes, totalOrderRes, paidOrdersRes] = await Promise.all([
          client.from('products').select('id', { count: 'exact', head: true }).in('status', ['PUBLISHED', 'ACTIVE']),
          client.from('products').select('status, stock, product_type, condition').gt('stock', 0).lte('stock', 2),
          client.from('orders').select('id', { count: 'exact', head: true }).in('status', ['PENDING', 'CONFIRMED']),
          client.from('orders').select('id', { count: 'exact', head: true }),
          client.from('orders').select('status, payment_status, total_amount').eq('payment_status', 'PAID'),
        ]);

        if (liveRes.error || lowStockRes.error || activeOrderRes.error || totalOrderRes.error || paidOrdersRes.error) {
          throw new ServiceUnavailableError('Failed to retrieve overview metrics from database.', 'DATABASE_UNAVAILABLE');
        }

        const lowStockCount = (Array.isArray(lowStockRes.data) ? lowStockRes.data : []).filter(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (p: any) => p.status !== 'ARCHIVED' && p.status !== 'DRAFT' && isNewInventoryProduct(p),
        ).length;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const totalRevenuePaise = (Array.isArray(paidOrdersRes.data) ? paidOrdersRes.data : []).reduce((sum: number, o: any) => {
          const isCancelledOrRefunded = o.status === 'CANCELLED' || o.status === 'REFUNDED' || o.payment_status === 'REFUNDED';
          return !isCancelledOrRefunded ? sum + Number(o.total_amount || 0) : sum;
        }, 0);

        return {
          liveProductsCount: Number(liveRes.count || 0),
          lowStockCount,
          activeOrdersCount: Number(activeOrderRes.count || 0),
          totalRevenuePaise,
          totalOrdersCount: Number(totalOrderRes.count || 0),
        };
      }

      const [prodRes, orderRes] = await Promise.all([
        client.from('products').select('status, stock, product_type, condition'),
        client.from('orders').select('status, payment_status, total_amount'),
      ]);

      if (prodRes.error || orderRes.error) {
        throw new ServiceUnavailableError('Failed to retrieve overview metrics from database.', 'DATABASE_UNAVAILABLE');
      }

      const products = Array.isArray(prodRes.data) ? prodRes.data : [];
      const orders = Array.isArray(orderRes.data) ? orderRes.data : [];

      const liveProductsCount = products.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (p: any) => p.status === 'PUBLISHED' || p.status === 'ACTIVE',
      ).length;

      const lowStockCount = products.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (p: any) =>
          p.stock > 0 &&
          p.stock <= 2 &&
          p.status !== 'ARCHIVED' &&
          p.status !== 'DRAFT' &&
          isNewInventoryProduct(p),
      ).length;

      const activeOrdersCount = orders.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (o: any) => o.status === 'PENDING' || o.status === 'CONFIRMED',
      ).length;

      // Realized paid revenue only (excluding unpaid COD, cancelled, and refunded orders)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const totalRevenuePaise = orders.reduce((sum: number, o: any) => {
        const isPaid = o.payment_status === 'PAID';
        const isCancelledOrRefunded =
          o.status === 'CANCELLED' || o.status === 'REFUNDED' || o.payment_status === 'REFUNDED';
        return isPaid && !isCancelledOrRefunded ? sum + Number(o.total_amount || 0) : sum;
      }, 0);

      return {
        liveProductsCount,
        lowStockCount,
        activeOrdersCount,
        totalRevenuePaise,
        totalOrdersCount: orders.length,
      };
    } catch (err) {
      if (err instanceof ServiceUnavailableError) throw err;
      throw new ServiceUnavailableError('Failed to calculate overview metrics.', 'DATABASE_UNAVAILABLE');
    }
  },
};
