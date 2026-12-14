import { useEffect, useState, useMemo, useCallback, useRef, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { adminApi } from '../services/adminApi';
import { dropApi } from '../services/dropApi';
import { useAdminAuth } from '../context/AdminAuthContext';
import { useAdminToast } from '../context/AdminToastContext';
import { AdminTableSkeleton } from '../components/AdminSkeleton';
import { WheelSafeNumberInput } from '../components/WheelSafeNumberInput';
import { CATEGORIES } from '@/data/categories';
import { cn } from '@/lib/utils';
import {
  formatPrice,
  isBrandNewLowStock,
  type Product,
  type AdminCatalogProduct,
  INVENTORY_STATUSES,
  type InventoryStatusCode,
  extractCategoryCodeFromSerial,
} from '@circleup/shared';
import {
  Plus,
  Search,
  Filter,
  Copy,
  Edit2,
  Trash2,
  RefreshCw,
  Archive,
  Eye,
  CheckSquare,
  Square,
  AlertOctagon,
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
} from 'lucide-react';

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
const SCROLL_STORAGE_PREFIX = 'circleup_admin_products_scroll:';
const RETURN_SEARCH_KEY = 'circleup_admin_products_return_search';

function parsePositiveInt(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

export function ProductsPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission } = useAdminAuth();
  const { showToast } = useAdminToast();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const page = parsePositiveInt(searchParams.get('page'), 1);
  const rawLimit = parsePositiveInt(searchParams.get('limit'), 25);
  const limit = PAGE_SIZE_OPTIONS.includes(rawLimit as (typeof PAGE_SIZE_OPTIONS)[number]) ? rawLimit : 25;
  const urlSearch = searchParams.get('q') ?? '';
  const statusFilter = searchParams.get('status') || 'ALL';
  const categoryFilter = searchParams.get('category') || 'ALL';
  const sortOrder = (searchParams.get('sort') || 'newest') as
    | 'newest'
    | 'oldest'
    | 'price-asc'
    | 'price-desc'
    | 'stock-asc'
    | 'stock-desc'
    | 'name-asc';

  const [products, setProducts] = useState<AdminCatalogProduct[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState(urlSearch);
  const [pageInput, setPageInput] = useState(String(page));
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [permanentDeleteTarget, setPermanentDeleteTarget] = useState<Product | null>(null);
  const [releasingProductId, setReleasingProductId] = useState<string>();
  const [updatingStatusIds, setUpdatingStatusIds] = useState<Record<string, boolean>>({});
  const fetchRequestRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);
  const restoredScrollKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setSearch(urlSearch);
  }, [urlSearch]);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  const updateListingParams = useCallback(
    (
      updater: (next: URLSearchParams) => void,
      options: { replace?: boolean } = {},
    ) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          updater(next);
          return next;
        },
        options,
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (search === urlSearch) return;
    const timer = setTimeout(() => {
      updateListingParams(
        (next) => {
          if (search.trim()) next.set('q', search.trim());
          else next.delete('q');
          next.set('page', '1');
        },
        { replace: true },
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [search, urlSearch, updateListingParams]);

  const loadProducts = useCallback(async (isInitial = false) => {
    const requestId = ++fetchRequestRef.current;
    try {
      setLoadError(null);
      if (isInitial || !hasLoadedOnceRef.current) {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }
      const res = await adminApi.getProducts({
        page,
        limit,
        search: urlSearch.trim() || undefined,
        category: categoryFilter !== 'ALL' ? categoryFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        sort: sortOrder,
        includeArchived: statusFilter === 'ARCHIVED',
        includeDeleted: false,
      });
      if (requestId !== fetchRequestRef.current) return;
      hasLoadedOnceRef.current = true;
      const nextTotal = res.meta?.total ?? (res.data?.length || 0);
      const nextTotalPages = Math.max(res.meta?.totalPages || Math.ceil(nextTotal / limit) || 1, 1);
      if (page > nextTotalPages) {
        updateListingParams(
          (next) => {
            next.set('page', String(nextTotalPages));
          },
          { replace: true },
        );
        return;
      }
      setProducts(res.data || []);
      setTotal(nextTotal);
      setTotalPages(nextTotalPages);
    } catch (err: unknown) {
      if (requestId !== fetchRequestRef.current) return;
      const msg = err instanceof Error ? err.message : 'Failed to load products.';
      setLoadError(msg);
      showToastRef.current(msg, 'error');
    } finally {
      if (requestId === fetchRequestRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [page, limit, urlSearch, categoryFilter, statusFilter, sortOrder, updateListingParams]);

  useEffect(() => {
    void loadProducts(!hasLoadedOnceRef.current);
  }, [loadProducts]);

  // Restore exact scroll position once list has rendered for the current query string
  useEffect(() => {
    if (isLoading || products.length === 0) return;
    const scrollKey = `${SCROLL_STORAGE_PREFIX}${location.search}`;
    if (restoredScrollKeyRef.current === scrollKey) return;
    restoredScrollKeyRef.current = scrollKey;
    try {
      const saved = window.sessionStorage.getItem(scrollKey);
      if (saved !== null) {
        window.sessionStorage.removeItem(scrollKey);
        const y = Number(saved);
        if (Number.isFinite(y) && y > 0) {
          window.requestAnimationFrame(() => {
            window.scrollTo({ top: y, behavior: 'instant' });
          });
        }
      }
    } catch {
      // ignore storage failures
    }
  }, [isLoading, products.length, location.search]);

  const goToPage = (targetPage: number) => {
    const clamped = Math.min(Math.max(1, targetPage), totalPages);
    setSelectedIds([]);
    setPageInput(String(clamped));
    if (clamped === page) return;
    updateListingParams((next) => {
      next.set('page', String(clamped));
    });
  };

  const handleDirectPageJump = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Number.parseInt(pageInput, 10);
    if (!Number.isFinite(parsed)) {
      setPageInput(String(page));
      return;
    }
    goToPage(parsed);
  };

  const handleNavigateToEdit = (productKey: string) => {
    try {
      window.sessionStorage.setItem(`${SCROLL_STORAGE_PREFIX}${location.search}`, String(window.scrollY));
      window.sessionStorage.setItem(RETURN_SEARCH_KEY, location.search);
    } catch {
      // ignore storage errors
    }
    navigate(`/admin/products/${encodeURIComponent(productKey)}/edit`, {
      state: { returnSearch: location.search },
    });
  };

  const filteredProducts = products;
  const rowIdentifier = (p: AdminCatalogProduct | Product) => p.id || '';

  const toggleSelectAll = () => {
    if (selectedIds.length === filteredProducts.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredProducts.map(rowIdentifier).filter(Boolean));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleStatusChange = async (product: AdminCatalogProduct, nextStatus: string) => {
    const targetId = rowIdentifier(product);
    if (!targetId || updatingStatusIds[targetId] || product.status === nextStatus) return;

    setUpdatingStatusIds((prev) => ({ ...prev, [targetId]: true }));
    try {
      const updated = await adminApi.updateProductStatus(targetId, nextStatus);
      setProducts((prev) =>
        prev.map((item) =>
          rowIdentifier(item) === targetId ? { ...item, ...updated, dropStaged: item.dropStaged } : item,
        ),
      );
      showToast(`Status updated to ${INVENTORY_STATUSES[nextStatus as InventoryStatusCode]?.label || nextStatus}.`, 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to update inventory status.', 'error');
    } finally {
      setUpdatingStatusIds((prev) => {
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
    }
  };

  const handleDuplicate = async (id: string) => {
    try {
      const duplicated = await adminApi.duplicateProduct(id);
      showToast(`Duplicated as draft: ${duplicated.name}`, 'success');
      await loadProducts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to duplicate product.', 'error');
    }
  };

  const handleSoftDelete = async (id: string) => {
    try {
      await adminApi.softDeleteProduct(id);
      showToast(`Product ${id} archived.`, 'info');
      await loadProducts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to archive product.', 'error');
    }
  };

  const handleRestore = async (id: string) => {
    try {
      const result = await adminApi.restoreProduct(id);
      showToast(result?.data?.message ?? `Product ${id} restored.`, 'success');
      await loadProducts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to restore product.', 'error');
    }
  };

  const handleReleaseStaging = async (id: string) => {
    setReleasingProductId(id);
    try {
      await dropApi.releaseProduct(id);
      showToast('Staging released. The product is still a private draft.', 'success');
      await loadProducts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to release product staging.', 'error');
    } finally {
      setReleasingProductId(undefined);
    }
  };

  const handlePermanentDelete = async () => {
    if (!permanentDeleteTarget) return;
    try {
      const targetId = rowIdentifier(permanentDeleteTarget);
      const result = await adminApi.permanentDeleteProduct(targetId);
      showToast(result?.data?.message ?? `Product ${permanentDeleteTarget.serialNumber || targetId} permanently deleted.`, 'success');
      setPermanentDeleteTarget(null);
      if (products.length === 1 && page > 1) {
        goToPage(page - 1);
      } else {
        await loadProducts();
      }
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Cannot delete product associated with customer orders.', 'error');
    }
  };

  const handleBulkAction = async (action: 'publish' | 'unpublish' | 'archive' | 'delete') => {
    if (selectedIds.length === 0) return;
    try {
      await adminApi.bulkAction(action, selectedIds);
      showToast(`Bulk action "${action}" applied to ${selectedIds.length} items.`, 'success');
      setSelectedIds([]);
      await loadProducts();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to execute bulk action.', 'error');
    }
  };

  const categoryOptions = useMemo(() => {
    const map = new Map<string, string>(CATEGORIES.map((c) => [c.slug, c.title]));
    if (!map.has('kurti')) map.set('kurti', 'Kurti');
    if (!map.has('womens-bottomwear')) map.set('womens-bottomwear', "Women's Bottomwear");
    if (!map.has('rentals')) map.set('rentals', 'Rentals');
    for (const p of products) {
      if (p.category && !map.has(p.category)) map.set(p.category, p.category);
      if (Array.isArray(p.categories)) {
        for (const c of p.categories) {
          if (c && !map.has(c)) map.set(c, c);
        }
      }
    }
    return Array.from(map.entries()).map(([slug, label]) => ({ slug, label }));
  }, [products]);

  const hasActiveFilters =
    Boolean(urlSearch.trim()) || statusFilter !== 'ALL' || categoryFilter !== 'ALL' || sortOrder !== 'newest';

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
      {/* Top Header & Add Button */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#1e2a1c]">Thrift Catalog</h2>
          <p className="text-xs text-[#1e2a1c]/70">
            {filteredProducts.length} of {total} products displayed
            {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ''}
          </p>
        </div>
        {hasPermission('products:create') && (
          <div className="flex flex-wrap gap-2"><Link
            to="/admin/products/new/brand-new"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1e2a1c] text-[#f8f4e2] text-xs font-semibold hover:bg-[#1e2a1c]/90 transition-all shadow-sm"
          >
            <Plus className="size-4" />
            Add Brand New Product
          </Link>
          <Link
            to="/admin/products/new/thrifted"
            className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-cocoa hover:bg-muted transition-colors"
          >
            <Plus className="size-4" />
            Add Thrifted Product
          </Link></div>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="p-4 rounded-2xl border border-[#1e2a1c]/10 bg-white/70 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-1 min-w-[240px]">
          <Search className="size-4 text-[#1e2a1c]/40" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, SKU, or subcategory..."
            className="w-full bg-transparent border-none text-xs focus:outline-none text-[#1e2a1c]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs">
            <Filter className="size-3.5 text-[#8b5a3e]" />
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedIds([]);
                updateListingParams((next) => {
                  if (val === 'ALL') next.delete('status');
                  else next.set('status', val);
                  next.set('page', '1');
                });
              }}
              className="bg-white/80 border border-[#1e2a1c]/15 rounded-xl px-2.5 py-1.5 text-xs text-[#1e2a1c] focus:outline-none font-medium"
            >
              <option value="ALL">All Statuses</option>
              <option value="AVAILABLE">Available (In Stock)</option>
              <option value="SOLD">Sold (Light Green)</option>
              <option value="BOOKED">Booked (Peach / Orange)</option>
              <option value="EXCHANGE_BARTER">Exchange / Barter (Blue)</option>
              <option value="RENT">Rent (Magenta)</option>
              <option value="NEED_ATTENTION">Need Attention (Grey)</option>
              <option value="MISSING">Missing (Red)</option>
              <option value="DRAFT">Draft</option>
              <option value="ARCHIVED">Archived / Soft-Deleted</option>
            </select>
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedIds([]);
              updateListingParams((next) => {
                if (val === 'ALL') next.delete('category');
                else next.set('category', val);
                next.set('page', '1');
              });
            }}
            className="bg-white/80 border border-[#1e2a1c]/15 rounded-xl px-2.5 py-1.5 text-xs text-[#1e2a1c] focus:outline-none font-medium"
          >
            <option value="ALL">All Categories</option>
            {categoryOptions.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort catalog products"
            value={sortOrder}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedIds([]);
              updateListingParams((next) => {
                if (val === 'newest') next.delete('sort');
                else next.set('sort', val);
                next.set('page', '1');
              });
            }}
            className="bg-white/80 border border-[#1e2a1c]/15 rounded-xl px-2.5 py-1.5 text-xs text-[#1e2a1c] focus:outline-none font-medium"
          >
            <option value="newest">Sort: Newest</option>
            <option value="oldest">Sort: Oldest</option>
            <option value="price-asc">Price: Low to High</option>
            <option value="price-desc">Price: High to Low</option>
            <option value="stock-asc">Stock: Low to High</option>
            <option value="stock-desc">Stock: High to Low</option>
            <option value="name-asc">Name: A to Z</option>
          </select>

          <button
            type="button"
            onClick={() => loadProducts(false)}
            disabled={isRefreshing}
            className="p-1.5 rounded-xl border border-[#1e2a1c]/15 bg-white/80 hover:bg-white text-[#1e2a1c] transition-colors disabled:opacity-50"
            title="Refresh Catalog"
          >
            <RefreshCw className={cn("size-3.5", isRefreshing && "animate-spin text-primary")} />
          </button>
        </div>
      </div>

      {/* Bulk Action Toolbar (When Items Selected) */}
      {selectedIds.length > 0 && (
        <div className="p-3 px-4 rounded-xl bg-[#1e2a1c] text-[#f8f4e2] flex flex-wrap items-center justify-between gap-3 shadow-md animate-in slide-in-from-top-2">
          <span className="text-xs font-semibold">
            {selectedIds.length} item(s) selected
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {hasPermission('products:edit') && (
              <>
                <button
                  type="button"
                  onClick={() => handleBulkAction('publish')}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                >
                  Publish
                </button>
                <button
                  type="button"
                  onClick={() => handleBulkAction('unpublish')}
                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
                >
                  Unpublish
                </button>
              </>
            )}
            {hasPermission('products:archive') && (
              <button
                type="button"
                onClick={() => handleBulkAction('archive')}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
              >
                Archive
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="px-2 py-1.5 rounded-lg hover:bg-white/10 text-xs opacity-75"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Products Table */}
      {isLoading && products.length === 0 ? (
        <AdminTableSkeleton rows={6} cols={6} />
      ) : loadError && products.length === 0 ? (
        <div role="alert" className="p-12 text-center rounded-3xl border border-dashed border-red-300 bg-red-50/60 space-y-3">
          <p className="text-sm font-semibold text-red-900">Unable to load thrift products.</p>
          <p className="text-xs text-red-800/80">{loadError}</p>
          <button
            type="button"
            onClick={() => loadProducts(true)}
            className="px-4 py-2 rounded-xl bg-[#1e2a1c] text-xs font-bold text-[#f8f4e2] hover:bg-[#1e2a1c]/90"
          >
            Retry Loading Catalog
          </button>
        </div>
      ) : products.length === 0 && !hasActiveFilters ? (
        <div className="p-12 text-center rounded-3xl border border-dashed border-[#1e2a1c]/20 bg-white/50 space-y-3">
          <p className="text-sm font-semibold text-[#1e2a1c]">No thrift products in your catalog yet.</p>
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="p-12 text-center rounded-3xl border border-dashed border-[#1e2a1c]/20 bg-white/50 space-y-3">
          <p className="text-sm font-semibold text-[#1e2a1c]">No thrift products match your filter.</p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setSelectedIds([]);
              setSearchParams(new URLSearchParams(), { replace: true });
            }}
            className="px-4 py-2 rounded-xl bg-[#1e2a1c]/10 text-xs font-bold text-[#1e2a1c] hover:bg-[#1e2a1c]/20"
          >
            Reset All Filters
          </button>
        </div>
      ) : (
        <div className={cn(
          "rounded-3xl border border-[#1e2a1c]/10 bg-white/80 shadow-xs overflow-hidden transition-opacity duration-200",
          isRefreshing && "opacity-60 pointer-events-none"
        )}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#1e2a1c]/10 bg-[#1e2a1c]/5 text-[#8b5a3e] uppercase font-bold text-[0.68rem] tracking-wider select-none">
                  <th className="py-3 px-3 w-10 text-center">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className="text-[#1e2a1c]/70 hover:text-[#1e2a1c]"
                      aria-label="Select all products"
                    >
                      {selectedIds.length === filteredProducts.length && filteredProducts.length > 0 ? (
                        <CheckSquare className="size-4 text-[#1e2a1c]" />
                      ) : (
                        <Square className="size-4" />
                      )}
                    </button>
                  </th>
                  <th className="py-3 px-3">Item</th>
                  <th className="py-3 px-3">Category</th>
                  <th className="py-3 px-3 text-right">Price</th>
                  <th className="py-3 px-3 text-center">Stock</th>
                  <th className="py-3 px-3 text-center">Status</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1e2a1c]/5">
                {filteredProducts.map((p) => {
                  const itemKey = rowIdentifier(p);
                  const isSelected = selectedIds.includes(itemKey);
                  const isArchived = p.status === 'ARCHIVED';
                  const catCode = p.categoryCode || extractCategoryCodeFromSerial(p.serialNumber);
                  const rawStatus = (p.status || '').toUpperCase() as InventoryStatusCode;
                  const statusMeta = INVENTORY_STATUSES[rawStatus];
                  const isUpdatingStatus = Boolean(updatingStatusIds[itemKey]);

                  return (
                    <tr
                      key={itemKey}
                      className={`hover:bg-[#1e2a1c]/5 transition-colors ${isSelected ? 'bg-[#1e2a1c]/8' : ''}`}
                    >
                      <td className="py-3 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => toggleSelectOne(itemKey)}
                          className="text-[#1e2a1c]/70 hover:text-[#1e2a1c]"
                          aria-label={`Select ${p.name}`}
                        >
                          {isSelected ? (
                            <CheckSquare className="size-4 text-[#1e2a1c]" />
                          ) : (
                            <Square className="size-4" />
                          )}
                        </button>
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex items-center gap-3">
                          <img
                            src={p.images[0] || '/assets/rtw-1.webp'}
                            alt={p.name}
                            className="size-11 rounded-xl object-cover bg-stone-100 border border-[#1e2a1c]/10 shrink-0"
                            loading="lazy"
                          />
                          <div className="min-w-0">
                            <span className="font-semibold text-[#1e2a1c] block truncate max-w-[200px] sm:max-w-xs">
                              {p.name}
                            </span>
                            <div className="flex items-center gap-1.5 pt-0.5">
                              {catCode && (
                                <span className="font-mono text-[0.62rem] font-bold px-1 py-0.2 bg-[#1e2a1c]/10 text-[#1e2a1c] rounded">
                                  {catCode}
                                </span>
                              )}
                              <span className="font-mono text-[0.65rem] text-[#8b5a3e] font-bold">
                                {p.serialNumber}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3 text-[#1e2a1c]/80">
                        <span className="block font-medium">{p.categoryLabel || p.category}</span>
                        {Array.isArray(p.categories) && p.categories.length > 1 && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {p.categories
                              .filter((cat) => cat !== p.category)
                              .map((extraCat) => (
                                <span
                                  key={extraCat}
                                  className="px-1.5 py-0.5 rounded bg-[#1e2a1c]/10 text-[#1e2a1c] text-[0.62rem] font-semibold"
                                >
                                  +{extraCat}
                                </span>
                              ))}
                          </div>
                        )}
                        {p.subcategory && (
                          <span className="text-[0.68rem] text-[#8b5a3e]">{p.subcategory}</span>
                        )}
                      </td>

                      <td className="py-3 px-3 text-right font-semibold tabular-nums text-[#1e2a1c]">
                        {formatPrice(p.price)}
                      </td>

                      <td className="py-3 px-3 text-center font-bold">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-md text-[0.68rem] ${
                            p.stock === 0
                              ? 'bg-red-100 text-red-800'
                              : isBrandNewLowStock(p)
                                ? 'bg-amber-100 text-amber-800'
                                : 'text-[#1e2a1c]'
                          }`}
                        >
                          {p.stock}
                        </span>
                      </td>

                      <td className="py-3 px-3 text-center">
                        {hasPermission('products:edit') && !p.dropStaged ? (
                          <select
                            aria-label={`Inventory status for ${p.name}`}
                            disabled={isUpdatingStatus}
                            value={rawStatus}
                            onChange={(e) => void handleStatusChange(p, e.target.value)}
                            style={
                              statusMeta
                                ? {
                                    backgroundColor: statusMeta.bgColor,
                                    color: statusMeta.textColor,
                                    borderColor: statusMeta.borderColor,
                                  }
                                : undefined
                            }
                            className="inline-block max-w-[140px] px-2 py-1 rounded-full text-[0.65rem] font-bold uppercase tracking-wider border shadow-2xs cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]/40 disabled:opacity-60"
                          >
                            {Object.values(INVENTORY_STATUSES).map((st) => (
                              <option key={st.code} value={st.code}>
                                {st.badgeText}
                              </option>
                            ))}
                            <option value="DRAFT">Draft</option>
                            <option value="ARCHIVED">Archived</option>
                          </select>
                        ) : statusMeta ? (
                          <span
                            style={{
                              backgroundColor: statusMeta.bgColor,
                              color: statusMeta.textColor,
                              borderColor: statusMeta.borderColor,
                            }}
                            className="inline-block px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold uppercase tracking-wider border shadow-2xs"
                          >
                            {statusMeta.badgeText}
                          </span>
                        ) : (
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold uppercase tracking-wider ${
                              isArchived
                                ? 'bg-stone-200 text-stone-700'
                                : p.status === 'PUBLISHED' || p.status === 'ACTIVE'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : p.status === 'SOLD_OUT'
                                    ? 'bg-red-100 text-red-800'
                                    : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {p.status}
                          </span>
                        )}
                        {p.dropStaged && <span className="mt-1 block text-xs text-terracotta">Staged for a drop</span>}
                        {p.dropStaged && p.status === 'DRAFT' && p.id && hasPermission('products:edit') && (
                          <button type="button"
                            className="mt-1 min-h-11 rounded-lg border border-primary/20 px-2 text-left text-xs font-semibold text-primary hover:bg-primary/5 disabled:opacity-60"
                            disabled={releasingProductId !== undefined}
                            aria-label={`Release staging for ${p.name}`}
                            onClick={() => void handleReleaseStaging(p.id!)}>
                            {releasingProductId === p.id ? 'Releasing…' : 'Release staging'}
                          </button>
                        )}
                      </td>

                      <td className="py-3 px-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Link
                            to={`/product/${p.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg hover:bg-[#1e2a1c]/10 text-[#1e2a1c]/70 hover:text-[#1e2a1c] transition-colors"
                            title="View on public site"
                          >
                            <Eye className="size-3.5" />
                          </Link>

                          {hasPermission('products:edit') && (
                            <button
                              type="button"
                              onClick={() => handleNavigateToEdit(itemKey)}
                              className="p-1.5 rounded-lg hover:bg-[#1e2a1c]/10 text-[#1e2a1c]/70 hover:text-[#1e2a1c] transition-colors"
                              title="Edit product"
                            >
                              <Edit2 className="size-3.5" />
                            </button>
                          )}

                          {hasPermission('products:copy') && (
                            <button
                              type="button"
                              onClick={() => handleDuplicate(itemKey)}
                              className="p-1.5 rounded-lg hover:bg-[#1e2a1c]/10 text-[#1e2a1c]/70 hover:text-[#1e2a1c] transition-colors"
                              title="Duplicate as draft copy"
                            >
                              <Copy className="size-3.5" />
                            </button>
                          )}

                          {hasPermission('products:archive') && (
                            isArchived ? (
                              <button
                                type="button"
                                onClick={() => handleRestore(itemKey)}
                                className="p-1.5 rounded-lg hover:bg-emerald-100 text-emerald-800 transition-colors"
                                title="Restore to catalog"
                              >
                                <RefreshCw className="size-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSoftDelete(itemKey)}
                                className="p-1.5 rounded-lg hover:bg-stone-200 text-stone-700 transition-colors"
                                title="Archive / Soft Delete"
                              >
                                <Archive className="size-3.5" />
                              </button>
                            )
                          )}

                          {hasPermission('products:delete') && (
                            <button
                              type="button"
                              onClick={() => setPermanentDeleteTarget(p)}
                              className="p-1.5 rounded-lg hover:bg-red-100 text-red-700 transition-colors"
                              title="Delete permanently"
                            >
                              <Trash2 className="size-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-[#1e2a1c]/10 bg-white/60 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-[#1e2a1c]/75">
              <span>
                Page <strong className="text-[#1e2a1c]">{page}</strong> of <strong className="text-[#1e2a1c]">{totalPages}</strong> ({total} total)
              </span>
              <label className="inline-flex items-center gap-1.5">
                <span>Rows:</span>
                <select
                  aria-label="Products per page"
                  value={limit}
                  onChange={(e) => {
                    const nextLimit = Number.parseInt(e.target.value, 10) || 25;
                    setSelectedIds([]);
                    updateListingParams((next) => {
                      next.set('limit', String(nextLimit));
                      next.set('page', '1');
                    });
                  }}
                  className="rounded-lg border border-[#1e2a1c]/15 bg-white px-2 py-1 text-xs font-semibold text-[#1e2a1c]"
                >
                  {PAGE_SIZE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-label="First page"
                disabled={page <= 1 || isRefreshing}
                onClick={() => goToPage(1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/15 bg-white hover:bg-[#1e2a1c]/5 disabled:opacity-40 font-semibold text-[#1e2a1c]"
              >
                <ChevronsLeft className="size-3.5" />
                <span className="hidden sm:inline">First</span>
              </button>
              <button
                type="button"
                aria-label="Previous page"
                disabled={page <= 1 || isRefreshing}
                onClick={() => goToPage(page - 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/15 bg-white hover:bg-[#1e2a1c]/5 disabled:opacity-40 font-semibold text-[#1e2a1c]"
              >
                <ChevronLeft className="size-3.5" />
                <span>Previous</span>
              </button>

              <form onSubmit={handleDirectPageJump} className="inline-flex items-center gap-1 mx-1">
                <label htmlFor="admin-products-page-jump" className="sr-only">
                  Go to page
                </label>
                <WheelSafeNumberInput
                  id="admin-products-page-jump"
                  min={1}
                  max={totalPages}
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  className="w-14 rounded-lg border border-[#1e2a1c]/20 bg-white px-2 py-1 text-center text-xs font-semibold text-[#1e2a1c]"
                  aria-label="Page number"
                />
                <button
                  type="submit"
                  disabled={isRefreshing}
                  className="px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/15 bg-white hover:bg-[#1e2a1c]/5 disabled:opacity-40 font-semibold text-[#1e2a1c]"
                >
                  Go
                </button>
              </form>

              <button
                type="button"
                aria-label="Next page"
                disabled={page >= totalPages || isRefreshing}
                onClick={() => goToPage(page + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/15 bg-white hover:bg-[#1e2a1c]/5 disabled:opacity-40 font-semibold text-[#1e2a1c]"
              >
                <span>Next</span>
                <ChevronRight className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Last page"
                disabled={page >= totalPages || isRefreshing}
                onClick={() => goToPage(totalPages)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/15 bg-white hover:bg-[#1e2a1c]/5 disabled:opacity-40 font-semibold text-[#1e2a1c]"
              >
                <span className="hidden sm:inline">Last</span>
                <ChevronsRight className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Permanent Deletion */}
      {permanentDeleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPermanentDeleteTarget(null)}
        >
          <div
            className="bg-[#fcfbf7] border border-[#1e2a1c]/20 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-red-700">
              <div className="size-10 rounded-xl bg-red-100 flex items-center justify-center shrink-0">
                <AlertOctagon className="size-6 text-red-700" />
              </div>
              <h3 className="font-serif text-lg font-bold">Delete Permanently?</h3>
            </div>
            <p className="text-xs text-[#1e2a1c]/80 leading-relaxed">
              Are you sure you want to permanently delete{' '}
              <strong>{permanentDeleteTarget.name} ({permanentDeleteTarget.serialNumber})</strong>?
              Permanent deletion cannot be undone and is blocked for products in customer order history.
              Products linked to a drop will be archived to preserve the drop history.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPermanentDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-[#1e2a1c]/20 text-xs font-semibold hover:bg-[#1e2a1c]/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePermanentDelete}
                className="px-4 py-2 rounded-xl bg-red-700 text-white text-xs font-semibold hover:bg-red-800"
              >
                Yes, Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default ProductsPage;
