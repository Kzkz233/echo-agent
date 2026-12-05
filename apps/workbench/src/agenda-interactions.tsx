import { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { rpc } from './client.ts';
import { t } from './i18n.ts';
import { Button } from './ui.tsx';
export const agendaDragType = 'application/x-echo-agenda';
type AgendaRef = { id: string; revision: number };
const marker = '[data-agenda-id]';
let dragSource: Element | undefined;
let dropTarget: Element | undefined;
function clearAgendaDrag() {
  dragSource?.classList.remove('agenda-drag-source');
  dropTarget?.classList.remove('agenda-drop-target');
  dragSource = dropTarget = undefined;
}

export function useAgendaSelection(visibleInputs: React.DependencyList) {
  const [ids, setIds] = useState<Set<string>>(() => new Set());
  const container = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setIds(current => {
      if (!current.size) return current;
      const next = new Set<string>();
      for (const el of container.current?.querySelectorAll<HTMLElement>(marker) ?? []) {
        if (current.has(el.dataset.agendaId!)) next.add(el.dataset.agendaId!);
      }
      return next.size === current.size ? current : next;
    });
  }, visibleInputs);
  const stop = useRef<(() => void) | undefined>(undefined);
  const clear = () => setIds(current => current.size ? new Set() : current);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { stop.current?.(); clear(); }
    };
    window.addEventListener('keydown', escape);
    return () => { stop.current?.(); window.removeEventListener('keydown', escape); };
  }, []);

  const onClickCapture = (event: React.MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    const node = event.target.closest<HTMLElement>(marker);
    if (!node || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.stopPropagation();
    const id = node.dataset.agendaId!;
    setIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' ||
        !(event.target instanceof Element) ||
        event.target.closest('button, a, input, textarea, select, summary, [draggable=true], [contenteditable=true]')) return;
    stop.current?.();
    const surface = event.currentTarget;
    const startX = event.clientX, startY = event.clientY, pointer = event.pointerId;
    const base = event.ctrlKey || event.metaKey ? ids : new Set<string>();
    const entries = Array.from(surface.querySelectorAll<HTMLElement>(marker));
    const measured = entries.map(node => node.querySelector(':scope > [data-selection-line]') ?? node);
    let x = startX, y = startY, frame = 0, box: HTMLDivElement | undefined;
    let selection = base;
    const paint = () => {
      frame = 0;
      if (!box && Math.hypot(x - startX, y - startY) < 5) return;
      if (!box) {
        box = document.createElement('div');
        box.className = 'agenda-marquee';
        document.body.append(box);
        surface.classList.add('agenda-selecting');
      }
      const left = Math.min(startX, x), top = Math.min(startY, y);
      const right = Math.max(startX, x), bottom = Math.max(startY, y);
      Object.assign(box.style, { left: left+'px', top: top+'px', width: (right-left)+'px', height: (bottom-top)+'px' });
      selection = new Set(base);
      const rects = measured.map(node => node.getBoundingClientRect());
      rects.forEach((rect, i) => {
        if (rect.width && rect.height && rect.right > left && rect.left < right && rect.bottom > top && rect.top < bottom)
          selection.add(entries[i].dataset.agendaId!);
      });
      for (const entry of entries) entry.toggleAttribute('data-preview-selected', selection.has(entry.dataset.agendaId!));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX; y = e.clientY; schedule();
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX; y = e.clientY;
      cancelAnimationFrame(frame);
      paint();
      setIds(selection);
      cleanup();
    };
    const cleanup = () => {
      cancelAnimationFrame(frame);
      box?.remove();
      surface.classList.remove('agenda-selecting');
      for (const entry of entries) entry.removeAttribute('data-preview-selected');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
      window.removeEventListener('scroll', schedule, true);
      stop.current = undefined;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
    window.addEventListener('scroll', schedule, true);
    stop.current = cleanup;
  };
  const start = (event: React.DragEvent, item: AgendaRef) => {
    event.stopPropagation();
    clearAgendaDrag();
    const source = event.currentTarget;
    const selection = new Map<string, AgendaRef>();
    if (ids.has(item.id)) {
      for (const el of source.closest('[data-agenda-surface]')?.querySelectorAll<HTMLElement>(marker) ?? []) {
        const id = el.dataset.agendaId!;
        if (id !== item.id && ids.has(id)) selection.set(id, { id, revision: Number(el.dataset.agendaRevision) });
      }
    } else clear();
    dragSource = source;
    source.classList.add('agenda-drag-source');
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(agendaDragType, JSON.stringify({
      id: item.id, revision: item.revision,
      fromColumn: source.closest<HTMLElement>('[data-agenda-column]')?.dataset.agendaColumn,
      fromDate: source.closest<HTMLElement>('[data-agenda-date]')?.dataset.agendaDate,
      selection: selection.size ? Array.from(selection.values()) : undefined,
    }));
  };
  const props = (item: AgendaRef) => ({
    'data-agenda-id': item.id, 'data-agenda-revision': item.revision,
    'data-agenda-selected': ids.has(item.id) || undefined,
    onDragStart: (event: React.DragEvent) => start(event,item),
  });
  const controls = ids.size ? <button type="button" className="secondary" onClick={clear}
    aria-label={t('清除选择')}>{t('已选 {count} 项', {count: ids.size})} ×</button> : null;
  return { surface: { ref: (el: HTMLElement | null) => { container.current = el; }, 'data-agenda-surface': true, onPointerDown, onClickCapture }, props, controls, clear };
}

// Combine a mutation receipt and its event into one read, and invalidate slow older reads at the consumer.
export function useAgendaRefresh(load: () => Promise<unknown>) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const callback = useRef(load);
  callback.current = load;
  useEffect(() => () => clearTimeout(timer.current), []);
  return useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void callback.current(); }, 40);
  }, []);
}
export function mergeAgendaChanges<T extends AgendaRef>(current: T[], changes: T[]) {
  const saved = new Map(changes.map(row => [row.id, row]));
  return current.map(row => {
    const next = saved.get(row.id);
    return next && next.revision > row.revision ? next : row;
  });
}
export function useAgendaMove(act: any, refresh: () => void, apply: (items: any[]) => void) {
  const lock = useRef(false);
  const [change, setChange] = useState<string>(),
    [moving, setMoving] = useState(false);
  useEffect(() => {
    const end = () => clearAgendaDrag();
    window.addEventListener('dragend', end, true);
    window.addEventListener('drop', end, true);
    return () => {
      end();
      window.removeEventListener('dragend', end, true);
      window.removeEventListener('drop', end, true);
    };
  }, []);
  const hover = (event: React.DragEvent) => {
    if (lock.current || !event.dataTransfer.types.includes(agendaDragType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget === event.currentTarget) return;
    dropTarget?.classList.remove('agenda-drop-target');
    dropTarget = event.currentTarget;
    dropTarget.classList.add('agenda-drop-target');
  };
  const leave = (event: React.DragEvent) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      if (dropTarget === event.currentTarget) { dropTarget.classList.remove('agenda-drop-target'); dropTarget = undefined; }
  };
  const drop = async (
    event: React.DragEvent,
    date: string,
    extensions?: Record<string, unknown>,
    column?: string,
  ) => {
    if (!event.dataTransfer.types.includes(agendaDragType) || lock.current) return;
    event.preventDefault();
    event.stopPropagation();
    let item: any;
    try {
      item = JSON.parse(event.dataTransfer.getData(agendaDragType));
    } catch {
      return;
    }
    if (typeof item.id !== 'string' || !Number.isInteger(item.revision)) return;
    lock.current = true;
    setMoving(true);
    try {
      await act(async () => {
        const result = await rpc('agenda.reschedule', {
          id: item.id, revision: item.revision, selection: item.selection, fromDate: item.fromDate,
          date,
          extensions: column && column === item.fromColumn ? undefined : extensions,
          requestId: crypto.randomUUID(),
        });
        apply(result.after);
        setChange(result.id);
        refresh();
      }, t('日程已改期'), false);
    } finally {
      lock.current = false;
      clearAgendaDrag();
      setMoving(false);
    }
  };
  const undo = change ? (
    <Button
      secondary
      disabled={moving}
      onClick={async () => {
        if (lock.current) return;
        lock.current = true;
        setMoving(true);
        try {
          await act(async () => {
            const result = await rpc('agenda.undo', { changeId: change, requestId: crypto.randomUUID() });
            apply(result.items);
            setChange(undefined);
            refresh();
          }, t('已撤销改期'), false);
        } finally { lock.current = false; setMoving(false); }
      }}
    >
      {t('撤销改期')}
    </Button>
  ) : null;
  return { drop, undo, moving, hover, leave };
}
export function AgendaFields({ fields, value, onChange }: any) {
  return (
    <>
      {fields.flatMap((provider: any) =>
        provider.fields.map((field: any) => {
          const selected = value?.[provider.owner]?.[field.key] ?? '';
          return (
            <label className="field" key={provider.id + ':' + field.key}>
              <span>{t(field.label)}</span>
              <select
                aria-label={t(field.label)}
                value={selected}
                onChange={(event) =>
                  onChange({
                    ...value,
                    [provider.owner]: {
                      ...value?.[provider.owner],
                      [field.key]: event.target.value || undefined,
                    },
                  })
                }
              >
                <option value="">{t('未选择')}</option>
                {selected && !field.options.some((o: any) => o.value === selected) && (
                  <option value={selected}>{selected}</option>
                )}
                {field.options.map((option: any) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          );
        }),
      )}
    </>
  );
}
