import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, CalendarClock, GripVertical, Plus, Search, X } from 'lucide-react';
import { dropDraftSchema, formatPrice, isDropRetailProduct, type DropDetail, type DropOverview, type DropSummary, type Product } from '@circleup/shared';
import { CATEGORIES } from '@/data/categories';
import { useAdminAuth } from '../context/AdminAuthContext';
import { useAdminToast } from '../context/AdminToastContext';
import { AdminCardSkeleton } from '../components/AdminSkeleton';
import { adminApi } from '../services/adminApi';
import { dropApi } from '../services/dropApi';

const ProductFormPage = lazy(() => import('./ProductFormPage'));
const panel = 'rounded-2xl border border-primary/15 bg-card p-4 shadow-sm sm:p-6';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-primary/20 px-3 py-2 text-sm font-semibold text-primary hover:bg-primary/5 disabled:opacity-50';
const primaryButton = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-forest-deep disabled:opacity-50';
const input = 'min-h-11 w-full rounded-xl border border-primary/20 bg-background px-3 py-2 text-sm text-cocoa focus-visible:outline-primary';
const labels: Record<DropSummary['status'], string> = { ACTIVE: 'Active', DRAFT: 'Draft', SCHEDULED: 'Scheduled', ARCHIVED: 'Archived' };
const ist = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
});
const istTime = (value: string) => `${ist.format(new Date(value))} IST`;
const retailStatuses = ['AVAILABLE', 'ACTIVE', 'PUBLISHED', 'SOLD', 'BOOKED', 'EXCHANGE_BARTER', 'SOLD_OUT'];

type Member = DropDetail['members'][number];
type Editor = Pick<DropDetail, 'name' | 'description' | 'coverImage' | 'members'> & { saved?: DropDetail };
type Action = 'publish' | 'schedule' | 'delete';

function fromDetail(detail: DropDetail): Editor {
  return { name: detail.name, description: detail.description, coverImage: detail.coverImage, members: detail.members, saved: detail };
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

function canSelect(product: Product) {
  return product.id && isDropRetailProduct(product) &&
    (product.status === 'DRAFT' || retailStatuses.includes(product.status));
}

function ProductSummary({ product }: { product: Product }) {
  const category = CATEGORIES.find(({ slug }) => slug === product.category)?.title ?? product.category;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {product.images[0] ? <img src={product.images[0]} alt="" className="size-12 shrink-0 rounded-lg object-cover" /> :
        <div aria-hidden="true" className="size-12 shrink-0 rounded-lg bg-primary/5" />}
      <div className="min-w-0 space-y-1">
        <p className="break-words text-sm font-semibold text-cocoa">{product.name}</p>
        <p className="break-words text-xs text-foreground/75">{product.serialNumber} · {category} · {product.productType}</p>
        <p className="text-xs text-foreground/75">Stock {product.stock} · {product.status.replaceAll('_', ' ')}</p>
      </div>
    </div>
  );
}

function ProductSelector({ selected, onAdd }: { selected: Set<string>; onAdd: (product: Product) => void }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Awaited<ReturnType<typeof adminApi.getProducts>>>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      void adminApi.getProducts({ limit: 12, search: query.trim() || undefined, page }).then((data) => {
        if (current) setResult(data);
      }).catch((reason: unknown) => {
        if (current) setError(message(reason));
      });
    }, query ? 250 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [query, page, attempt]);

  function refresh(nextPage: number) {
    setPage(nextPage);
    setResult(undefined);
    setError('');
    setAttempt((value) => value + 1);
  }

  const products = (result?.data ?? []).filter(canSelect);
  return (
    <div className="space-y-3">
      <label className="relative block">
        <span className="sr-only">Search products by name or reference code</span>
        <Search aria-hidden="true" className="absolute left-3 top-3 size-4 text-primary" />
        <input className={`${input} pl-9`} value={query} placeholder="Search by name or reference code" maxLength={200}
          onChange={(event) => { setQuery(event.target.value); refresh(1); }} />
      </label>
      {error ? <div role="alert" className="space-y-2 text-sm"><p>{error}</p><button className={button} onClick={() => refresh(page)}>Retry</button></div> :
        !result ? <p role="status" className="text-sm text-foreground/75">Loading products…</p> :
        products.length === 0 ? <p className="text-sm text-foreground/75">No eligible products on this page.</p> : (
          <ul className="max-h-80 divide-y divide-primary/10 overflow-y-auto rounded-xl border border-primary/15 px-3">
            {products.map((product) => {
              const added = selected.has(product.id ?? '');
              return (
                <li key={product.id} className="flex items-center justify-between gap-2 py-2">
                  <ProductSummary product={product} />
                  <button type="button" className={`${button} shrink-0`} disabled={added || selected.size >= 100}
                    aria-label={added ? `${product.name} selected` : `${product.status === 'DRAFT' ? 'Stage' : 'Add'} ${product.name}`}
                    onClick={() => onAdd(product)}>
                    {added ? 'Added' : product.status === 'DRAFT' ? 'Stage' : 'Add'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      {result && (page > 1 || result.meta.hasNext) && (
        <div className="flex items-center gap-2">
          <button type="button" className={button} disabled={page === 1} onClick={() => refresh(page - 1)}>Previous</button>
          <span className="text-sm">Page {page}</span>
          <button type="button" className={button} disabled={!result.meta.hasNext} onClick={() => refresh(page + 1)}>Next</button>
        </div>
      )}
    </div>
  );
}

function SelectedProducts({ members, editable, onChange }: { members: Member[]; editable: boolean; onChange: (members: Member[]) => void }) {
  const dragged = useRef<number | null>(null);

  function move(from: number, to: number) {
    if (!editable || from === to || to < 0 || to >= members.length) return;
    const next = members.slice();
    const member = next[from];
    if (!member) return;
    next.splice(from, 1);
    next.splice(to, 0, member);
    onChange(next);
  }

  if (!members.length) return <p className="text-sm text-foreground/75">No products selected.</p>;
  return (
    <ol className="divide-y divide-primary/10">
      {members.map(({ productId, staged, product }, index) => (
        <li key={productId} data-drop-index={index}
          className="flex flex-wrap items-center justify-between gap-2 py-3"
          onDragOver={(event) => { if (editable && dragged.current !== null) event.preventDefault(); }}
          onDrop={(event) => {
            if (dragged.current === null) return;
            event.preventDefault();
            move(dragged.current, index);
            dragged.current = null;
          }}>
          <div className="flex min-w-0 basis-full items-center gap-2 sm:flex-1">
            {editable && (
              <span className="flex min-h-11 w-8 shrink-0 touch-none cursor-grab items-center justify-center text-primary"
                title="Drag to reorder" aria-hidden="true" draggable
                onDragStart={(event) => {
                  dragged.current = index;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', productId);
                }}
                onDragEnd={() => { dragged.current = null; }}
                onPointerDown={(event) => {
                  if (event.pointerType === 'touch') event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerUp={(event) => {
                  if (event.pointerType !== 'touch') return;
                  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-drop-index]');
                  if (target) move(index, Number(target.dataset.dropIndex));
                }}>
                <GripVertical className="size-5" />
              </span>
            )}
            <div className="min-w-0">
              <ProductSummary product={product} />
              {staged && <p className="mt-1 text-xs font-semibold text-terracotta">Staged for this drop</p>}
            </div>
          </div>
          {editable && (
            <div className="ml-auto flex gap-1">
              <button type="button" className={button} aria-label={`Move ${product.name} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ArrowUp className="size-4" /></button>
              <button type="button" className={button} aria-label={`Move ${product.name} down`} disabled={index === members.length - 1} onClick={() => move(index, index + 1)}><ArrowDown className="size-4" /></button>
              <button type="button" className={button} aria-label={`Remove ${product.name}`} onClick={() => onChange(members.filter((member) => member.productId !== productId))}><X className="size-4" /></button>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

function DropDialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby="drop-dialog-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl space-y-4 overflow-y-auto rounded-2xl border border-primary/20 bg-card p-5 text-cocoa shadow-lg backdrop:bg-foreground/50 sm:p-6">
      <div className="flex items-center justify-between gap-4">
        <h2 id="drop-dialog-title" className="font-display text-2xl">{title}</h2>
        <button type="button" className={button} aria-label="Close dialog" onClick={onClose}><X className="size-4" /></button>
      </div>
      {children}
    </dialog>
  );
}

function DropList({ drops, onOpen, busy }: { drops: DropSummary[]; onOpen: (id: string) => void; busy: boolean }) {
  return (
    <ul className="divide-y divide-primary/10">
      {drops.map((drop) => (
        <li key={drop.id} className="py-2">
          <button type="button" onClick={() => onOpen(drop.id)} disabled={busy}
            className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-2 text-left hover:bg-primary/5">
            <span className="min-w-0 break-words text-sm font-semibold text-cocoa">{drop.name}</span>
            <span className="shrink-0 text-right text-xs text-terracotta">
              {labels[drop.status]}
              {(drop.archivedAt || drop.scheduledAt) && <span className="block">{istTime(drop.archivedAt || drop.scheduledAt!)}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export default function DropsPage() {
  const { isOwner, hasPermission } = useAdminAuth();
  const { showToast } = useAdminToast();
  const canEdit = isOwner || hasPermission('products:edit');
  const canCreateProduct = isOwner || hasPermission('products:create');
  const [overview, setOverview] = useState<DropOverview>();
  const [editor, setEditor] = useState<Editor>();
  const [dirty, setDirty] = useState(false);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [preview, setPreview] = useState(false);
  const [action, setAction] = useState<Action>();
  const [scheduled, setScheduled] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [formError, setFormError] = useState('');
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const openEditor = editor ? editor.saved?.id ?? 'new' : null;

  const active = overview?.drops.find((drop) => drop.status === 'ACTIVE');
  const pending = overview?.drops.filter((drop) => drop.status === 'DRAFT' || drop.status === 'SCHEDULED') ?? [];
  const archived = overview?.drops.filter((drop) => drop.status === 'ARCHIVED') ?? [];
  const editable = canEdit && (!editor?.saved || editor.saved.status === 'DRAFT');
  const publishable = canEdit && editor?.members.length && (editable || editor.saved?.status === 'SCHEDULED');
  const selected = new Set(editor?.members.map(({ productId }) => productId));

  async function refresh() {
    try {
      setOverview(await dropApi.overview());
      setLoadError('');
    } catch (error) {
      setLoadError(message(error));
    }
  }

  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (openEditor && !creatingProduct) editorHeading.current?.focus();
  }, [openEditor, creatingProduct]);

  function change(fields: Partial<Editor>) {
    setEditor((previous) => previous && { ...previous, ...fields });
    setDirty(true);
    setFormError('');
  }

  function addProduct(product: Product) {
    if (!canSelect(product) || !product.id || !editor || selected.size >= 100 || selected.has(product.id)) return;
    change({ members: [...editor.members, { productId: product.id, product, staged: product.status === 'DRAFT' }] });
  }

  function mayLeave() {
    return !dirty || window.confirm('Discard unsaved changes to this drop?');
  }

  async function open(id: string) {
    if (!mayLeave()) return;
    setBusy(true);
    setFormError('');
    try {
      setEditor(fromDetail(await dropApi.detail(id)));
      setDirty(false);
      setScheduled('');
    } catch (error) {
      showToast(message(error), 'error');
    } finally {
      setBusy(false);
    }
  }

  function newDraft() {
    if (!mayLeave()) return;
    setEditor({ name: '', description: '', coverImage: null, members: [] });
    setDirty(false);
    setScheduled('');
    setFormError('');
  }

  async function save(current: Editor): Promise<DropDetail> {
    if (!dirty && current.saved) return current.saved;
    const draft = dropDraftSchema.safeParse({
      name: current.name,
      description: current.description,
      coverImage: current.coverImage?.trim() || null,
      members: current.members.map(({ productId, staged }) => ({ productId, staged })),
    });
    if (!draft.success) throw new Error(draft.error.issues[0]?.message ?? 'Check the drop details.');
    const { id } = await dropApi.save(draft.data, current.saved);
    const detail = await dropApi.detail(id);
    setEditor(fromDetail(detail));
    setDirty(false);
    return detail;
  }

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFormError('');
    try {
      await work();
    } catch (error) {
      showToast(message(error), 'error');
      setFormError(message(error));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  async function confirm() {
    if (!editor || !action) return;
    await run(async () => {
      if (action === 'delete' && editor.saved) {
        await dropApi.delete(editor.saved.id, editor.saved.version);
        setEditor(undefined);
        setDirty(false);
        showToast('Draft deleted.', 'success');
      } else {
        const scheduledAt = action === 'schedule' ? new Date(`${scheduled}:00+05:30`) : null;
        if (scheduledAt && !(scheduledAt.getTime() > Date.now())) throw new Error('Choose a future publication time in IST.');
        const detail = await save(editor);
        if (scheduledAt) {
          await dropApi.schedule(detail.id, { version: detail.version, scheduledAt: scheduledAt.toISOString() });
        } else {
          await dropApi.publish(detail.id, { version: detail.version, expectedActiveId: active?.id ?? null });
        }
        setEditor(fromDetail(await dropApi.detail(detail.id)));
        setDirty(false);
        showToast(scheduledAt ? 'Drop scheduled.' : 'Drop published.', 'success');
      }
      setAction(undefined);
    });
  }

  if (creatingProduct) {
    return (
      <Suspense fallback={<AdminCardSkeleton count={2} />}>
        <ProductFormPage dropFlow={{
          onBack: () => setCreatingProduct(false),
          onCreated: (product) => {
            addProduct(product);
            setCreatingProduct(false);
          },
        }} />
      </Suspense>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-3xl text-cocoa">Manage drops</h2>
          <p className="mt-1 text-sm text-foreground/75">Curate the products and order shown in New Arrivals.</p>
        </div>
        {canEdit && <button type="button" className={primaryButton} disabled={busy || !overview} onClick={newDraft}><Plus className="size-4" /> New drop</button>}
      </div>

      {loadError && <div className={panel} role="alert"><p className="mb-2 text-sm">{loadError}</p><button className={button} onClick={() => void refresh()}>Retry</button></div>}
      {!overview && !loadError && <AdminCardSkeleton count={2} />}

      {overview && (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <aside className="space-y-4">
            <section className={panel} aria-labelledby="active-drop">
              <h3 id="active-drop" className="font-display text-xl text-cocoa">Active drop</h3>
              {active ? (
                <div className="mt-3 space-y-2">
                  {active.coverImage && <img src={active.coverImage} alt="" className="aspect-video w-full rounded-xl object-cover" />}
                  <button type="button" className={button} disabled={busy} onClick={() => void open(active.id)}>{active.name}</button>
                  {active.publishedAt && <p className="text-xs text-terracotta">Published {istTime(active.publishedAt)}</p>}
                </div>
              ) : <p className="mt-2 text-sm text-foreground/75">New Arrivals is waiting for its first drop.</p>}
            </section>
            <section className={panel}>
              <h3 className="font-display text-xl text-cocoa">Drafts &amp; scheduled</h3>
              {pending.length ? <DropList drops={pending} onOpen={(id) => void open(id)} busy={busy} /> :
                <p className="mt-2 text-sm text-foreground/75">No upcoming drops.</p>}
            </section>
            <section className={panel}>
              <h3 className="font-display text-xl text-cocoa">Archived history</h3>
              {archived.length ? <DropList drops={archived} onOpen={(id) => void open(id)} busy={busy} /> :
                <p className="mt-2 text-sm text-foreground/75">Archived drops will appear here.</p>}
            </section>
          </aside>

          <section className={panel} aria-labelledby="drop-editor">
            <h3 ref={editorHeading} tabIndex={-1} id="drop-editor" className="scroll-mt-20 font-display text-2xl text-cocoa">{editor?.saved?.name ?? (editor ? 'New drop' : 'Drop details')}</h3>
            {!editor ? <p className="mt-2 text-sm text-foreground/75">Select a drop to see its details.</p> : (
              <div className="mt-4 space-y-5">
                {editor.saved?.scheduleError && <p role="alert" className="text-sm text-terracotta">Scheduled publication failed. Check product eligibility and schedule the drop again.</p>}
                {editable ? (
                  <fieldset disabled={busy} className="space-y-3">
                    <label className="block space-y-1 text-sm font-semibold"><span>Drop name</span>
                      <input className={input} value={editor.name} maxLength={160} onChange={(event) => change({ name: event.target.value })} />
                    </label>
                    <label className="block space-y-1 text-sm font-semibold"><span>Description</span>
                      <textarea rows={3} className={input} value={editor.description} maxLength={4000} onChange={(event) => change({ description: event.target.value })} />
                    </label>
                    <label className="block space-y-1 text-sm font-semibold"><span>Cover image URL</span>
                      <input type="url" className={input} value={editor.coverImage ?? ''} maxLength={2048} onChange={(event) => change({ coverImage: event.target.value || null })} />
                    </label>
                  </fieldset>
                ) : editor.description && <p className="whitespace-pre-line text-sm">{editor.description}</p>}

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-display text-xl text-cocoa">Products ({editor.members.length})</h4>
                    {editable && canCreateProduct && (
                      <button type="button" className={button} disabled={busy || selected.size >= 100} onClick={() => setCreatingProduct(true)}>
                        <Plus className="size-4" /> Create product
                      </button>
                    )}
                  </div>
                  <SelectedProducts members={editor.members} editable={editable && !busy} onChange={(members) => change({ members })} />
                </div>

                {editable && <fieldset disabled={busy}><legend className="mb-2 text-sm font-semibold">Add products</legend>
                  <ProductSelector key={editor.saved?.id ?? 'new'} selected={selected} onAdd={addProduct} />
                </fieldset>}

                {formError && <p role="alert" className="break-words text-sm text-terracotta">{formError}</p>}
                <div className="flex flex-wrap gap-2 border-t border-primary/10 pt-4">
                  <button type="button" className={button} disabled={busy} onClick={() => setPreview(true)}>Preview</button>
                  {editable && <button type="button" className={button} disabled={busy || !editor.name.trim()}
                    onClick={() => void run(async () => { await save(editor); showToast('Draft saved.', 'success'); })}>Save as draft</button>}
                  {Boolean(publishable) && <button type="button" className={primaryButton} disabled={busy || !editor.name.trim()} onClick={() => setAction('publish')}>Publish now</button>}
                  {editable && editor.saved && <button type="button" className={button} disabled={busy} onClick={() => setAction('delete')}>Delete draft</button>}
                  {canEdit && editor.saved?.status === 'SCHEDULED' && <button type="button" className={button} disabled={busy}
                    onClick={() => void run(async () => {
                      if (!editor.saved) return;
                      await dropApi.unschedule(editor.saved.id, editor.saved.version);
                      setEditor(fromDetail(await dropApi.detail(editor.saved.id)));
                      showToast('Schedule cancelled.', 'success');
                    })}>Cancel schedule</button>}
                </div>
                {editable && (
                  <div className="flex flex-wrap items-end gap-2">
                    {overview.schedulingAvailable ? (
                      <>
                        <label className="space-y-1 text-sm font-semibold"><span>Publication date and time (IST)</span>
                          <input type="datetime-local" className={input} disabled={busy} value={scheduled}
                            onChange={(event) => setScheduled(event.target.value)} />
                        </label>
                        <button type="button" className={button} disabled={busy || !scheduled || !publishable || !editor.name.trim()}
                          onClick={() => setAction('schedule')}><CalendarClock className="size-4" /> Schedule drop</button>
                      </>
                    ) : <p className="text-sm text-terracotta">Automatic scheduling is unavailable. You can publish drops manually.</p>}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {preview && editor && (
        <DropDialog title="New Arrivals preview" onClose={() => setPreview(false)}>
          {editor.coverImage && /^https?:\/\//i.test(editor.coverImage) && <img src={editor.coverImage} alt="" className="max-h-60 w-full rounded-xl object-cover" />}
          <h3 className="break-words font-display text-3xl">{editor.name || 'Untitled drop'}</h3>
          {editor.description && <p className="whitespace-pre-line break-words text-sm">{editor.description}</p>}
          <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {editor.members.map(({ product, productId }) => (
              <li key={productId} className="min-w-0 space-y-2 rounded-xl border border-primary/15 p-2">
                {product.images[0] && <img src={product.images[0]} alt="" className="aspect-square w-full rounded-lg object-cover" />}
                <p className="break-words text-sm font-semibold">{product.name}</p>
                <p className="text-sm tabular-nums text-destructive">{formatPrice(product.price)}</p>
                {product.stock === 0 && <p className="text-xs text-terracotta">Sold out</p>}
              </li>
            ))}
          </ol>
        </DropDialog>
      )}

      {action && editor && (
        <DropDialog title={action === 'delete' ? 'Delete this draft?' : action === 'schedule' ? 'Schedule this drop?' : 'Publish this drop?'}
          onClose={() => { if (!busy) setAction(undefined); }}>
          <p className="break-words text-sm">
            {action === 'delete' ? `Delete ${editor.saved?.name}? Its products will stay in Products.` :
              action === 'schedule' ? 'At the scheduled time, this drop will replace whichever drop is active.' :
                active ? `${editor.name} will replace ${active.name} in New Arrivals. ${active.name} will move to archived history.` :
                  `${editor.name} will become the first active drop in New Arrivals.`}
          </p>
          {action === 'delete' && editor.saved?.members.some((member) => member.staged) && (
            <p className="text-sm">You can release staging in Products after deleting the draft.</p>
          )}
          {formError && <p role="alert" className="break-words text-sm text-terracotta">{formError}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => setAction(undefined)}>Cancel</button>
            <button type="button" className={primaryButton} disabled={busy} onClick={() => void confirm()}>
              {busy ? 'Working…' : action === 'delete' ? 'Delete draft' : action === 'schedule' ? 'Confirm schedule' : 'Confirm publication'}
            </button>
          </div>
        </DropDialog>
      )}
    </div>
  );
}
