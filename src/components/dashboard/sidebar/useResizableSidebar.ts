import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';

/** Ancho de los docks laterales (Inicio y Cotizaciones): inicial, límites y el dock de iconos que queda a su izquierda. */
export const SIDEBAR_WIDTH = { initial: 290, min: 220, max: 550, leftDock: 64 } as const;

/**
 * Ancho de un dock lateral que se cambia arrastrando su borde derecho con el ratón. El ancho es el `clientX` menos el
 * dock de iconos de 64 px y solo se acepta dentro de los límites. No se guarda: cada dock vuelve a 290 px al montarse.
 */
export function useResizableSidebar() {
  const [width, setWidth] = useState<number>(SIDEBAR_WIDTH.initial);
  const [isResizing, setIsResizing] = useState(false);

  const startResizing = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsResizing(true);
  }, []);

  const stopResizing = useCallback(() => {
    setIsResizing(false);
  }, []);

  const resize = useCallback(
    (e: MouseEvent) => {
      if (isResizing) {
        const newWidth = e.clientX - SIDEBAR_WIDTH.leftDock;
        if (newWidth >= SIDEBAR_WIDTH.min && newWidth <= SIDEBAR_WIDTH.max) {
          setWidth(newWidth);
        }
      }
    },
    [isResizing]
  );

  useEffect(() => {
    if (isResizing) {
      window.addEventListener('mousemove', resize);
      window.addEventListener('mouseup', stopResizing);
    }
    return () => {
      window.removeEventListener('mousemove', resize);
      window.removeEventListener('mouseup', stopResizing);
    };
  }, [isResizing, resize, stopResizing]);

  return { width, isResizing, startResizing };
}
