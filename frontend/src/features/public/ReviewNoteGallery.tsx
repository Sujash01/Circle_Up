import { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { FullImageViewerModal } from '@/components/storefront/FullImageViewerModal';
import original1 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.23.24 PM.jpeg?url';
import original2 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.23.41 PM.jpeg?url';
import original3 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.23.56 PM.jpeg?url';
import original4 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.24.09 PM.jpeg?url';
import original5 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.24.17 PM.jpeg?url';
import original6 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.24.31 PM.jpeg?url';
import original7 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.24.49 PM.jpeg?url';
import original8 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.25.21 PM.jpeg?url';
import original9 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.25.28 PM.jpeg?url';
import original10 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.25.53 PM.jpeg?url';
import original11 from '../../../../reviews/WhatsApp Image 2026-12-02 at 5.26.04 PM.jpeg?url';
import './reviewNotes.css';

const notes = [
  { url: original1, preview: new URL('../../assets/review-notes/note-01.webp', import.meta.url).href, alt: 'A handwritten wish for a wonderful place to buy pre-loved outfits' },
  { url: original2, preview: new URL('../../assets/review-notes/note-02.webp', import.meta.url).href, alt: 'A handwritten note about loving the thrift store’s vibe' },
  { url: original3, preview: new URL('../../assets/review-notes/note-03.webp', import.meta.url).href, alt: 'A note about finding fashion at a reasonable price' },
  { url: original4, preview: new URL('../../assets/review-notes/note-04.webp', import.meta.url).href, alt: 'A sideways handwritten note about the thrift store, signed with a heart' },
  { url: original5, preview: new URL('../../assets/review-notes/note-05.webp', import.meta.url).href, alt: 'A handwritten note about the store’s diverse collection' },
  { url: original6, preview: new URL('../../assets/review-notes/note-06.webp', import.meta.url).href, alt: 'A note about finding something new on each visit' },
  { url: original7, preview: new URL('../../assets/review-notes/note-07.webp', import.meta.url).href, alt: 'A customer recommends the collection and unique finds' },
  { url: original8, preview: new URL('../../assets/review-notes/note-08.webp', import.meta.url).href, alt: 'A handwritten review on a diagonally hanging tag' },
  { url: original9, preview: new URL('../../assets/review-notes/note-09.webp', import.meta.url).href, alt: 'A shopper writes about affordable prices and cool outfits' },
  { url: original10, preview: new URL('../../assets/review-notes/note-10.webp', import.meta.url).href, alt: 'A note about shop quality and unique items' },
  { url: original11, preview: new URL('../../assets/review-notes/note-11.webp', import.meta.url).href, alt: 'A handwritten note about loving the place' },
];

export function ReviewNoteGallery() {
  const rail = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [active, setActive] = useState<number | null>(null);

  function browse(direction: number) {
    const el = rail.current;
    if (el) el.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: 'auto' });
  }

  return (
    <section aria-labelledby="review-notes-heading" className="min-w-0">
      <div className="flex items-center justify-between gap-4">
        <h2 id="review-notes-heading" className="font-display text-2xl text-cocoa sm:text-3xl">Notes from the shop</h2>
        <div className="flex gap-2">
          {[-1, 1].map((direction) => (
            <button key={direction} type="button" aria-label={direction < 0 ? 'Scroll notes left' : 'Scroll notes right'}
              className="grid size-11 place-items-center rounded-full border border-foreground/20 text-primary"
              onClick={() => browse(direction)}>
              {direction < 0 ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
            </button>
          ))}
        </div>
      </div>
      <div ref={rail} className="review-note-rail">
        {notes.map((note, index) => (
          <button type="button" className="review-note-print" key={note.url}
            aria-label={`Enlarge photo ${index + 1}: ${note.alt}`}
            onClick={(e) => { opener.current = e.currentTarget; setActive(index); }}>
            <img src={note.preview} alt={note.alt} width={480} height={853} loading="lazy" decoding="async" />
          </button>
        ))}
      </div>
      <FullImageViewerModal isOpen={active !== null} title="Notes from the shop" images={notes}
        activeIndex={active ?? 0} onChangeIndex={setActive} swipeNavigation
        onClose={() => { setActive(null); opener.current?.focus({ preventScroll: true }); }} />
    </section>
  );
}
