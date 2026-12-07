# Distribuidora por provincia

Tabla única: `PROVINCE_DISTRIBUTORS` en `src/domain/provinceDistributors.ts` (pura). La usan la fábrica de propuestas nuevas, «Nueva simulación», el dock, el asistente y los agentes. Si una concesión cambia, se cambia allí y aquí; `testProvinceDistributor` exige que todas las provincias de `RD_PROVINCES` tengan la suya.

| Distribuidora | Provincias |
| --- | --- |
| EDENORTE (14) | Santiago, La Vega, Duarte, Puerto Plata, Espaillat, María Trinidad Sánchez, Monseñor Nouel, Sánchez Ramírez, Valverde, Santiago Rodríguez, Monte Cristi, Samaná, Hermanas Mirabal, Dajabón |
| EDESUR (10) | San Cristóbal, San José de Ocoa, Azua, San Juan, Elías Piña, Baoruco, Independencia, Barahona, Pedernales, Peravia |
| EDEESTE (5) | Monte Plata, Hato Mayor, San Pedro de Macorís, El Seibo, La Romana |
| Varias: **EDEESTE** (principal) y EDESUR | Santo Domingo / Distrito Nacional. El límite es la av. Máximo Gómez: al este, EDEESTE; al oeste, EDESUR |
| Varias: **EDEESTE** (principal) y CEPM | La Altagracia. CEPM: Punta Cana, Bávaro, Verón, Macao, El Cortecito y Cabeza de Toro; Higüey y el resto, EDEESTE |

«Principal» es la que se asume sin más datos. En las dos provincias compartidas es una elección de la app, no de las fuentes.

## Precedencia

1. La que dice el usuario o la factura.
2. La de Ajustes, si sirve en la provincia indicada.
3. La principal de la provincia.

Sin provincia indicada se usan la provincia y la distribuidora de Ajustes. Donde sirven varias se dice cuál se asumió. La tarifa sigue a la distribuidora (`newProposalUtility`).

Nada de esto reescribe propuestas guardadas. Si la provincia cambia a una donde la distribuidora no da servicio, el dock y el asistente avisan y ofrecen el cambio (`distributorMismatch`). Una provincia fuera de la tabla no se adivina.

## Fuentes (consultadas el 2026-12-06)

- Ministerio de Energía y Minas, provincias de cada empresa y límite de la av. Máximo Gómez: [EDENORTE](https://redeselectricas.mem.gob.do/edenorte/), [EDESUR](https://redeselectricas.mem.gob.do/edesur/), [EDEESTE](https://redeselectricas.mem.gob.do/edeeste/).
- EDENORTE, 14 provincias: [Memoria de rendición de cuentas 2017](https://edenorte.com.do/wp-content/uploads/2019/07/Memoria-Rendición-Cuentas-2017.pdf).
- EDESUR: [Memoria 2020](https://www.edesur.com.do/media/3cwdr3jx/edesur-transparencia-plan-estrategico-memorias-2020.pdf) y [Presidencia, 11 provincias](https://presidencia.gob.do/noticias/edesur-ejecutara-amplio-programa-de-recuperacion-de-poligonos-electricos-en-once).
- EDEESTE: [Historia](https://edeeste.com.do/index.php/inicio/sobre-nosotros/historia/) y [Carta Compromiso al Ciudadano](https://edeeste.com.do/wp-content/uploads/Carta-Compromiso-al-Ciudadano.pdf).
- CEPM, concesión exclusiva hasta abril de 2032: [informe CEPM, junio de 2026](https://cepm.com.do/wp-content/uploads/2026/08/Informe-CEPM-SIVEM-182-junio-2026.pdf).

Límites: no se encontró una página de la SIE con la lista por provincias. Bayahíbe (La Altagracia) lo sirve CEB, filial de CEPM. La Romana y Miches solo aparecen ligadas a CEPM en una resolución de telecomunicaciones de INDOTEL, así que no cuentan como zona de distribución suya.
