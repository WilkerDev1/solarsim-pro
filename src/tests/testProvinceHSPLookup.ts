import assert from 'node:assert/strict';
import { RD_PROVINCES, getProvinceHSP } from '../data/rdProvinces';

// Issue #264: la coincidencia exacta del nombre gana sobre una parcial que aparece antes en la tabla.
const cases: Array<[string, string]> = [
  ['Santiago Rodríguez', 'SRO'],
  ['Santiago Rodriguez', 'SRO'],
  ['  santiago rodríguez ', 'SRO'],
  ['Santiago', 'ST'],
];
for (const [input, code] of cases) assert.equal(getProvinceHSP(input).code, code, `${input} → ${code}`);

// Cada provincia, por su propio nombre (con y sin tildes), se resuelve a sí misma.
const plain = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');
for (const province of RD_PROVINCES) {
  assert.equal(getProvinceHSP(province.name).code, province.code, `${province.name} se resuelve a sí misma`);
  assert.equal(getProvinceHSP(plain(province.name)).code, province.code, `${plain(province.name)} (sin tildes)`);
}

// Sin coincidencia exacta se mantienen la búsqueda parcial, los alias y el valor por defecto.
assert.equal(getProvinceHSP('Provincia Santiago de los Caballeros').code, 'ST', 'parcial');
assert.equal(getProvinceHSP('Jarabacoa').code, getProvinceHSP('La Vega').code, 'alias');
assert.equal(getProvinceHSP('').code, RD_PROVINCES[0].code, 'vacío: por defecto');
assert.equal(getProvinceHSP('Ciudad inexistente').code, RD_PROVINCES[0].code, 'sin coincidencia: por defecto');

console.log('Province HSP lookup: exact name first (Santiago Rodríguez ≠ Santiago), then partial, aliases and default.');
