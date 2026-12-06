// Las suites que montan componentes con `import './x.css'` (Vite) los cargan en Node como módulos vacíos.
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    if (/\.css(\?.*)?$/.test(url)) return { format: 'module', source: 'export default {};', shortCircuit: true };
    return nextLoad(url, context);
  },
});
