import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// `vite build --mode web` (npm run build:web) compila SolarSim Web: rutas absolutas desde `/`, salida en `dist-web/`
// sin mapas de código y `VITE_SOLARSIM_CLIENT=web` (identidad `web/<versión>`). Electron sigue con `./` y `dist/`.
export default defineConfig(({ mode }) => {
  const web = mode === 'web';
  return {
    plugins: [react()],
    resolve: {
      alias: { '@': path.resolve(__dirname, './src') },
    },
    server: { port: 3000, strictPort: true },
    base: web ? '/' : './',
    build: {
      ...(web ? { outDir: 'dist-web', sourcemap: false } : {}),
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules')) {
              if (/[\\/](react|react-dom|scheduler|zustand)[\\/]/.test(id)) return 'vendor-react';
              if (/[\\/](recharts|d3-|victory-vendor)[\\/]/.test(id)) return 'vendor-charts';
              if (/[\\/](jspdf|html2canvas|pdf-lib|pdfjs-dist|fflate|canvg)[\\/]/.test(id)) return 'vendor-pdf';
              if (/[\\/](lucide-react|qrcode\.react)[\\/]/.test(id)) return 'vendor-icons';
              return;
            }
            if (/electsunLogo|electsunStampAndSignature/.test(id)) return 'brand-assets';
          },
        },
      },
    },
    ...(web ? { define: { 'import.meta.env.VITE_SOLARSIM_CLIENT': JSON.stringify('web') } } : {}),
  };
});
