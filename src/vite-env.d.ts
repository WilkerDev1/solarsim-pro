/// <reference types="vite/client" />

declare module '*.jpg' {
  const src: string;
  export default src;
}

declare module '*.png' {
  const src: string;
  export default src;
}

declare module '*.webp' {
  const src: string;
  export default src;
}

declare module '*.svg' {
  const content: string;
  export default content;
}

interface ImportMetaEnv {
  /** `web` en `npm run build:web` (vite.config.ts, modo `web`); sin definir en Electron. */
  readonly VITE_SOLARSIM_CLIENT?: string;
}
