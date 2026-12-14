import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { adminApi, type AdminProductFormValues } from '../services/adminApi';
import { useAdminToast } from '../context/AdminToastContext';
import { WheelSafeNumberInput } from '../components/WheelSafeNumberInput';
import {
  ArrowLeft,
  ExternalLink,
  UploadCloud,
  X,
  Star,
  Ruler,
  Sparkles,
  Save,
} from 'lucide-react';
import {
  type Product,
  isDropRetailProduct,
  CATEGORY_MEASUREMENT_CONFIGS,
  INVENTORY_CATEGORIES,
  INVENTORY_STATUSES,
  MEASUREMENT_FIELDS,
  type InventoryStatusCode,
  SIZE_CHARTS,
  cleanOptionalSizeLabel,
  extractCategoryCodeFromSerial,
  convertRupeesToPaise,
  alignProductImageDetails,
  normalizeCategorySlug,
  normalizeExplicitSizeList,
  parseMeasurementsText,
  productImageFramingSchema,
  productImageSchema,
  productTypeSchema,
  resolveMeasurementConfig,
  sanitizeMeasurementsData,
  serializeMeasurementsData,
  type ProductImage,
  THRIFTED_TREASURE_SUBCATEGORIES,
  normalizeProductCategories,
} from '@circleup/shared';

const PRODUCT_CATEGORY_OPTIONS = [
  { value: 'womens-one-piece', label: "Women's One Piece" },
  { value: 'womens-upperwear', label: "Women's Upperwear" },
  { value: 'womens-bottomwear', label: "Women's Bottomwear" },
  { value: 'mens-upperwear', label: "Men's Upperwear (Unisex)" },
  { value: 'mens-bottomwear', label: "Men's Bottomwear (Unisex)" },
  { value: 'kurti', label: 'Kurti' },
  { value: 'footwear', label: 'Footwear' },
  { value: 'accessories', label: 'Accessories' },
  { value: 'jewellery', label: 'Jewellery' },
  { value: 'rentals', label: 'Rentals' },
  { value: 'thrifted-treasure', label: 'Small Finds' },
  { value: 'handcrafted', label: 'Handcrafted' },
  { value: 'ethnic-wear', label: 'Ethnic Wear' },
] as const;

const PRODUCT_CATEGORY_LABEL_MAP: Record<string, string> = Object.fromEntries(
  PRODUCT_CATEGORY_OPTIONS.map((opt) => [opt.value, opt.label]),
);

interface ProductDraftSnapshot {
  savedAt: string;
  name: string;
  slug: string;
  autoSlug: boolean;
  serialNumber: string;
  description: string;
  priceRupees: string;
  originalPriceRupees: string;
  compareAtPriceRupees: string;
  stock: string;
  categoryCode: string;
  sizeCategory: string;
  measurementsData: Record<string, string>;
  measurementsModified?: boolean;
  category: string;
  categories?: string[];
  subcategory: string;
  condition: string;
  productType?: string;
  productTypeModified?: boolean;
  makerNote?: string;
  gender: string;
  badge: string;
  tagsStr: string;
  featured: boolean;
  chestPick: boolean;
  status: string;
  selectedSizes: string[];
  sizeStocks: Record<string, number>;
  variantPrices: Record<string, number | undefined>;
  variantMeasurements: Record<string, Record<string, string>>;
  variantFieldsModified?: boolean;
  images: ImageItem[];
}

interface ImageItem extends Omit<ProductImage, 'alt' | 'order'> {
  altText: string;
}

function getPreviewFramingStyle(image: ImageItem) {
  const framing = productImageFramingSchema.safeParse(image).data;
  if (!framing) return undefined;
  const position = `${framing.focusX}% ${framing.focusY}%`;
  return { objectPosition: position, transform: `scale(${framing.zoom})`, transformOrigin: position };
}

function stockQuantity(value: string | number) {
  const units = Number(value);
  return Number.isFinite(units) ? Math.max(0, Math.floor(units)) : 0;
}

function sumSizeStock(sizes: readonly string[], stocks: Record<string, number>) {
  return sizes.reduce((total, size) => total + stockQuantity(stocks[size] ?? 0), 0);
}

export function ProductFormPage({ creationKind, dropFlow }: {
  creationKind?: 'brand-new' | 'thrifted';
  dropFlow?: { onCreated: (product: Product) => void; onBack: () => void };
} = {}) {
  const { id } = useParams<{ id?: string }>();
  const isEditing = Boolean(id);
  const [loadedProductId, setLoadedProductId] = useState<string>();
  const creationType = isEditing ? undefined : creationKind === 'brand-new' ? 'Fresh Find' : creationKind === 'thrifted' ? 'Pre-Loved' : undefined;
  const location = useLocation();
  const navigate = useNavigate();
  const { showToast } = useAdminToast();
  const returnSearch = (() => {
    const fromState = (location.state as { returnSearch?: string } | null)?.returnSearch;
    if (typeof fromState === 'string') return fromState;
    try {
      return window.sessionStorage.getItem('circleup_admin_products_return_search') || '';
    } catch {
      return '';
    }
  })();
  const navigateToListing = () => navigate(`/admin/products${returnSearch}`);

  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [pendingDraft, setPendingDraft] = useState<ProductDraftSnapshot | null>(null);
  const draftStorageKey = `circleup_admin_product_draft:${dropFlow ? 'drop' : isEditing && id ? `edit:${id}` : creationKind ? `new:${creationKind}` : 'new'}`;

  // Form Fields
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [autoSlug, setAutoSlug] = useState(true);
  const [serialNumber, setSerialNumber] = useState('');
  const [description, setDescription] = useState('');
  const [priceRupees, setPriceRupees] = useState('');
  const [originalPriceRupees, setOriginalPriceRupees] = useState('');
  const [compareAtPriceRupees, setCompareAtPriceRupees] = useState('');
  const [stock, setStock] = useState('1');
  const [categoryCode, setCategoryCode] = useState<string>('SET');
  const [sizeCategory, setSizeCategory] = useState<string>('top-bralette');
  const [measurementsData, setMeasurementsData] = useState<Record<string, string>>({});
  const [measurementsModified, setMeasurementsModified] = useState(false);
  const [category, setCategory] = useState('womens-one-piece');
  const [categories, setCategories] = useState<string[]>(['womens-one-piece']);
  const [subcategory, setSubcategory] = useState('Co-ords');
  const [condition, setCondition] = useState(creationType === 'Fresh Find' ? 'Brand New' : 'Mint');
  const [productType, setProductType] = useState<string>(creationType || 'Pre-Loved');
  const [productTypeModified, setProductTypeModified] = useState(false);
  const [makerNote, setMakerNote] = useState('');
  const [gender, setGender] = useState('Women');
  const [badge, setBadge] = useState('');
  const [tagsStr, setTagsStr] = useState(creationType === 'Fresh Find' ? '' : 'thrift, vintage');
  const [featured, setFeatured] = useState(false);
  const [chestPick, setChestPick] = useState(false);
  const [status, setStatus] = useState<string>(dropFlow ? 'DRAFT' : 'AVAILABLE');

  // Sizes & Per-size stock / variant metadata
  const [selectedSizes, setSelectedSizes] = useState<string[]>(['M']);
  const [sizeStocks, setSizeStocks] = useState<Record<string, number>>({ M: 1 });
  const [variantIds, setVariantIds] = useState<Record<string, string>>({});
  const [variantPrices, setVariantPrices] = useState<Record<string, number | undefined>>({});
  const [variantMeasurements, setVariantMeasurements] = useState<Record<string, Record<string, string>>>({});
  const [variantFieldsModified, setVariantFieldsModified] = useState(false);
  const [sizesExplicitlyEdited, setSizesExplicitlyEdited] = useState(false);
  const [customSizeInput, setCustomSizeInput] = useState('');

  // Images with required alt text and cover flag
  const [images, setImages] = useState<ImageItem[]>([]);
  const [persistedImageUrls, setPersistedImageUrls] = useState<string[]>([]);
  const [newUploadUrls, setNewUploadUrls] = useState<string[]>([]);
  const [isUploading, setIsUploading] = useState(false);

  // Auto-slug generator
  useEffect(() => {
    if (autoSlug && name) {
      const generated = name
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^\w-]+/g, '');
      setSlug(generated);
    }
  }, [name, autoSlug]);

  // Load existing product if editing
  useEffect(() => {
    if (!id) return;
    const productId = id;
    let mounted = true;
    async function loadProduct() {
      try {
        setIsLoading(true);
        const found = await adminApi.getProduct(productId);
        if (!found?.id) {
          if (mounted) {
            showToast(`Product "${productId}" could not be found.`, 'error');
            navigate('/admin/products');
          }
          return;
        }

        if (mounted) {
          setLoadedProductId(found.id);
          setName(found.name);
          setSlug(found.slug || '');
          setAutoSlug(false);
          setSerialNumber(found.serialNumber || '');
          setDescription(found.description || '');
          setPriceRupees(String(Number((found.price / 100).toFixed(2))));
          if (found.originalPrice) setOriginalPriceRupees(String(Number((found.originalPrice / 100).toFixed(2))));
          if (found.compareAtPrice) setCompareAtPriceRupees(String(Number((found.compareAtPrice / 100).toFixed(2))));
          setStock(String(found.stock ?? 1));
          const normalizedCats = normalizeProductCategories(
            normalizeCategorySlug(found.category || 'womens-one-piece') || found.category || 'womens-one-piece',
            Array.isArray(found.categories)
              ? found.categories.map((c) => normalizeCategorySlug(c) || c).filter(Boolean)
              : undefined,
          );
          setCategory(normalizedCats.category);
          setCategories(normalizedCats.categories);
          setSubcategory(found.subcategory || '');
          setCondition(found.condition || 'Mint');
          setProductType(found.productType || 'Pre-Loved');
          setProductTypeModified(false);
          setMeasurementsModified(false);
          setVariantFieldsModified(false);
          setSizesExplicitlyEdited(false);
          setMakerNote((found as { makerNote?: string }).makerNote || '');
          setGender(found.gender || 'Women');
          setBadge(found.badge || '');
          setTagsStr((found.tags || []).join(', '));
          setFeatured(Boolean(found.featured));
          setChestPick(Boolean(found.chestPick));
          setStatus((found.status as string) || 'AVAILABLE');

          const code = (found as { categoryCode?: string }).categoryCode || extractCategoryCodeFromSerial(found.serialNumber || '');
          if (code && INVENTORY_CATEGORIES[code]) {
            setCategoryCode(code);
          }
          const isThriftedItem =
            found.category === 'thrifted-treasure' ||
            normalizedCats.categories.includes('thrifted-treasure') ||
            code === 'EX';
          const rawSizeCat =
            (found as { sizeCategory?: string }).sizeCategory ||
            (isThriftedItem
              ? 'none'
              : resolveMeasurementConfig({
                  categoryCode: code,
                  categorySlug: normalizedCats.category,
                  subcategory: found.subcategory,
                })?.id || 'top-bralette');
          const sizeCat =
            rawSizeCat === 'men-blazer'
              ? 'mens-blazer'
              : rawSizeCat === 'men-pants'
                ? 'mens-pants'
                : rawSizeCat;
          setSizeCategory(sizeCat);

          const rawMeasData = (found as { measurementsData?: Record<string, string> }).measurementsData;
          const sanitizedFromData = sanitizeMeasurementsData(rawMeasData);
          if (Object.keys(sanitizedFromData).length > 0) {
            setMeasurementsData(sanitizedFromData);
          } else if (found.measurements && typeof found.measurements === 'string') {
            setMeasurementsData(parseMeasurementsText(found.measurements));
          } else if (found.measurements && typeof found.measurements === 'object') {
            setMeasurementsData(sanitizeMeasurementsData(found.measurements));
          } else {
            setMeasurementsData({});
          }

          if (Array.isArray(found.variants) && found.variants.length > 0) {
            const sizesList: string[] = [];
            const stocks: Record<string, number> = {};
            const ids: Record<string, string> = {};
            const prices: Record<string, number | undefined> = {};
            const meas: Record<string, Record<string, string>> = {};
            found.variants.forEach((v) => {
              const sz = cleanOptionalSizeLabel(v.size || v.label);
              if (!sz) return;
              if (!sizesList.includes(sz)) sizesList.push(sz);
              stocks[sz] = (stocks[sz] ?? 0) + stockQuantity(v.stock ?? 0);
              if (v.id) ids[sz] = v.id;
              if (v.priceOverride !== undefined) prices[sz] = v.priceOverride;
              if (v.measurements && typeof v.measurements === 'object') {
                meas[sz] = sanitizeMeasurementsData(v.measurements);
              }
            });
            setSelectedSizes(sizesList);
            setSizeStocks(stocks);
            setStock(String(sizesList.length > 0 ? sumSizeStock(sizesList, stocks) : stockQuantity(found.stock ?? 0)));
            setVariantIds(ids);
            setVariantPrices(prices);
            setVariantMeasurements(meas);
          } else {
            const sizes = normalizeExplicitSizeList(found.sizes);
            const total = stockQuantity(found.stock ?? 0);
            setSelectedSizes(sizes);
            setSizeStocks(
              sizes.length > 0
                ? Object.fromEntries(sizes.map((size, index) => [
                    size, Math.floor(total / sizes.length) + (index < total % sizes.length ? 1 : 0),
                  ]))
                : {},
            );
            setVariantIds({});
            setVariantPrices({});
            setVariantMeasurements({});
          }

          if (found.images && found.images.length > 0) {
            setPersistedImageUrls(found.images);
            const imageDetails = alignProductImageDetails(found.images, found.imageDetails);
            setImages(
              found.images.map((url, idx) => {
                const detail = imageDetails.find((image) => image.url === url);
                return {
                  ...detail,
                  url,
                  altText: detail?.alt || `${found.name} preview photo ${idx + 1}`,
                  isCover: idx === 0,
                };
              }),
            );
          } else {
            setPersistedImageUrls([]);
            setImages([]);
          }
        }
      } catch (err: unknown) {
        if (mounted) {
          showToast(err instanceof Error ? err.message : 'Failed to load product.', 'error');
          navigate('/admin/products');
        }
      } finally {
        if (mounted) setIsLoading(false);
      }
    }
    loadProduct();
    return () => {
      mounted = false;
    };
  }, [id, showToast, navigate]);

  // Warn on unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Check for saved draft (never auto-overwrite actively edited or loaded fields)
  useEffect(() => {
    if (isLoading || isDirty) return;
    try {
      let raw = localStorage.getItem(draftStorageKey);
      if (!raw && creationKind && !isEditing) {
        const legacyKey = 'circleup_admin_product_draft:new';
        const legacy = localStorage.getItem(legacyKey);
        if (legacy) {
          const saved = JSON.parse(legacy) as ProductDraftSnapshot;
          const kind = ['Brand New', 'New With Tags', 'New Without Tags'].includes(saved.condition) ? 'brand-new' : 'thrifted';
          if (saved.savedAt && creationKind === kind) {
            localStorage.setItem(draftStorageKey, legacy);
            localStorage.removeItem(legacyKey);
            raw = legacy;
          }
        }
      }
      if (!raw) return;
      const parsed = JSON.parse(raw) as ProductDraftSnapshot;
      if (parsed && typeof parsed === 'object' && typeof parsed.savedAt === 'string') {
        setPendingDraft(parsed);
      }
    } catch {
      // Ignore corrupt draft storage
    }
  }, [creationKind, draftStorageKey, isDirty, isEditing, isLoading]);

  // Auto-save form draft (strictly form fields, never auth tokens) when dirty
  useEffect(() => {
    if (!isDirty || isLoading || isSaving) return;
    const timer = window.setTimeout(() => {
      try {
        const snapshot: ProductDraftSnapshot = {
          savedAt: new Date().toISOString(),
          name,
          slug,
          autoSlug,
          serialNumber,
          description,
          priceRupees,
          originalPriceRupees,
          compareAtPriceRupees,
          stock,
          categoryCode,
          sizeCategory,
          measurementsData,
          measurementsModified,
          category,
          categories,
          subcategory,
          condition,
          productType,
          productTypeModified,
          makerNote,
          gender,
          badge,
          tagsStr,
          featured,
          chestPick,
          status,
          selectedSizes,
          sizeStocks,
          variantPrices,
          variantMeasurements,
          variantFieldsModified,
          images,
        };
        localStorage.setItem(draftStorageKey, JSON.stringify(snapshot));
      } catch {
        // Ignore storage quota errors
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    isDirty,
    isLoading,
    isSaving,
    draftStorageKey,
    name,
    slug,
    autoSlug,
    serialNumber,
    description,
    priceRupees,
    originalPriceRupees,
    compareAtPriceRupees,
    stock,
    categoryCode,
    sizeCategory,
    measurementsData,
    measurementsModified,
    category,
    categories,
    subcategory,
    condition,
    productType,
    productTypeModified,
    makerNote,
    gender,
    badge,
    tagsStr,
    featured,
    chestPick,
    status,
    selectedSizes,
    sizeStocks,
    variantPrices,
    variantMeasurements,
    variantFieldsModified,
    images,
  ]);

  const handleRestoreDraft = () => {
    if (!pendingDraft) return;
    setName(pendingDraft.name ?? '');
    setSlug(pendingDraft.slug ?? '');
    setAutoSlug(Boolean(pendingDraft.autoSlug));
    setSerialNumber(pendingDraft.serialNumber ?? '');
    setDescription(pendingDraft.description ?? '');
    setPriceRupees(pendingDraft.priceRupees ?? '');
    setOriginalPriceRupees(pendingDraft.originalPriceRupees ?? '');
    setCompareAtPriceRupees(pendingDraft.compareAtPriceRupees ?? '');
    const restoredSizes = Array.isArray(pendingDraft.selectedSizes) ? pendingDraft.selectedSizes : ['M'];
    const restoredStock = stockQuantity(pendingDraft.stock ?? 1);
    const restoredStocks = pendingDraft.sizeStocks ?? (restoredSizes[0] ? { [restoredSizes[0]]: restoredStock } : {});
    setStock(String(restoredSizes.length ? sumSizeStock(restoredSizes, restoredStocks) : restoredStock));
    setCategoryCode(pendingDraft.categoryCode ?? 'SET');
    setSizeCategory(pendingDraft.sizeCategory ?? 'top-bralette');
    setMeasurementsData(pendingDraft.measurementsData ?? {});
    setMeasurementsModified(pendingDraft.measurementsModified ??
      (JSON.stringify(pendingDraft.measurementsData ?? {}) !== JSON.stringify(measurementsData)));
    const restoredCats = normalizeProductCategories(
      pendingDraft.category ?? 'womens-one-piece',
      pendingDraft.categories,
    );
    setCategory(restoredCats.category);
    setCategories(restoredCats.categories);
    setSubcategory(pendingDraft.subcategory ?? '');
    setCondition(pendingDraft.condition ?? (creationType === 'Fresh Find' ? 'Brand New' : 'Mint'));
    const restoredType = productTypeSchema.safeParse(pendingDraft.productType).data;
    const classificationChanged = Boolean(restoredType && pendingDraft.productTypeModified === true);
    if (restoredType && (classificationChanged || !isEditing)) setProductType(restoredType);
    setProductTypeModified(classificationChanged);
    setMakerNote(pendingDraft.makerNote ?? '');
    setGender(pendingDraft.gender ?? 'Women');
    setBadge(pendingDraft.badge ?? '');
    setTagsStr(pendingDraft.tagsStr ?? '');
    setFeatured(Boolean(pendingDraft.featured));
    setChestPick(Boolean(pendingDraft.chestPick));
    setStatus(dropFlow ? 'DRAFT' : pendingDraft.status ?? 'AVAILABLE');
    setSelectedSizes(restoredSizes);
    setSizeStocks(restoredStocks);
    setVariantPrices(pendingDraft.variantPrices ?? {});
    setVariantMeasurements(pendingDraft.variantMeasurements ?? {});
    setVariantFieldsModified(pendingDraft.variantFieldsModified ??
      (JSON.stringify([restoredSizes, restoredStocks, restoredStock, pendingDraft.variantPrices ?? {}, pendingDraft.variantMeasurements ?? {}]) !==
        JSON.stringify([selectedSizes, sizeStocks, stockQuantity(stock), variantPrices, variantMeasurements])));
    setImages(Array.isArray(pendingDraft.images)
      ? pendingDraft.images.map((image) => ({
          ...image,
          originalUrl: productImageSchema.shape.originalUrl.safeParse(image.originalUrl).data,
        }))
      : []);
    setPendingDraft(null);
    setIsDirty(true);
    showToast('Unsaved product draft restored.', 'info');
  };

  const handleDiscardDraft = () => {
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {
      // ignore
    }
    setPendingDraft(null);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    try {
      setIsUploading(true);
      const results = await adminApi.uploadMedia(Array.from(files));
      setNewUploadUrls((current) => [...current, ...results.map((result) => result.w800)]);
      setImages((prev) => {
        const hasCoverAlready = prev.some((img) => img.isCover);
        const newItems: ImageItem[] = results.map((r, i) => ({
          url: r.w800,
          originalUrl: r.original,
          altText: `${name || 'Product'} photo ${prev.length + i + 1}`,
          isCover: !hasCoverAlready && i === 0,
        }));
        return [...prev, ...newItems];
      });
      setIsDirty(true);
      showToast(`${results.length} image(s) processed and optimized.`, 'success');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to upload images.', 'error');
    } finally {
      setIsUploading(false);
      if (e.target) e.target.value = '';
    }
  };

  const handleRemoveImage = (index: number) => {
    setImages((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (next.length > 0 && !next.some((img) => img.isCover) && next[0]) {
        next[0] = { ...next[0], isCover: true };
      }
      return next;
    });
    setIsDirty(true);
  };

  const defaultFocusY = category === 'thrifted-treasure' ? 50 : 0;
  const updateImageFraming = (index: number, field: 'focusX' | 'focusY' | 'zoom', value: number) => {
    setImages((prev) => prev.map((item, i) => i === index ? {
      ...item,
      focusX: item.focusX ?? 50,
      focusY: item.focusY ?? defaultFocusY,
      zoom: item.zoom ?? 1,
      [field]: value,
    } : item));
    setIsDirty(true);
  };

  const updateSizeSelection = (sizes: string[], stocks: Record<string, number>) => {
    setSelectedSizes(sizes);
    setSizeStocks(stocks);
    if (sizes.length) setStock(String(sumSizeStock(sizes, stocks)));
    setSizesExplicitlyEdited(true);
    setVariantFieldsModified(true);
    setIsDirty(true);
  };

  const handleCategoryCodeChange = (newCode: string) => {
    setCategoryCode(newCode);
    const meta = INVENTORY_CATEGORIES[newCode];
    if (meta) {
      if (!isEditing) {
        // Auto-prefix serial number
        setSerialNumber(`${newCode}-`);
      }
      setCategory(meta.defaultCategorySlug);
      setCategories((prev) =>
        isEditing
          ? normalizeProductCategories(meta.defaultCategorySlug, [meta.defaultCategorySlug, ...prev]).categories
          : [meta.defaultCategorySlug],
      );
      setSubcategory(meta.name);
      const nextSizeCat = meta.sizeChartType || (newCode === 'EX' ? 'none' : 'item-dimensions');
      setSizeCategory(nextSizeCat);
      if (!isEditing && !sizesExplicitlyEdited && selectedSizes.length === 1 && selectedSizes[0] === 'M') {
        const currentQty = stockQuantity(sizeStocks.M ?? stock ?? 0);
        if (nextSizeCat === 'footwear') {
          setSelectedSizes(['UK 7']);
          setSizeStocks({ 'UK 7': currentQty });
        } else if (newCode === 'EX') {
          setSelectedSizes(['One Size']);
          setSizeStocks({ 'One Size': currentQty });
        } else if (['SH', 'BB', 'TCE', 'JW', 'J', 'CJ', 'SB'].includes(newCode)) {
          setSelectedSizes([]);
          setSizeStocks({});
        }
      }
      if (meta.department === 'Men') setGender('Men');
      else if (meta.department === 'Women') setGender('Women');
      else if (meta.department === 'Unisex') setGender('Unisex');
    }
    setIsDirty(true);
  };

  const addSize = (size: string) => {
    const allocation = selectedSizes.length === 0 ? stockQuantity(stock) : 0;
    updateSizeSelection([...selectedSizes, size], { ...sizeStocks, [size]: allocation });
  };

  const toggleSize = (size: string) => {
    if (!selectedSizes.includes(size)) {
      addSize(size);
      return;
    }
    const remaining = selectedSizes.filter((selected) => selected !== size);
    updateSizeSelection(remaining, Object.fromEntries(remaining.map((selected) => [selected, sizeStocks[selected] ?? 0])));
  };

  const handleAddCustomSize = () => {
    const label = customSizeInput.trim();
    if (!label) return;
    if (!selectedSizes.includes(label)) addSize(label);
    setCustomSizeInput('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      showToast('Product name is required.', 'error');
      return;
    }
    let priceInPaise: number;
    try {
      priceInPaise = convertRupeesToPaise(priceRupees);
    } catch {
      showToast('Please enter a valid price in rupees (e.g. 700, ₹700, or 700 (Rental)).', 'error');
      return;
    }

    const totalVariantStock = selectedSizes.length > 0
      ? sumSizeStock(selectedSizes, sizeStocks)
      : stockQuantity(stock);

    if (images.length === 0) {
      showToast('Please add at least one product photo.', 'error');
      return;
    }

    // Required alt text validation for accessibility
    for (const img of images) {
      if (!img.altText || !img.altText.trim()) {
        showToast('All product images must have descriptive alt text for accessibility.', 'error');
        return;
      }
    }

    let originalPriceInPaise: number | undefined;
    if (originalPriceRupees && originalPriceRupees.trim()) {
      try {
        originalPriceInPaise = convertRupeesToPaise(originalPriceRupees);
      } catch {
        originalPriceInPaise = undefined;
      }
    }

    let compareAtPriceInPaise: number | undefined;
    if (compareAtPriceRupees && compareAtPriceRupees.trim()) {
      try {
        compareAtPriceInPaise = convertRupeesToPaise(compareAtPriceRupees);
      } catch {
        compareAtPriceInPaise = undefined;
      }
    }

    // Arrange images so cover image is at index 0
    const sortedImageItems = [
      ...images.filter((img) => img.isCover),
      ...images.filter((img) => !img.isCover),
    ];
    const sortedImages = sortedImageItems.map((img) => img.url);

    // Compile clean measurements string e.g. "Bust: 34" · Waist: 28""
    const effectiveMeasurementsData = sanitizeMeasurementsData(measurementsData);
    const measurementsSummary =
      sizeCategory === 'none'
        ? null
        : serializeMeasurementsData(
            effectiveMeasurementsData,
            CATEGORY_MEASUREMENT_CONFIGS[sizeCategory]?.dimensions,
          );
    const saveMeasurements =
      measurementsModified || (!isEditing && sizeCategory !== 'none' && Boolean(measurementsSummary));

    const resolvedProductType = productTypeModified ? productType : creationType;
    const normalizedCats = normalizeProductCategories(category, categories);
    if (dropFlow && !isDropRetailProduct({ ...normalizedCats, productType: resolvedProductType })) {
      showToast('Rental-only products cannot be staged for a retail drop.', 'error');
      return;
    }
    const payload: Omit<AdminProductFormValues, 'stock' | 'sizes' | 'variants'> = {
      name: name.trim(),
      slug: slug.trim(),
      serialNumber: serialNumber.trim() || undefined,
      categoryCode,
      sizeCategory,
      ...(saveMeasurements ? { measurementsData: effectiveMeasurementsData, measurements: measurementsSummary || null } : {}),
      description: description.trim(),
      price: priceInPaise,
      originalPrice: originalPriceInPaise,
      compareAtPrice: compareAtPriceInPaise,
      category: normalizedCats.category,
      categories: normalizedCats.categories,
      subcategory: subcategory.trim(),
      ...(resolvedProductType ? { productType: resolvedProductType } : {}),
      condition,
      ...(makerNote.trim() ? { makerNote: makerNote.trim() } : {}),
      gender,
      badge: badge.trim(),
      tags: tagsStr
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      featured,
      chestPick,
      status: dropFlow ? 'DRAFT' : status,
      images: sortedImages,
      imageDetails: sortedImageItems.map((img, order) => ({
        url: img.url,
        originalUrl: img.originalUrl,
        width: img.width,
        height: img.height,
        alt: img.altText.trim(),
        isCover: order === 0,
        order,
        focusX: img.focusX,
        focusY: img.focusY,
        zoom: img.zoom,
      })),
    };
    const inventory: Pick<AdminProductFormValues, 'stock' | 'sizes' | 'variants'> = {
      stock: totalVariantStock,
      sizes: selectedSizes,
      variants: selectedSizes.map((s, idx) => {
        const perSizeMeas = variantMeasurements[s];
        const cleanPerSizeMeas = perSizeMeas
          ? Object.fromEntries(Object.entries(perSizeMeas).filter(([, v]) => Boolean(v && v.trim())))
          : undefined;
        return {
          id: variantIds[s] || `${(serialNumber || 'cu').toLowerCase()}-${s.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${idx}`,
          label: `Size ${s}`,
          size: s,
          stock: stockQuantity(sizeStocks[s] ?? 0),
          ...(variantPrices[s] !== undefined ? { priceOverride: variantPrices[s] } : {}),
          ...(cleanPerSizeMeas && Object.keys(cleanPerSizeMeas).length > 0 ? { measurements: cleanPerSizeMeas } : {}),
        };
      }),
    };

    try {
      setIsSaving(true);
      let created: Product | undefined;
      if (isEditing && id) {
        if (!loadedProductId) throw new Error('Reload the product before saving.');
        await adminApi.updateProduct(loadedProductId, variantFieldsModified ? { ...payload, ...inventory } : payload);
      } else {
        const newProduct = { ...payload, ...inventory };
        created = dropFlow
          ? await adminApi.createProduct(newProduct, { stageForDrop: true })
          : await adminApi.createProduct(newProduct);
      }
      const removedMedia = [...new Set([...persistedImageUrls, ...newUploadUrls])]
        .filter((url) => !sortedImages.includes(url) && url.includes('/storage/v1/object/public/product-images/'));
      const cleanup = await Promise.allSettled(removedMedia.map((url) => adminApi.deleteMedia(url)));
      const cleanupFailed = cleanup.some((result) => result.status === 'rejected');
      showToast(
        cleanupFailed
          ? `Product ${name} saved. Some unused images could not be removed.`
          : isEditing
            ? `Product ${name} updated successfully.`
            : dropFlow ? `Product ${name} saved as a draft.`
              : `${creationKind === 'brand-new' ? 'Brand new product' : 'Thrift piece'} ${name} added to catalog.`,
        cleanupFailed ? 'info' : 'success',
      );
      try {
        localStorage.removeItem(draftStorageKey);
      } catch {
        // ignore
      }
      setPendingDraft(null);
      setIsDirty(false);
      if (dropFlow && created) dropFlow.onCreated(created);
      else navigateToListing();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Failed to save product.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto p-8 animate-pulse space-y-6">
        <div className="h-8 bg-[#1e2a1c]/10 rounded w-1/3" />
        <div className="h-64 bg-[#1e2a1c]/5 rounded-3xl" />
      </div>
    );
  }

  const STANDARD_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'Free Size', 'One Size'];
  const NUMERIC_SIZES = ['28', '30', '32', '34', '36', '38'];
  const FOOTWEAR_SIZES = ['UK 3', 'UK 4', 'UK 5', 'UK 6', 'UK 7', 'UK 8', 'UK 9', 'UK 10', 'UK 11', 'One Size'];
  const activeConfig = sizeCategory === 'none' ? undefined : CATEGORY_MEASUREMENT_CONFIGS[sizeCategory];
  const isFootwearProduct = sizeCategory === 'footwear' || category === 'footwear' || categories.includes('footwear');
  const activeMeasurementDimensions =
    sizeCategory === 'none'
      ? []
      : activeConfig
        ? [...activeConfig.dimensions]
        : (SIZE_CHARTS[sizeCategory]?.dimensions ?? []);
  const extraEnteredMeasurementKeys =
    sizeCategory === 'none'
      ? []
      : Object.keys(measurementsData).filter((k) => k && !activeMeasurementDimensions.includes(k));
  const PRESET_SIZES = isFootwearProduct ? FOOTWEAR_SIZES : [...STANDARD_SIZES, ...NUMERIC_SIZES];
  const CUSTOM_SELECTED_SIZES = selectedSizes.filter((s) => !PRESET_SIZES.includes(s));
  const ALL_SIZES = [...PRESET_SIZES, ...CUSTOM_SELECTED_SIZES];

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12 animate-in fade-in duration-300">
      {/* Top Navigation Bar */}
      <div className="flex items-center justify-between pb-2 border-b border-[#1e2a1c]/10">
        <button
          type="button"
          onClick={() => {
            if (isDirty && !window.confirm('You have unsaved changes. Leave anyway?')) return;
            if (dropFlow) dropFlow.onBack();
            else navigateToListing();
          }}
          className="flex items-center gap-2 text-xs font-semibold text-[#8b5a3e] hover:text-[#1e2a1c] transition-colors"
        >
          <ArrowLeft className="size-4" />
          <span>{dropFlow ? 'Back to Drop' : 'Back to Products'}</span>
        </button>
        <span className="text-xs uppercase tracking-wider font-bold text-[#1e2a1c]/60">
          {isEditing ? `Editing: ${serialNumber}` : creationKind === 'brand-new' ? 'Add Brand New Product' : creationKind === 'thrifted' ? 'Add Thrifted Product' : 'New Piece'}
        </span>
      </div>

      {pendingDraft && (
        <div
          role="status"
          className="rounded-2xl border border-[#8b5a3e]/30 bg-amber-50/90 px-4 py-3 text-xs text-[#1e2a1c] flex flex-wrap items-center justify-between gap-3 shadow-xs"
        >
          <span>
            Unsaved product draft found{pendingDraft.name ? ` ("${pendingDraft.name}")` : ''}. Would you like to restore it?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRestoreDraft}
              className="px-3 py-1.5 rounded-xl bg-[#1e2a1c] text-[#f8f4e2] font-semibold hover:bg-[#1e2a1c]/90"
            >
              Restore Draft
            </button>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="px-3 py-1.5 rounded-xl border border-[#1e2a1c]/20 bg-white font-semibold hover:bg-[#1e2a1c]/5"
            >
              Discard Draft
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-8" onChange={() => setIsDirty(true)}>
        {/* Section 1: Basic Info */}
        <div className="p-6 sm:p-8 rounded-3xl border border-[#1e2a1c]/10 bg-white/80 shadow-xs space-y-6">
          <div className="flex items-center justify-between border-b border-[#1e2a1c]/10 pb-2">
            <h3 className="font-serif text-lg font-bold text-[#1e2a1c]">
              1. Item Details &amp; Thrift Inventory Code
            </h3>
            <span className="text-xs uppercase tracking-wider font-semibold text-[#8b5a3e]">
              31 Standard Codes
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Inventory Category Code Selector */}
            <div className="sm:col-span-2 p-4 rounded-2xl bg-[#1e2a1c]/5 border border-[#1e2a1c]/10 space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-1">
                <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]">
                  Inventory Category Code *
                </label>
                <span className="text-[0.68rem] text-[#8b5a3e] font-semibold">
                  Auto-prefixes Serial &amp; Silhouette Size Chart
                </span>
              </div>
              <select
                value={categoryCode}
                onChange={(e) => handleCategoryCodeChange(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              >
                {Object.values(INVENTORY_CATEGORIES).map((cat) => (
                  <option key={cat.code} value={cat.code}>
                    [{cat.code}] {cat.name} ({cat.department}) — {cat.sizeChartType ? `Size Chart: ${cat.sizeChartType}` : 'No dimensions chart'}
                  </option>
                ))}
              </select>
              {INVENTORY_CATEGORIES[categoryCode]?.description && (
                <p className="text-[0.7rem] text-[#1e2a1c]/70 italic">
                  {INVENTORY_CATEGORIES[categoryCode].description}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Product Name *
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Vintage Silk Pleated Midi Skirt"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              />
            </div>

            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                  URL Slug *
                </label>
                <button
                  type="button"
                  onClick={() => setAutoSlug((a) => !a)}
                  className="text-[0.68rem] text-[#8b5a3e] underline"
                >
                  {autoSlug ? 'Customize manually' : 'Auto-sync with name'}
                </button>
              </div>
              <input
                type="text"
                required
                value={slug}
                disabled={autoSlug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white/70 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#1e2a1c] disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Serial Number / SKU
              </label>
              <input
                type="text"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value.toUpperCase())}
                placeholder="Auto-generated (e.g. CU-042)"
                className="w-full px-3.5 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs font-mono focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Description &amp; Story
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe fit, fabric composition, feel, and pre-loved vintage origin..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              />
            </div>
          </div>
        </div>

        {/* Section 2: Pricing & Inventory */}
        <div className="p-6 sm:p-8 rounded-3xl border border-[#1e2a1c]/10 bg-white/80 shadow-xs space-y-6">
          <h3 className="font-serif text-lg font-bold text-[#1e2a1c] border-b border-[#1e2a1c]/10 pb-2">
            2. Pricing &amp; Inventory (Stored in Paise)
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Selling Price (₹) *
              </label>
              <WheelSafeNumberInput
                required
                min="0"
                step="0.01"
                value={priceRupees}
                onChange={(e) => setPriceRupees(e.target.value)}
                placeholder="2550"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              />
              <span className="text-[0.68rem] text-[#1e2a1c]/60 mt-1 block">
                {priceRupees ? `Stored as ${Math.round(Number(priceRupees || 0) * 100)} paise` : 'e.g. ₹2,550'}
              </span>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Compare-at / Tag Price (₹)
              </label>
              <WheelSafeNumberInput
                min="0"
                step="0.01"
                value={compareAtPriceRupees}
                onChange={(e) => setCompareAtPriceRupees(e.target.value)}
                placeholder="4500"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[#1e2a1c]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Total Stock
              </label>
              <WheelSafeNumberInput
                required
                min="0"
                readOnly={selectedSizes.length > 1}
                value={stock}
                onChange={(e) => {
                  const raw = e.target.value;
                  setStock(raw);
                  const onlySize = selectedSizes[0];
                  if (selectedSizes.length === 1 && onlySize) {
                    setSizeStocks({ ...sizeStocks, [onlySize]: stockQuantity(raw) });
                  }
                  setVariantFieldsModified(true);
                  setIsDirty(true);
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#1e2a1c] read-only:bg-[#1e2a1c]/5"
              />
              {selectedSizes.length > 1 && (
                <p className="text-[0.65rem] text-[#1e2a1c]/60 mt-1">
                  Auto-summed from per-size stock below.
                </p>
              )}
            </div>
          </div>

          {/* Sizes & Per-Size Allocation */}
          <div className="space-y-3 pt-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80">
              Sizes Available &amp; Per-Size Stock
            </label>
            <div className="flex flex-wrap gap-2">
              {ALL_SIZES.map((sz) => {
                const isSelected = selectedSizes.includes(sz);
                return (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => toggleSize(sz)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${isSelected
                      ? 'bg-[#1e2a1c] text-[#f8f4e2] shadow-xs'
                      : 'bg-[#1e2a1c]/5 text-[#1e2a1c] hover:bg-[#1e2a1c]/10'
                      }`}
                  >
                    {sz} {isSelected && '✓'}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={customSizeInput}
                onChange={(e) => setCustomSizeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomSize();
                  }
                }}
                placeholder="Custom size (e.g. UK 6, S-M, 40)"
                className="px-3 py-1.5 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none focus:ring-1 focus:ring-[#1e2a1c]"
              />
              <button
                type="button"
                onClick={handleAddCustomSize}
                className="px-3 py-1.5 rounded-xl bg-[#8b5a3e] text-[#f8f4e2] text-xs font-semibold hover:bg-[#8b5a3e]/90 transition-colors"
              >
                Add Size
              </button>
            </div>

            {selectedSizes.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
                {selectedSizes.map((sz) => (
                  <div key={sz} className="p-3 rounded-xl border border-[#1e2a1c]/10 bg-[#1e2a1c]/5 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-[#8b5a3e]">Size {sz}</span>
                      <button
                        type="button"
                        onClick={() => toggleSize(sz)}
                        className="text-[0.65rem] text-red-700 hover:underline font-semibold"
                      >
                        Remove
                      </button>
                    </div>
                    <div>
                      <label className="block text-[0.65rem] font-semibold text-[#1e2a1c]/70 mb-0.5">Stock</label>
                      <WheelSafeNumberInput
                        min="0"
                        value={sizeStocks[sz] ?? 0}
                        onChange={(e) => {
                          updateSizeSelection(selectedSizes, { ...sizeStocks, [sz]: stockQuantity(e.target.value) });
                        }}
                        className="w-full px-2 py-1 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs font-semibold"
                      />
                    </div>
                    {activeMeasurementDimensions.length > 0 && (
                      <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#1e2a1c]/10">
                        {activeMeasurementDimensions.map((dim) => (
                          <div key={dim}>
                            <label className="block text-[0.6rem] uppercase font-bold text-[#1e2a1c]/60">
                              {dim}
                            </label>
                            <input
                              type="text"
                              value={variantMeasurements[sz]?.[dim] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setVariantMeasurements((prev) => ({
                                  ...prev,
                                  [sz]: { ...(prev[sz] || {}), [dim]: val },
                                }));
                                setVariantFieldsModified(true);
                                setIsDirty(true);
                              }}
                              placeholder={measurementsData[dim] || (sizeCategory === 'item-dimensions' ? 'cm / in' : 'in')}
                              className="w-full px-1.5 py-0.5 rounded border border-[#1e2a1c]/15 bg-white text-[0.68rem] font-mono"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Exact Measurements (Clothing, Footwear, Item Dimensions, or Not Applicable) */}
            <div className="pt-4 border-t border-[#1e2a1c]/10 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#1e2a1c]">
                  <Ruler className="size-4 text-[#8b5a3e]" />
                  <span>
                    {sizeCategory === 'footwear'
                      ? 'Exact Footwear Measurements (Inches)'
                      : sizeCategory === 'item-dimensions'
                        ? 'Exact Item Dimensions (Inches / cm)'
                        : sizeCategory === 'none'
                          ? 'Measurements & Fit Guide'
                          : 'Exact Flat-Lay Garment Measurements (Inches)'}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor="product-silhouette-select" className="text-[0.68rem] text-[#1e2a1c]/70 font-medium">
                    Silhouette:
                  </label>
                  <select
                    id="product-silhouette-select"
                    value={sizeCategory}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setSizeCategory(nextVal);
                      if (nextVal === 'none') {
                        setMeasurementsData({});
                        setMeasurementsModified(true);
                        setVariantMeasurements({});
                      }
                      setIsDirty(true);
                    }}
                    className="px-2 py-1 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs font-semibold"
                  >
                    <option value="top-bralette">Tops &amp; Shirts (Bust, Underbust, Waist, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="kurti">Kurti (Bust, Waist, Hip, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="womens-bottomwear">Women&apos;s Bottomwear (Waist, Hip, Rise, Inseam, Outseam, Leg Opening, Length)</option>
                    <option value="dress">Dresses &amp; One-Pieces (Bust, Waist, Hip, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="co-ord-set">Co-ord Sets (Top &amp; Bottomwear Measurements)</option>
                    <option value="saree">Saree (Saree Length, Saree Width)</option>
                    <option value="blouse">Blouse (Bust, Underbust, Waist, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="saree-blouse">Saree &amp; Blouse Set (Saree + Blouse Measurements)</option>
                    <option value="skirt">Skirts &amp; Shorts (Waist, Hip, Length, Leg Opening)</option>
                    <option value="women-blazer">Women&apos;s Outerwear &amp; Blazers (Bust, Waist, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="mens-blazer">Men&apos;s / Unisex Shirts &amp; Blazers (Chest, Waist, Shoulder, Armhole, Sleeve Length, Length)</option>
                    <option value="mens-pants">Men&apos;s / Unisex Bottomwear (Waist, Hip, Rise, Inseam, Outseam, Leg Opening, Length)</option>
                    <option value="footwear">Footwear (Insole, Width, Ball Width, Heel, Shaft)</option>
                    <option value="handbag">Handbags &amp; Accessories (Width, Height, Depth, Strap Drop, Length)</option>
                    <option value="item-dimensions">Item Dimensions (Length, Width, Height)</option>
                    <option value="none">Not applicable / No measurements</option>
                  </select>
                </div>
              </div>

              {sizeCategory === 'none' ? (
                <p className="rounded-2xl border border-[#1e2a1c]/10 bg-[#faf7ee] px-3.5 py-2.5 text-xs text-[#1e2a1c]/75">
                  No garment measurements required for this item type. The clothing Size Guide link will stay hidden on its storefront page.
                </p>
              ) : activeMeasurementDimensions.length > 0 && (
                <div className="space-y-4 bg-[#faf7ee] p-3.5 rounded-2xl border border-[#1e2a1c]/10">
                  {activeConfig?.groups && activeConfig.groups.length > 0 ? (
                    activeConfig.groups.map((group) => (
                      <div key={group.id} className="space-y-2">
                        <p className="text-[0.68rem] font-bold uppercase tracking-wider text-[#8b5a3e]">
                          {group.label}
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                          {group.keys.map((dim) => {
                            const fieldMeta = MEASUREMENT_FIELDS[dim];
                            const unit = fieldMeta?.defaultUnit ?? 'in';
                            return (
                              <div key={dim} className="space-y-1">
                                <label className="block text-[0.68rem] font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                                  {fieldMeta?.label ?? dim} ({unit})
                                </label>
                                <input
                                  type="text"
                                  value={measurementsData[dim] || ''}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setMeasurementsData((prev) => ({ ...prev, [dim]: val }));
                                    setMeasurementsModified(true);
                                    setIsDirty(true);
                                  }}
                                  placeholder={`e.g. ${unit === 'm' ? '5.5' : '34'}`}
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs font-mono font-medium focus:outline-none focus:ring-1 focus:ring-[#1e2a1c]"
                                />
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {activeMeasurementDimensions.map((dim) => {
                        const fieldMeta = MEASUREMENT_FIELDS[dim];
                        const unit = sizeCategory === 'item-dimensions' ? 'in/cm' : (fieldMeta?.defaultUnit ?? 'in');
                        const dimPlaceholder =
                          dim === 'Insole Length' ? 'e.g. 9.5' :
                          dim === 'Ball Width' ? 'e.g. 3.5' :
                          dim === 'Heel Height' ? 'e.g. 1.5' :
                          dim === 'Shaft Height' ? 'e.g. 5' :
                          sizeCategory === 'item-dimensions' ? 'e.g. 12' :
                          unit === 'm' ? 'e.g. 5.5' : 'e.g. 34';
                        return (
                          <div key={dim} className="space-y-1">
                            <label className="block text-[0.68rem] font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                              {fieldMeta?.label ?? dim} ({unit})
                            </label>
                            <input
                              type="text"
                              value={measurementsData[dim] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMeasurementsData((prev) => ({ ...prev, [dim]: val }));
                                setMeasurementsModified(true);
                                setIsDirty(true);
                              }}
                              placeholder={dimPlaceholder}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs font-mono font-medium focus:outline-none focus:ring-1 focus:ring-[#1e2a1c]"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {extraEnteredMeasurementKeys.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-[#1e2a1c]/10">
                      <p className="text-[0.65rem] font-bold uppercase tracking-wider text-[#1e2a1c]/65">
                        Additional Saved Measurements
                      </p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        {extraEnteredMeasurementKeys.map((dim) => (
                          <div key={dim} className="space-y-1">
                            <label className="block text-[0.68rem] font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                              {dim}
                            </label>
                            <input
                              type="text"
                              value={measurementsData[dim] || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMeasurementsData((prev) => ({ ...prev, [dim]: val }));
                                setMeasurementsModified(true);
                                setIsDirty(true);
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs font-mono font-medium focus:outline-none focus:ring-1 focus:ring-[#1e2a1c]"
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Section 3: Photos (Drag, Reorder, Cover, Required Alt Text) */}
        <div className="p-6 sm:p-8 rounded-3xl border border-[#1e2a1c]/10 bg-white/80 shadow-xs space-y-6">
          <div className="flex items-center justify-between border-b border-[#1e2a1c]/10 pb-2">
            <div>
              <h3 className="font-serif text-lg font-bold text-[#1e2a1c]">3. Product Photography</h3>
              <p className="text-xs text-[#1e2a1c]/70">
                Rule: Hanging garments, flat lays, close-ups only. Zero person photos.
              </p>
            </div>
            <label className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#1e2a1c] text-[#f8f4e2] text-xs font-semibold cursor-pointer hover:bg-[#1e2a1c]/90 transition-all shadow-xs">
              <UploadCloud className="size-4" />
              <span>{isUploading ? 'Uploading...' : 'Upload Photos'}</span>
              <input
                type="file"
                multiple
                accept="image/png, image/jpeg, image/webp"
                onChange={handleFileUpload}
                disabled={isUploading}
                className="hidden"
              />
            </label>
          </div>

          {images.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-dashed border-[#1e2a1c]/20 bg-[#1e2a1c]/5 text-xs text-[#1e2a1c]/70">
              No photos added. Upload clean flat-lay or hanging garment photos (WebP, PNG, JPEG).
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {images.map((img, idx) => (
                <div
                  key={img.url + idx}
                  className={`p-3 rounded-2xl border transition-all space-y-2 relative bg-[#fcfbf7] ${img.isCover ? 'border-[#1e2a1c] ring-2 ring-[#1e2a1c]/20' : 'border-[#1e2a1c]/15'
                    }`}
                >
                  <div className={`relative ${category === 'thrifted-treasure' ? 'aspect-square' : 'aspect-[4/5]'} rounded-xl overflow-hidden bg-stone-100 border border-[#1e2a1c]/10`}>
                    <img
                      src={img.url}
                      alt={img.altText}
                      className={`size-full object-cover ${defaultFocusY === 0 ? 'object-top' : 'object-center'}`}
                      style={getPreviewFramingStyle(img)}
                    />
                    {img.isCover && (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#1e2a1c] text-[#f8f4e2] text-[0.65rem] font-bold uppercase tracking-wider shadow-xs flex items-center gap-1">
                        <Star className="size-3 fill-current" /> Cover
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRemoveImage(idx)}
                      className="absolute top-2 right-2 p-1 rounded-full bg-red-600 text-white shadow-xs hover:bg-red-700"
                      title="Remove image"
                    >
                      <X className="size-3" />
                    </button>
                    <a
                      href={img.originalUrl ?? img.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`View original image ${idx + 1}`}
                      className="absolute bottom-2 right-2 inline-flex min-h-9 items-center gap-1 rounded-full bg-card/95 px-2.5 py-1 text-[0.65rem] font-semibold text-cocoa shadow-xs"
                    >
                      <ExternalLink className="size-3" />
                      Original
                    </a>
                  </div>

                  {/* Required Alt Text */}
                  <div>
                    <label className="block text-[0.65rem] font-bold uppercase tracking-wider text-[#8b5a3e] mb-0.5">
                      Alt Text * (Accessibility)
                    </label>
                    <input
                      type="text"
                      required
                      value={img.altText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setImages((prev) =>
                          prev.map((it, i) => (i === idx ? { ...it, altText: val } : it)),
                        );
                      }}
                      placeholder="e.g. Flat-lay photo of denim jacket"
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[#1e2a1c]/20 bg-white text-xs"
                    />
                  </div>
                  <fieldset className="space-y-2 border-t border-[#1e2a1c]/10 pt-2">
                    <legend className="text-[0.65rem] font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                      Storefront framing
                    </legend>
                    <label className="block text-[0.65rem] text-[#1e2a1c]/75">
                      Horizontal position: {img.focusX ?? 50}%
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value={img.focusX ?? 50}
                        aria-label={`Image ${idx + 1} horizontal framing`}
                        onChange={(e) => updateImageFraming(idx, 'focusX', Number(e.target.value))}
                        className="mt-1 block w-full accent-primary"
                      />
                    </label>
                    <label className="block text-[0.65rem] text-[#1e2a1c]/75">
                      Vertical position: {img.focusY ?? defaultFocusY}%
                      <input
                        type="range"
                        min="0"
                        max="100"
                        step="1"
                        value={img.focusY ?? defaultFocusY}
                        aria-label={`Image ${idx + 1} vertical framing`}
                        onChange={(e) => updateImageFraming(idx, 'focusY', Number(e.target.value))}
                        className="mt-1 block w-full accent-primary"
                      />
                    </label>
                    <label className="block text-[0.65rem] text-[#1e2a1c]/75">
                      Zoom: {(img.zoom ?? 1).toFixed(2)}×
                      <input
                        type="range"
                        min="1"
                        max="2"
                        step="0.05"
                        value={img.zoom ?? 1}
                        aria-label={`Image ${idx + 1} framing zoom`}
                        onChange={(e) => updateImageFraming(idx, 'zoom', Number(e.target.value))}
                        className="mt-1 block w-full accent-primary"
                      />
                    </label>
                  </fieldset>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Section 4: Classification & Visibility */}
        <div className="p-6 sm:p-8 rounded-3xl border border-[#1e2a1c]/10 bg-white/80 shadow-xs space-y-6">
          <h3 className="font-serif text-lg font-bold text-[#1e2a1c] border-b border-[#1e2a1c]/10 pb-2">
            4. Taxonomy, Highlights &amp; Publishing
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                  Categories * <span className="font-normal normal-case text-[#1e2a1c]/60">(Select one or more)</span>
                </label>
                <span className="text-[0.68rem] font-semibold text-[#8b5a3e]">
                  {categories.length} selected
                </span>
              </div>

              {/* Selected category chips */}
              <div className="flex flex-wrap gap-1.5" aria-label="Selected categories">
                {categories.map((catSlug, idx) => (
                  <span
                    key={catSlug}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#1e2a1c]/20 bg-[#1e2a1c] px-3 py-1 text-[0.72rem] font-semibold text-[#f8f4e2]"
                  >
                    <span>{PRODUCT_CATEGORY_LABEL_MAP[catSlug] || catSlug}</span>
                    {idx === 0 && (
                      <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[0.6rem] uppercase tracking-wider">
                        Primary
                      </span>
                    )}
                    {categories.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = categories.filter((c) => c !== catSlug);
                          if (next.length > 0) {
                            setCategories(next);
                            setCategory(next[0]!);
                            setIsDirty(true);
                          }
                        }}
                        aria-label={`Remove ${PRODUCT_CATEGORY_LABEL_MAP[catSlug] || catSlug}`}
                        className="ml-0.5 rounded-full p-0.5 hover:bg-white/20"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>

              {/* Multi-select checkbox grid */}
              <div
                role="group"
                aria-label="Product categories"
                className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 rounded-2xl border border-[#1e2a1c]/15 bg-white/70 p-3"
              >
                {PRODUCT_CATEGORY_OPTIONS.map((opt) => {
                  const checked = categories.includes(opt.value);
                  return (
                    <label
                      key={opt.value}
                      className={`flex cursor-pointer items-center gap-2 rounded-xl border px-2.5 py-2 text-xs font-medium transition-colors ${checked
                          ? 'border-[#1e2a1c] bg-[#1e2a1c]/8 text-[#1e2a1c] font-semibold'
                          : 'border-[#1e2a1c]/10 bg-white text-[#1e2a1c]/75 hover:border-[#1e2a1c]/30'
                        }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          if (checked) {
                            if (categories.length <= 1) {
                              showToast('A product must belong to at least one category.', 'info');
                              return;
                            }
                            const next = categories.filter((c) => c !== opt.value);
                            setCategories(next);
                            setCategory(next[0]!);
                          } else {
                            const next = [...categories, opt.value];
                            setCategories(next);
                            setCategory(next[0]!);
                            if (
                              opt.value === 'footwear' &&
                              !next.some((c) => ['menswear', 'womens-one-piece', 'womenswear', 'tops', 'bottoms', 'dresses', 'outerwear'].includes(c))
                            ) {
                              setSizeCategory('footwear');
                            } else if (
                              opt.value === 'thrifted-treasure' &&
                              sizeCategory === 'top-bralette' &&
                              Object.values(measurementsData).every((v) => !v?.trim())
                            ) {
                              setSizeCategory('none');
                            }
                          }
                          setIsDirty(true);
                        }}
                        className="rounded border-[#1e2a1c]/30 text-[#1e2a1c]"
                      />
                      <span className="truncate">{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Subcategory
              </label>
              <input
                type="text"
                value={subcategory}
                onChange={(e) => setSubcategory(e.target.value)}
                placeholder={
                  category === 'thrifted-treasure' || categories.includes('thrifted-treasure')
                    ? `e.g. ${THRIFTED_TREASURE_SUBCATEGORIES.join(', ')}`
                    : 'e.g. Corsets, Co-ords, Knitwear'
                }
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none"
              />
              {(category === 'thrifted-treasure' || categories.includes('thrifted-treasure')) && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {THRIFTED_TREASURE_SUBCATEGORIES.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setSubcategory(preset);
                        setIsDirty(true);
                      }}
                      className={`px-2 py-0.5 rounded-full text-[0.65rem] font-semibold border transition-colors ${subcategory === preset
                          ? 'bg-[#1e2a1c] text-[#f8f4e2] border-[#1e2a1c]'
                          : 'bg-[#1e2a1c]/5 text-[#1e2a1c] border-[#1e2a1c]/15 hover:bg-[#1e2a1c]/10'
                        }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="product-classification-select" className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Classification
              </label>
              <select
                id="product-classification-select"
                value={productType}
                onChange={(e) => {
                  setProductType(e.target.value);
                  setProductTypeModified(true);
                  setIsDirty(true);
                }}
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs font-semibold focus:outline-none"
              >
                <option value="Pre-Loved">Pre-Loved (Curated Thrift)</option>
                <option value="Fresh Find">Fresh Find (Brand New)</option>
                <option value="Handcrafted">Handcrafted</option>
                <option value="Rental">Rental</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Condition
              </label>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs font-semibold focus:outline-none"
              >
                {creationType !== 'Pre-Loved' && <>
                  <option value="Brand New">Brand New</option>
                  <option value="New With Tags">New With Tags</option>
                  <option value="New Without Tags">New Without Tags</option>
                </>}
                {creationType !== 'Fresh Find' && <>
                  <option value="Mint">Mint (Like New)</option>
                  <option value="Gently Used">Gently Used</option>
                  <option value="Vintage Wear">Vintage Wear (Character)</option>
                  <option value="Minor Defects">Minor Defects (Minor Imperfections)</option>
                  {creationType === undefined && <option value="Artisan Made">Artisan Made</option>}
                </>}
              </select>
              {condition === 'Minor Defects' && (
                <div className="mt-2">
                  <label className="block text-[0.7rem] font-semibold text-[#1e2a1c]/75 mb-1">
                    Defect Description (Optional)
                  </label>
                  <input
                    type="text"
                    value={makerNote}
                    onChange={(e) => {
                      setMakerNote(e.target.value);
                      setIsDirty(true);
                    }}
                    placeholder="e.g. Small faint mark near left cuff, missing spare button"
                    maxLength={2000}
                    className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none"
                  />
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Badge / Ribbon
              </label>
              <input
                type="text"
                value={badge}
                onChange={(e) => setBadge(e.target.value)}
                placeholder="e.g. Rare 90s, Pure Silk"
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80">
                  Inventory &amp; Storefront Status
                </label>
                {INVENTORY_STATUSES[status as InventoryStatusCode] && (
                  <span
                    style={{
                      backgroundColor: INVENTORY_STATUSES[status as InventoryStatusCode].bgColor,
                      color: INVENTORY_STATUSES[status as InventoryStatusCode].textColor,
                      borderColor: INVENTORY_STATUSES[status as InventoryStatusCode].borderColor,
                    }}
                    className="text-[0.65rem] font-bold px-2 py-0.5 rounded border uppercase"
                  >
                    {INVENTORY_STATUSES[status as InventoryStatusCode].badgeText}
                  </span>
                )}
              </div>
              <select
                value={status}
                disabled={Boolean(dropFlow)}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs font-semibold focus:outline-none"
              >
                <option value="AVAILABLE">AVAILABLE — In Stock / Active</option>
                <option value="SOLD">SOLD — Sold Out (Light Green)</option>
                <option value="BOOKED">BOOKED — Reserved (Orange / Peach)</option>
                <option value="EXCHANGE_BARTER">EXCHANGE_BARTER — Circular Swap (Blue)</option>
                <option value="RENT">RENT — Rental Statements (Magenta / Pink)</option>
                <option value="NEED_ATTENTION">NEED_ATTENTION — Under Repair (Grey, Hidden)</option>
                <option value="MISSING">MISSING — Missing from Rack (Red, Hidden)</option>
                <option value="DRAFT">DRAFT — Draft (Admin only)</option>
                <option value="ARCHIVED">ARCHIVED — Soft Deleted</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#1e2a1c]/80 mb-1">
                Tags (Comma separated)
              </label>
              <input
                type="text"
                value={tagsStr}
                onChange={(e) => setTagsStr(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#1e2a1c]/20 bg-white text-xs focus:outline-none"
              />
            </div>
          </div>

          {/* Featured & Chest Pick Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[#1e2a1c]/10">
            <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-[#1e2a1c]/15 bg-[#1e2a1c]/5 cursor-pointer">
              <input
                type="checkbox"
                checked={featured}
                onChange={(e) => setFeatured(e.target.checked)}
                className="mt-1 size-4 accent-[#1e2a1c]"
              />
              <div>
                <span className="font-bold text-xs text-[#1e2a1c] block">Featured Product</span>
                <span className="text-[0.68rem] text-[#1e2a1c]/70 block">
                  Shown in curated storefront highlight rails.
                </span>
              </div>
            </label>

            <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-[#1e2a1c]/15 bg-[#1e2a1c]/5 cursor-pointer">
              <input
                type="checkbox"
                checked={chestPick}
                onChange={(e) => setChestPick(e.target.checked)}
                className="mt-1 size-4 accent-[#1e2a1c]"
              />
              <div>
                <span className="font-bold text-xs text-[#1e2a1c] flex items-center gap-1">
                  <Sparkles className="size-3 text-[#8b5a3e]" />
                  Treasure Chest Pick (Homepage 3D)
                </span>
                <span className="text-[0.68rem] text-[#1e2a1c]/70 block">
                  Select as one of the 4–6 animated treasure chest cards on the homepage hero.
                </span>
              </div>
            </label>
          </div>
        </div>

        {/* Submit Action Bar */}
        <div className="p-4 rounded-2xl bg-[#1e2a1c] text-[#f8f4e2] flex items-center justify-between shadow-lg sticky bottom-20 md:bottom-6 z-30">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (isDirty && !window.confirm('You have unsaved changes. Leave anyway?')) return;
                handleDiscardDraft();
                if (dropFlow) dropFlow.onBack();
                else navigateToListing();
              }}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold"
            >
              Cancel
            </button>
          </div>

          <button
            type="submit"
            disabled={isSaving}
            className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#f8f4e2] text-[#1e2a1c] text-xs font-bold hover:bg-white active:scale-95 transition-all shadow-sm disabled:opacity-50"
          >
            <Save className="size-4" />
            <span>{isSaving ? 'Saving...' : dropFlow ? 'Create Draft Product' : isEditing ? 'Save Changes' : 'Publish to Catalog'}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

export default ProductFormPage;
