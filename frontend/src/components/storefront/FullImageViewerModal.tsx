import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';

export interface ViewerImageItem {
  url: string;
  alt: string;
}

interface FullImageViewerModalProps {
  swipeNavigation?: boolean;
  isOpen: boolean;
  onClose: () => void;
  title: string;
  images: ViewerImageItem[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
}

/**
 * Portal lightbox displaying full uncropped product or rental imagery on mobile and desktop.
 */
export function FullImageViewerModal({
  swipeNavigation = false,
  isOpen,
  onClose,
  title,
  images,
  activeIndex,
  onChangeIndex,
}: FullImageViewerModalProps) {
  const [isZoomed, setIsZoomed] = useState(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const safeIndex = images.length > 0 ? Math.min(Math.max(activeIndex, 0), images.length - 1) : 0;
  const active = images[safeIndex];
  const hasMultiple = images.length > 1;

  useEffect(() => {
    setIsZoomed(false);
  }, [isOpen, safeIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      } else if (hasMultiple && event.key === 'ArrowLeft') {
        onChangeIndex((safeIndex - 1 + images.length) % images.length);
      } else if (hasMultiple && event.key === 'ArrowRight') {
        onChangeIndex((safeIndex + 1) % images.length);
      }
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, hasMultiple, safeIndex, images.length, onChangeIndex]);

  if (!isOpen || !active || typeof document === 'undefined') return null;

  const goPrev = () => onChangeIndex((safeIndex - 1 + images.length) % images.length);
  const goNext = () => onChangeIndex((safeIndex + 1) % images.length);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${title} image viewer`}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-cocoa/95 p-4 text-card"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {hasMultiple && (
        <span className="absolute left-4 top-4 z-10 inline-flex min-h-11 items-center rounded-full border border-card/35 bg-cocoa px-3.5 py-1.5 text-xs font-semibold tabular-nums text-card">
          {safeIndex + 1} / {images.length}
        </span>
      )}

      <div className="absolute right-4 top-4 z-10 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setIsZoomed((zoomed) => !zoomed)}
          aria-label={isZoomed ? 'Show image at fit size' : 'Zoom in on full-size image'}
          aria-pressed={isZoomed}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-card/35 bg-cocoa px-4 py-2 text-sm font-semibold text-card"
        >
          {isZoomed ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
          <span>{isZoomed ? 'Fit image' : 'Zoom'}</span>
        </button>
        <button
          type="button"
          autoFocus
          onClick={onClose}
          aria-label="Close image viewer"
          className="inline-flex size-11 items-center justify-center rounded-full border border-card/35 bg-cocoa text-card"
        >
          <span aria-hidden="true" className="text-xl leading-none">×</span>
        </button>
      </div>

      {hasMultiple && (
        <>
          <button
            type="button"
            onClick={goPrev}
            aria-label="Previous image"
            className="absolute left-3 sm:left-5 top-1/2 -translate-y-1/2 z-10 inline-flex size-11 items-center justify-center rounded-full border border-card/35 bg-cocoa/90 text-card hover:bg-cocoa"
          >
            <ChevronLeft className="size-5" />
          </button>
          <button
            type="button"
            onClick={goNext}
            aria-label="Next image"
            className="absolute right-3 sm:right-5 top-1/2 -translate-y-1/2 z-10 inline-flex size-11 items-center justify-center rounded-full border border-card/35 bg-cocoa/90 text-card hover:bg-cocoa"
          >
            <ChevronRight className="size-5" />
          </button>
        </>
      )}

      <div className="max-h-[88vh] max-w-[94vw] overflow-auto"
        onTouchStart={(e) => {
          const touch = e.touches[0];
          swipeStart.current = touch && swipeNavigation && hasMultiple && !isZoomed && e.touches.length === 1
            ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchCancel={() => { swipeStart.current = null; }}
        onTouchEnd={(e) => {
          const start = swipeStart.current;
          swipeStart.current = null;
          if (!start) return;
          const touch = e.changedTouches[0];
          if (!touch) return;
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(touch.clientY - start.y)) return;
          if (dx < 0) goNext();
          else goPrev();
        }}
      >
        <img
          src={active.url}
          alt={active.alt}
          className="mx-auto block"
          style={{
            objectFit: 'contain',
            maxHeight: isZoomed ? 'none' : '88vh',
            maxWidth: isZoomed ? 'none' : '94vw',
            height: isZoomed ? '120vh' : undefined,
          }}
        />
      </div>
    </div>,
    document.body,
  );
}
