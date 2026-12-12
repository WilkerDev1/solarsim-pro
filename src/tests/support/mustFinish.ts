/**
 * Una promesa que nunca se resuelve vacía el bucle de eventos y Node sale con 0 sin llegar al final: la suite «pasa» sin
 * comprobar nada. Se llama al empezar y la función que devuelve, en la última línea.
 */
export function mustFinish(name: string): () => void {
  let finished = false;
  process.on('beforeExit', () => {
    if (finished) return;
    console.error(`${name}: terminó sin llegar al final (una promesa quedó sin resolver).`);
    process.exit(1);
  });
  return () => { finished = true; console.log(`${name}: OK`); };
}
