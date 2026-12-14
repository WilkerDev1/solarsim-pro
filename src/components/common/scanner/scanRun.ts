import { useMemo, useRef } from 'react';

/** Reads a file as a `data:` URL (the scanner services strip the prefix before sending it inline). */
export const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(file);
  });

/** Copy of `set` with `id` added (`on`) or removed. */
export const withMember = <T,>(set: Set<T>, id: T, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

/**
 * Guard shared by the AI scanners (price lists, datasheets and tariffs). Every run gets a generation and an
 * AbortController: starting another run, picking another file, closing the modal or changing session invalidates the
 * previous one, so its request is aborted and whatever it resolves later is ignored (`live()` is false).
 */
export function useScanRun() {
  const generation = useRef(0);
  const abort = useRef<AbortController | null>(null);
  return useMemo(() => {
    const live = (id: number) => () => id === generation.current;
    return {
      /** Invalidates the run in flight and aborts its request. */
      cancel() { generation.current++; abort.current?.abort(); },
      /** Invalidates the run in flight without aborting it; `live()` guards whatever starts now (reading a file). */
      mark: () => live(++generation.current),
      /** Starts a run: aborts the previous request and hands out the signal and the guard of the new one. */
      begin() {
        const id = ++generation.current;
        abort.current?.abort();
        const controller = (abort.current = new AbortController());
        return { controller, signal: controller.signal, live: live(id) };
      },
      /** Guard for work that belongs to the current run (a follow-up request that must not outlive it). */
      current: () => live(generation.current),
    };
  }, []);
}
