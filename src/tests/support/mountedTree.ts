/**
 * Monta un componente con sus hooks y efectos REALES sin un DOM: en vez de pintarlo, guarda el árbol de elementos que
 * devuelve para poder pulsar sus botones. Solo ve lo que el componente pinta directamente, no lo de sus hijos.
 */
import { act, createElement, isValidElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

/** Lo mínimo de un DOM para montar un componente que no pinta nada. */
export function fakeContainer(): HTMLElement {
  const node: Record<string, unknown> = { nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml', addEventListener() {}, removeEventListener() {}, textContent: '' };
  node.ownerDocument = { nodeType: 9, nodeName: '#document', defaultView: globalThis.window, addEventListener() {}, removeEventListener() {}, activeElement: null };
  return node as unknown as HTMLElement;
}

/** Los `window` y `beforeunload` que usan la guarda y React; devuelve los avisos de cierre registrados. */
export function fakeWindow(extra: Record<string, unknown> = {}) {
  const unload: ((event: { preventDefault(): void; returnValue?: unknown }) => void)[] = [];
  (globalThis as { window?: unknown }).window = {
    HTMLIFrameElement: class {}, innerWidth: 1440,
    addEventListener: (type: string, listener: never) => { if (type === 'beforeunload' && !unload.includes(listener)) unload.push(listener); },
    removeEventListener: (_type: string, listener: never) => { const at = unload.indexOf(listener); if (at >= 0) unload.splice(at, 1); },
    ...extra,
  };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  return unload;
}

export interface TreeNode { type: unknown; props: Record<string, any> }

function* nodes(node: ReactNode): Generator<TreeNode> {
  if (Array.isArray(node)) { for (const child of node) yield* nodes(child); return; }
  if (!isValidElement(node)) return;
  yield node as TreeNode;
  yield* nodes((node.props as { children?: ReactNode }).children);
}
export const textOf = (node: ReactNode): string => (Array.isArray(node) ? node.map(textOf).join('')
  : isValidElement(node) ? textOf((node.props as { children?: ReactNode }).children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '');

export async function mountTree<P extends object>(component: (props: P) => ReactNode, props: P) {
  let tree: ReactNode = null;
  const Probe = () => { tree = component(props); return null; };
  const root = createRoot(fakeContainer());
  await act(async () => { root.render(createElement(Probe)); });
  const find = (match: (node: TreeNode) => boolean, what: string): TreeNode => {
    for (const node of nodes(tree)) if (match(node)) return node;
    throw new Error(`No está en pantalla: ${what}`);
  };
  return {
    find,
    button: (label: string) => find((node) => node.type === 'button' && textOf(node.props.children).includes(label), `botón «${label}»`),
    has: (text: string) => textOf(tree).includes(text),
    /** Lanza el manejador sin esperar a lo que deje pendiente. */
    fire: (run: () => unknown) => act(async () => { run(); await new Promise((done) => setTimeout(done, 0)); }),
    unmount: () => act(async () => { root.unmount(); }),
  };
}
