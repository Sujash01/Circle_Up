import type { ReactEventHandler, ReactNode } from 'react';
import type { ProductImage } from '@circleup/shared';
import { cn } from '@/lib/utils';

export type ProductImageRatio = 'square' | '4/5' | '4/4.5' | '4/4.3' | '4/4.2';
export type ProductImageRounded = 'xl' | '2xl' | 'lg' | 'none';

const RATIO_CLASS_MAP: Record<ProductImageRatio, string> = {
  square: 'aspect-square',
  '4/5': 'aspect-[4/5]',
  '4/4.5': 'aspect-[4/4.5]',
  '4/4.3': 'aspect-[4/4.3]',
  '4/4.2': 'aspect-[4/4.2]',
};

const ROUNDED_CLASS_MAP: Record<ProductImageRounded, string> = {
  xl: 'rounded-xl',
  '2xl': 'rounded-2xl',
  lg: 'rounded-lg',
  none: '',
};

export interface ProductImageFrameProps {
  src?: string;
  alt: string;
  ratio?: ProductImageRatio;
  aspectClass?: string;
  fit?: 'cover';
  focus?: 'center' | 'top' | 'garment';
  rounded?: ProductImageRounded;
  priority?: boolean;
  width?: number;
  height?: number;
  className?: string;
  imageClassName?: string;
  framing?: Pick<ProductImage, 'focusX' | 'focusY' | 'zoom'>;
  onLoad?: ReactEventHandler<HTMLImageElement>;
  onError?: ReactEventHandler<HTMLImageElement>;
  children?: ReactNode;
}

/**
 * Shared product-image frame used across all storefront product surfaces.
 * Enforces edge-to-edge object-cover filling with zero inner padding,
 * zero inset wrappers, and zero blur-backdrop layers.
 */
export function ProductImageFrame({
  src,
  alt,
  ratio = '4/5',
  aspectClass,
  fit = 'cover',
  focus,
  rounded = 'xl',
  priority = false,
  width,
  height,
  className,
  imageClassName,
  framing,
  onLoad,
  onError,
  children,
}: ProductImageFrameProps) {
  const resolvedAspect = aspectClass ?? RATIO_CLASS_MAP[ratio];
  const resolvedFocus =
    focus ?? (resolvedAspect === 'aspect-square' ? 'center' : 'garment');
  const focusClass =
    resolvedFocus === 'center'
      ? 'object-center'
      : resolvedFocus === 'top'
        ? 'object-top'
        : 'object-[center_25%]';
  const fitClass = fit === 'cover' ? 'object-cover' : 'object-cover';
  const rawFocusX = framing?.focusX ?? 50;
  const rawFocusY = framing?.focusY ?? 50;
  const rawZoom = framing?.zoom ?? 1;
  const focusX = Number.isFinite(rawFocusX) ? Math.min(100, Math.max(0, rawFocusX)) : 50;
  const focusY = Number.isFinite(rawFocusY) ? Math.min(100, Math.max(0, rawFocusY)) : 50;
  const zoom = Number.isFinite(rawZoom) ? Math.min(2, Math.max(1, rawZoom)) : 1;

  return (
    <div
      className={cn(
        'relative w-full overflow-hidden bg-tile',
        resolvedAspect,
        ROUNDED_CLASS_MAP[rounded],
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className={cn(
            'absolute inset-0 block h-full w-full',
            fitClass,
            focusClass,
            imageClassName,
          )}
          style={{
            objectPosition: `${focusX}% ${focusY}%`,
            transform: `scale(${zoom})`,
            transformOrigin: `${focusX}% ${focusY}%`,
          }}
          onLoad={onLoad}
          onError={onError}
        />
      ) : (
        <span aria-hidden="true" className="absolute inset-0 block h-full w-full bg-tile" />
      )}
      {children}
    </div>
  );
}
