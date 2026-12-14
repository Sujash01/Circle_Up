import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ruler, X, Info } from 'lucide-react';
import {
  buildMeasurementDisplaySections,
  CATEGORY_MEASUREMENT_CONFIGS,
  resolveMeasurementConfig,
  sanitizeMeasurementsData,
  SIZE_CHARTS,
  resolveSizeChartForCategory,
  type SizeChartDefinition,
} from '@circleup/shared';
import { cn } from '@/lib/utils';

interface SizeGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
  categoryCode?: string;
  categorySlug?: string;
  subcategory?: string;
  sizeCategory?: string;
  productName?: string;
  measurementsData?: Record<string, string>;
  measurementsText?: string;
  selectedVariantLabel?: string;
  variantMeasurements?: Record<string, string>;
}

const CHART_TABS: Array<{ id: string; label: string }> = [
  { id: 'women-blazer', label: 'Women Blazer' },
  { id: 'mens-blazer', label: "Men's Blazer" },
  { id: 'top-bralette', label: 'Tops & Shirts' },
  { id: 'kurti', label: 'Kurti' },
  { id: 'womens-bottomwear', label: "Women's Bottoms" },
  { id: 'blouse', label: 'Blouse' },
  { id: 'dress', label: 'Dresses' },
  { id: 'skirt', label: 'Skirts & Shorts' },
  { id: 'mens-pants', label: "Men's Pants" },
  { id: 'co-ord-set', label: 'Co-ord Sets' },
  { id: 'saree-blouse', label: 'Saree & Blouse' },
  { id: 'handbag', label: 'Handbags' },
  { id: 'footwear', label: 'Footwear' },
];

export function SizeGuideModal({
  isOpen,
  onClose,
  categoryCode,
  categorySlug,
  subcategory,
  sizeCategory,
  productName,
  measurementsData,
  measurementsText,
  selectedVariantLabel,
  variantMeasurements,
}: SizeGuideModalProps) {
  const initialResolved =
    resolveMeasurementConfig({ sizeCategory, categoryCode, categorySlug, subcategory })?.id ||
    resolveSizeChartForCategory(categoryCode || categorySlug || '')?.id ||
    'women-blazer';
  const [activeChartId, setActiveChartId] = useState<string>(initialResolved);
  const activeTabRef = useRef<HTMLButtonElement>(null);

  // Sync active chart when modal opens with a specific item
  useEffect(() => {
    if (isOpen) {
      const resolved =
        resolveMeasurementConfig({ sizeCategory, categoryCode, categorySlug, subcategory }) ||
        resolveSizeChartForCategory(categoryCode || categorySlug || '');
      if (resolved && resolved.id) {
        setActiveChartId(resolved.id);
      }
    }
  }, [isOpen, sizeCategory, categoryCode, categorySlug, subcategory]);

  useEffect(() => {
    if (isOpen) {
      activeTabRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }, [activeChartId, isOpen]);

  // Handle ESC key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  const effectiveMeasurementConfig = useMemo(
    () =>
      CATEGORY_MEASUREMENT_CONFIGS[activeChartId] ||
      resolveMeasurementConfig({ sizeCategory, categoryCode, categorySlug, subcategory }),
    [activeChartId, sizeCategory, categoryCode, categorySlug, subcategory],
  );
  const mergedPieceMeasurements = useMemo(() => {
    const base = sanitizeMeasurementsData(measurementsData);
    const variantSpecific = sanitizeMeasurementsData(variantMeasurements);
    return { ...base, ...variantSpecific };
  }, [measurementsData, variantMeasurements]);
  const pieceMeasurementSections = useMemo(
    () =>
      buildMeasurementDisplaySections(
        mergedPieceMeasurements,
        effectiveMeasurementConfig,
        measurementsText,
      ),
    [mergedPieceMeasurements, effectiveMeasurementConfig, measurementsText],
  );

  if (!isOpen) return null;
  if (typeof document === 'undefined') return null;

  const activeChart: SizeChartDefinition | undefined = SIZE_CHARTS[activeChartId];
  const hasExactMeasurements = pieceMeasurementSections.length > 0;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="size-guide-title"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 bg-black/75 backdrop-blur-sm animate-in fade-in duration-200 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="relative my-auto w-full max-w-3xl max-h-[88vh] overflow-y-auto bg-[#faf7ee] border border-[#1e2a1c]/20 shadow-2xl rounded-2xl p-6 sm:p-8 space-y-6 text-[#2c221e]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between border-b border-[#1e2a1c]/15 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs uppercase tracking-widest text-[#8b5a3e] font-semibold">
              <Ruler className="size-4" />
              <span>Official CircleUp Sizing System</span>
            </div>
            <h2 id="size-guide-title" className="font-display text-2xl sm:text-3xl text-[#1e2a1c]">
              Size &amp; Measurement Guide
            </h2>
            {productName && (
              <p className="text-xs text-[#2c221e]/70">
                Sizing reference for: <span className="font-medium text-[#1e2a1c]">{productName}</span>
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close size guide"
            className="p-2 rounded-full text-[#2c221e]/60 hover:text-[#1e2a1c] hover:bg-[#1e2a1c]/10 transition-colors"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Actual Garment Measurements Callout (distinct from general reference charts) */}
        {(hasExactMeasurements || measurementsText) && (
          <div className="rounded-xl border border-[#1e2a1c]/20 bg-[#f0ebd9] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold uppercase tracking-wider text-[#1e2a1c]">
              <div className="flex items-center gap-2">
                <span className="size-2 rounded-full bg-[#1e2a1c]" />
                <span>
                  Actual {activeChartId === 'footwear' ? 'Footwear' : 'Garment'} Measurements for This Piece
                  {selectedVariantLabel ? ` (${selectedVariantLabel})` : ''}
                </span>
              </div>
              <span className="text-[0.65rem] font-semibold normal-case text-[#8b5a3e]">
                Measured directly on this item
              </span>
            </div>
            {hasExactMeasurements ? (
              <div className="space-y-3 pt-1">
                {pieceMeasurementSections.map((section) => (
                  <div key={section.id} className="space-y-1.5">
                    {section.title && (
                      <p className="text-[0.68rem] font-bold uppercase tracking-wider text-[#8b5a3e]">
                        {section.title}
                      </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {section.entries.map((entry) => (
                        <div key={entry.key} className="bg-white/85 p-2.5 rounded-lg border border-[#1e2a1c]/10 text-center">
                          <span className="block text-[0.68rem] uppercase font-bold text-[#8b5a3e] tracking-wider">
                            {entry.label}
                          </span>
                          <span className="font-mono text-sm font-bold text-[#1e2a1c]">
                            {entry.formattedValue}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                {measurementsText && (
                  <p className="font-mono text-[0.7rem] text-[#1e2a1c]/75 bg-white/60 px-2.5 py-1.5 rounded-lg">
                    {measurementsText}
                  </p>
                )}
              </div>
            ) : (
              <p className="font-mono text-xs text-[#1e2a1c] bg-white/70 p-2.5 rounded-lg">
                {measurementsText}
              </p>
            )}
          </div>
        )}

        {/* Tab switcher across measurement categories */}
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold uppercase tracking-wider text-[#8b5a3e]">
              General Category Measurement Guide
            </span>
            <span className="text-[0.72rem] text-[#2c221e]/60 italic">Measurements in inches (in), unless marked as a shoe size</span>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
            {CHART_TABS.map((tab) => {
              const isActive = activeChartId === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  ref={isActive ? activeTabRef : undefined}
                  onClick={() => setActiveChartId(tab.id)}
                  aria-pressed={isActive}
                  className={cn(
                    'px-3.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors border',
                    isActive
                      ? 'bg-[#1e2a1c] text-[#faf7ee] border-[#1e2a1c] shadow-xs'
                      : 'bg-white/60 text-[#2c221e] border-[#1e2a1c]/15 hover:border-[#1e2a1c]/40',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Reference Size Table (only for categories that have a standard size chart) */}
        {activeChart && activeChart.rows.length > 0 && (
          <div className="border border-[#1e2a1c]/15 rounded-xl overflow-hidden bg-white/90 shadow-xs">
            <div className="bg-[#e9e3cf] px-4 py-2.5 border-b border-[#1e2a1c]/15 flex items-center justify-between flex-wrap gap-2">
              <h3 className="font-serif text-sm font-bold text-[#1e2a1c]">
                {activeChart.title}
              </h3>
              <span className="text-[0.72rem] text-[#8b5a3e] font-medium">
                Fits: {activeChart.targetGarments}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="bg-[#f5f0df] text-[#1e2a1c] border-b border-[#1e2a1c]/15 uppercase font-bold tracking-wider text-[0.7rem]">
                    <th className="py-2.5 px-4 font-bold border-r border-[#1e2a1c]/10">Size Tag</th>
                    {activeChart.dimensions.map((dim) => (
                      <th key={dim} className="py-2.5 px-4 font-bold border-r border-[#1e2a1c]/10 last:border-r-0">
                        {dim} (in)
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1e2a1c]/10">
                  {activeChart.rows.map((row, idx) => (
                    <tr
                      key={row.size}
                      className={cn(
                        'hover:bg-[#faf6ea] transition-colors',
                        idx % 2 === 1 && 'bg-[#faf8f2]',
                      )}
                    >
                      <td className="py-2.5 px-4 font-bold text-[#1e2a1c] border-r border-[#1e2a1c]/10">
                        <span className="inline-block px-2 py-0.5 rounded-sm bg-[#1e2a1c]/10 font-mono text-xs">
                          {row.size}
                        </span>
                      </td>
                      {activeChart.dimensions.map((dim) => (
                        <td key={dim} className="py-2.5 px-4 font-mono text-[#2c221e] border-r border-[#1e2a1c]/10 last:border-r-0">
                          {row[dim] || '—'}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Measurement tips */}
        <div className="border-t border-[#1e2a1c]/15 pt-4 space-y-3">
          {(!activeChart || activeChart.rows.length === 0) && (
            <h3 className="font-serif text-lg font-bold text-[#1e2a1c]">
              {effectiveMeasurementConfig?.title || activeChart?.title || 'Measurement Guide'}
            </h3>
          )}
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#8b5a3e]">
            <Info className="size-4" />
            <span>
              {effectiveMeasurementConfig?.howToMeasureTitle ||
                (activeChartId === 'footwear' ? 'How to Measure Footwear' : 'How to Measure Flat Garments')}
            </span>
          </div>

          {activeChartId === 'footwear' ? (
            <p className="text-xs leading-relaxed text-[#2c221e]/85">
              Record the tagged UK, EU, or US size separately. Measure the insole from heel to toe, the widest part of the sole, the heel from the ground to the heel seat, and boot shaft height from the top of the heel.
            </p>
          ) : effectiveMeasurementConfig ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs leading-relaxed text-[#2c221e]/85">
              {effectiveMeasurementConfig.howToMeasureSteps.map((step) => (
                <div key={step.label} className="bg-white/60 p-3 rounded-lg border border-[#1e2a1c]/10 space-y-1">
                  <span className="font-bold text-[#1e2a1c] block">{step.label}</span>
                  <p>{step.instruction}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs leading-relaxed text-[#2c221e]/85">
                <div className="bg-white/60 p-3 rounded-lg border border-[#1e2a1c]/10 space-y-1">
                  <span className="font-bold text-[#1e2a1c] block">Chest / Bust</span>
                  <p>Lay garment completely flat. Measure armpit seam to armpit seam straight across, then multiply by two.</p>
                </div>
                <div className="bg-white/60 p-3 rounded-lg border border-[#1e2a1c]/10 space-y-1">
                  <span className="font-bold text-[#1e2a1c] block">Waist &amp; Hip</span>
                  <p>For trousers and skirts, measure straight across the waistband and widest hip point, then multiply by two.</p>
                </div>
                <div className="bg-white/60 p-3 rounded-lg border border-[#1e2a1c]/10 space-y-1">
                  <span className="font-bold text-[#1e2a1c] block">Shoulder &amp; Sleeve</span>
                  <p>Shoulder: seam to seam across back. Sleeve: shoulder seam down outer sleeve to finished cuff edge.</p>
                </div>
              </div>
              <p className="text-[0.72rem] text-[#2c221e]/70 italic border-l-2 border-[#8b5a3e] pl-3 py-0.5">
                Note: Garment tags may vary from contemporary fast-fashion sizing due to era shrinkage and tailored cuts. For best fit, compare these inches against your best-fitting personal garment.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-xs font-bold uppercase tracking-wider bg-[#1e2a1c] text-[#faf7ee] hover:bg-[#2e3f2c] transition-colors rounded-lg"
          >
            Got it, Close Guide
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
