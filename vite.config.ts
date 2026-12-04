import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
// `vite build --mode web` (npm run build:web) compila SolarSim Web: rutas absolutas desde `/`, salida en `dist-web/`
// sin mapas de código y `VITE_SOLARSIM_CLIENT=web` (identidad `web/<versión>`). Electron sigue con `./` y `dist/`.
export default defineConfig(({ mode }) => {
  const web = mode === 'web';
  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 3000,
      strictPort: true,
    },
    base: web ? '/' : './',
    ...(web
      ? {
          build: { outDir: 'dist-web', sourcemap: false },
          define: { 'import.meta.env.VITE_SOLARSIM_CLIENT': JSON.stringify('web') },
        }
      : {}),
  };
});
