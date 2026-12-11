// Las suites que montan componentes con `import logo from './x.png'` (Vite) los cargan en Node como una ruta fija.
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    const match = /\/([^/?]+\.(?:png|jpe?g|svg|webp))(\?.*)?$/.exec(url);
    if (match) return { format: 'module', source: `export default ${JSON.stringify(`/assets/${match[1]}`)};`, shortCircuit: true };
    return nextLoad(url, context);
  },
});
