import { ServiceUnavailableError } from '../errors/AppError.js';
import { getSupabaseAdminClient, isSupabaseConfigured } from './supabase.service.js';
import { isBrandNewLowStock, LOW_STOCK_THRESHOLD } from '@circleup/shared';

export interface OverviewMetrics {
  liveProductsCount: number;
  lowStockCount: number;
  activeOrdersCount: number;
  totalRevenuePaise: number;
  totalOrdersCount: number;
}

function isLowStockRow(product: {
  product_type?: string | null;
  condition?: string | null;
  status?: string | null;
  category?: string | null;
  categories?: string[] | null;
  stock: number;
}): boolean {
  return isBrandNewLowStock({ ...product, productType: product.product_type });
}

export const adminOverviewService = {
  async getMetrics(): Promise<OverviewMetrics> {
    if (!isSupabaseConfigured()) {
      throw new ServiceUnavailableError('Database is unavailable.', 'DATABASE_UNAVAILABLE');
    }

    const client = getSupabaseAdminClient();
    const [financialRpcResult, overviewRpcResult] = await Promise.allSettled([
      Promise.resolve().then(() =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (client as any).rpc('admin_get_financial_overview_metrics'),
      ),
      Promise.resolve().then(() =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (client as any).rpc('admin_get_overview_metrics'),
      ),
    ]);

    let totalRevenuePaise: number;
    try {
      // Revenue comes only from resolved CAPTURED ledger entries less settled refunds.
      // Order payment_status and order value are not payment evidence.
      const financialRes = financialRpcResult.status === 'fulfilled' ? financialRpcResult.value : null;
      const revenue = Number(financialRes?.data?.totalRevenuePaise);
      if (financialRpcResult.status === 'rejected' || financialRes?.error || !Number.isSafeInteger(revenue) || revenue < 0) {
        throw new Error('Ledger revenue RPC did not return a valid total.');
      }
      totalRevenuePaise = revenue;
    } catch {
      throw new ServiceUnavailableError(
        'Revenue metrics require the verified payment and refund ledger. Apply the reviewed financial SQL patch before enabling this dashboard.',
        'FINANCIAL_LEDGER_UNAVAILABLE',
      );
    }

    // Prefer the server-side aggregates.
    const rpcRes = overviewRpcResult.status === 'fulfilled' ? overviewRpcResult.value : null;
    if (!rpcRes?.error && rpcRes?.data && typeof rpcRes.data === 'object') {
      return {
        liveProductsCount: Number(rpcRes.data.liveProductsCount || 0),
        lowStockCount: Number(rpcRes.data.lowStockCount || 0),
        activeOrdersCount: Number(rpcRes.data.activeOrdersCount || 0),
        totalRevenuePaise,
        totalOrdersCount: Number(rpcRes.data.totalOrdersCount || 0),
      };
    }

    // 2. Fallback: use targeted count/filtered queries when supported; minimal select fallback for unit mocks
    try {
      const probe = client.from('products').select('id', { count: 'exact', head: true }) as unknown as {
        in?: unknown;
      };
      if (typeof probe?.in === 'function') {
        const [liveRes, lowStockRes, activeOrderRes, totalOrderRes] = await Promise.all([
          client.from('products').select('id', { count: 'exact', head: true }).in('status', ['PUBLISHED', 'ACTIVE']),
          client.from('products').select('status, stock, product_type, condition, category, categories')
            .gt('stock', 0).lte('stock', LOW_STOCK_THRESHOLD),
          client.from('orders').select('id', { count: 'exact', head: true }).eq('payment_status', 'PAID').eq('order_requires_review', false).in('status', ['CONFIRMED', 'PACKED', 'PROCESSING']),
          client.from('orders').select('id', { count: 'exact', head: true }).eq('payment_status', 'PAID').eq('order_requires_review', false).in('status', ['CONFIRMED', 'PACKED', 'PROCESSING', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']),
        ]);

        if (liveRes.error || lowStockRes.error || activeOrderRes.error || totalOrderRes.error) {
          throw new ServiceUnavailableError('Failed to retrieve overview metrics from database.', 'DATABASE_UNAVAILABLE');
        }

        const lowStockCount = (Array.isArray(lowStockRes.data) ? lowStockRes.data : []).filter(isLowStockRow).length;

        return {
          liveProductsCount: Number(liveRes.count || 0),
          lowStockCount,
          activeOrdersCount: Number(activeOrderRes.count || 0),
          totalRevenuePaise,
          totalOrdersCount: Number(totalOrderRes.count || 0),
        };
      }

      const [prodRes, orderRes] = await Promise.all([
        client.from('products').select('status, stock, product_type, condition, category, categories'),
        client.from('orders').select('status, payment_status, order_requires_review'),
      ]);

      if (prodRes.error || orderRes.error) {
        throw new ServiceUnavailableError('Failed to retrieve overview metrics from database.', 'DATABASE_UNAVAILABLE');
      }

      const products = Array.isArray(prodRes.data) ? prodRes.data : [];
      const orders = (Array.isArray(orderRes.data) ? orderRes.data : []).filter((row) => row.payment_status === 'PAID' && !row.order_requires_review && !['PENDING', 'CANCELLED', 'REFUNDED', 'RETURNED'].includes(row.status));

      const liveProductsCount = products.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (p: any) => p.status === 'PUBLISHED' || p.status === 'ACTIVE',
      ).length;

      const lowStockCount = products.filter(isLowStockRow).length;

      const activeOrdersCount = orders.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (o: any) => ['CONFIRMED', 'PROCESSING', 'PACKED'].includes(o.status),
      ).length;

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
