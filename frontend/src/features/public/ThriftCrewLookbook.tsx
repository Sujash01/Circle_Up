import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { FullImageViewerModal } from '@/components/storefront/FullImageViewerModal';
import { thriftCrewPhotos as photos } from '@/data/thriftCrewPhotos';
import './thriftCrewLookbook.css';

const pixelsPerSecond = 24;

export function ThriftCrewLookbook() {
  const anchor = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const cycle = useRef<HTMLDivElement>(null);
  const duration = useRef(1);
  const gesture = useRef<{ id: number; start: number; time: number } | null>(null);
  const dragged = useRef(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [copies, setCopies] = useState(2);
  const [active, setActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const origin = anchor.current!;
    const group = cycle.current!;
    function measure() {
      const width = document.documentElement.clientWidth;
      const length = group.getBoundingClientRect().width;
      if (!length) return;
      duration.current = length / pixelsPerSecond * 1000;
      origin.style.setProperty('--crew-left', `${-origin.getBoundingClientRect().left}px`);
      origin.style.setProperty('--crew-width', `${width}px`);
      origin.style.setProperty('--crew-distance', `${-length}px`);
      origin.style.setProperty('--crew-duration', `${duration.current}ms`);
      setCopies(1 + Math.ceil(width / length));
    }
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of [origin, group, document.documentElement]) observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function seek(time: number) {
    const animation = track.current?.getAnimations()[0];
    const period = duration.current;
    if (animation) animation.currentTime = ((time % period) + period) % period;
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id !== event.pointerId) return;
    if (event.type === 'pointerup' && event.pointerType === 'touch' && !dragged.current) {
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-photo]');
      if (button) {
        opener.current = button;
        setActive(Number(button.dataset.photo));
      }
    }
    gesture.current = null;
    delete event.currentTarget.dataset.dragging;
  }

  return (
    <section aria-labelledby="crew-title" className="space-y-5 text-center">
      <header className="space-y-2">
        <p className="eyebrow text-terracotta">Styled by you</p>
        <h1 id="crew-title" className="font-display text-4xl text-cocoa sm:text-5xl">The Thrift Crew</h1>
        <p className="font-display italic text-steel">Our finds. Your fits. Endless stories.</p>
      </header>

      <div ref={anchor}>
        <div className="crew-strip" data-viewing={active !== null || undefined}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            dragged.current = false;
            gesture.current = { id: e.pointerId, start: e.clientX, time: Number(track.current?.getAnimations()[0]?.currentTime ?? 0) };
            e.currentTarget.dataset.dragging = 'true';
          }}
          onPointerMove={(e) => {
            const g = gesture.current;
            if (!g || e.pointerId !== g.id) return;
            const dx = e.clientX - g.start;
            if (!dragged.current && Math.abs(dx) < 5) return;
            dragged.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            seek(g.time - dx / pixelsPerSecond * 1000);
          }}
          onPointerUp={endDrag} onPointerCancel={endDrag}
          onLostPointerCapture={(e) => { if (e.target === e.currentTarget) endDrag(e); }}
          onPointerLeave={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) endDrag(e); }}
        >
          <div className="crew-track" ref={track}>
            {Array.from({ length: copies }, (_, copy) => (
              <div key={copy} className="crew-cycle" ref={copy === 0 ? cycle : undefined} aria-hidden={copy > 0 || undefined}>
                {photos.map((photo, index) => (
                  <button key={photo.url} type="button" data-photo={index} tabIndex={copy ? -1 : 0}
                    aria-label={`Open ${photo.alt}`}
                    onFocus={(e) => {
                      if (!copy && e.currentTarget.matches(':focus-visible')) {
                        seek(e.currentTarget.offsetLeft / pixelsPerSecond * 1000);
                      }
                    }}
                    onClick={(e) => {
                      if (e.detail && dragged.current) return;
                      opener.current = e.currentTarget;
                      setActive(index);
                    }}
                  >
                    <img src={photo.preview} width={photo.width} height={photo.height} alt={photo.alt} draggable={false} decoding="async" />
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <p className="font-display italic text-cocoa">Good finds look even better on you.</p>
      <FullImageViewerModal isOpen={active !== null} title="The Thrift Crew" images={photos}
        activeIndex={active ?? 0} onChangeIndex={setActive} swipeNavigation
        onClose={() => { setActive(null); opener.current?.focus({ preventScroll: true }); }}
      />
    </section>
  );
}
