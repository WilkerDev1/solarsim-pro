import { scriptJson } from './escaping';
import { THEME_TOGGLE_SCRIPT } from './theme';

/** Gráficos de la propuesta (balance mensual y beneficio acumulado). El guion se ejecuta en el navegador del cliente. */
export function proposalChartsScript(data: { months: any[]; showSelfConsumption: boolean; cumulative: Array<{ year: number; cumulative: number }> }): string {
  const monthly = (key: string) => scriptJson(data.months.map((month) => Math.round(month[key] || 0)));
  return `<script>
    ${THEME_TOGGLE_SCRIPT}
    document.addEventListener('DOMContentLoaded', function () {
      const isMobile = window.innerWidth < 640;
      // Colores de los gráficos: variables del tema (claro u oscuro), releídas al cambiar de tema o al imprimir.
      const themeColor = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
      const charts = [];
      function addChart(canvas, data, options) {
        charts.push(new Chart(canvas, { type: 'bar', data: data, options: {
          responsive: true,
          maintainAspectRatio: false,
          ...options.interaction,
          plugins: { legend: { display: false }, tooltip: { backgroundColor: themeColor('--chart-tooltip'), padding: isMobile ? 8 : 10, boxPadding: 4, ...options.tooltip } },
          scales: {
            x: { grid: { display: false }, ticks: { color: themeColor('--chart-tick'), ...options.xTicks } },
            y: { grid: { color: themeColor('--chart-grid') }, ticks: { color: themeColor('--chart-tick'), font: { family: 'JetBrains Mono', size: isMobile ? 9 : 10 }, ...options.yTicks } }
          }
        } }));
      }
      function bars(label, data, color, order) { return { type: 'bar', label: label, data: data, backgroundColor: themeColor(color), borderRadius: isMobile ? 3 : 4, order: order }; }

      const energyCtx = document.getElementById('energyChart');
      if (energyCtx) addChart(energyCtx, {
        labels: ${scriptJson(data.months.map((month) => month.month || ''))},
        datasets: [
          bars('Consumo (kWh)', ${monthly('consumptionKWh')}, '--chart-consumption', 1),
          bars('Producción Solar (kWh)', ${monthly('productionKWh')}, '--chart-production', 2)${data.showSelfConsumption ? `,
          { type: 'line', label: 'Autoconsumo en sitio (kWh)', data: ${monthly('solarSelfConsumedKWh')}, borderColor: themeColor('--chart-self'), backgroundColor: themeColor('--chart-self'), tension: 0.2, pointRadius: 2, order: 0 }` : ''}
        ]
      }, {
        interaction: { interaction: { intersect: false, mode: 'index' } },
        tooltip: { titleFont: { family: 'Plus Jakarta Sans', weight: 'bold', size: isMobile ? 11 : 12 }, bodyFont: { family: 'JetBrains Mono', size: isMobile ? 10 : 12 } },
        xTicks: { font: { family: 'Plus Jakarta Sans', size: isMobile ? 9 : 10, weight: 'bold' }, maxRotation: isMobile ? 45 : 0 }
      });

      // Sin comparación de ahorro no hay lienzo de beneficio. Años con saldo negativo en el color de recuperación; con beneficio neto, en el positivo.
      const cumValues = ${scriptJson(data.cumulative.map((point) => Math.round(point.cumulative)))};
      const cumCtx = document.getElementById('cumulativeChart');
      if (cumCtx) addChart(cumCtx, {
        labels: ${scriptJson(data.cumulative.map((point) => `Año ${point.year}`))},
        datasets: [{ label: 'Beneficio Acumulado (USD)', data: cumValues, backgroundColor: cumColorsFor(cumValues), borderRadius: isMobile ? 2 : 3 }]
      }, {
        tooltip: { callbacks: { label: function (context) { return 'Beneficio: US$ ' + context.parsed.y.toLocaleString(); } } },
        xTicks: { font: { family: 'Plus Jakarta Sans', size: isMobile ? 8 : 9 }, maxTicksLimit: isMobile ? 7 : 14 },
        yTicks: { callback: function (value) { return '$' + (value / 1000).toFixed(0) + 'k'; } }
      });

      function repaintCharts() {
        const tick = themeColor('--chart-tick');
        charts.forEach(function (chart) {
          chart.options.scales.x.ticks.color = tick;
          chart.options.scales.y.ticks.color = tick;
          chart.options.scales.y.grid.color = themeColor('--chart-grid');
          chart.options.plugins.tooltip.backgroundColor = themeColor('--chart-tooltip');
          const sets = chart.data.datasets;
          if (chart.canvas.id === 'energyChart') {
            sets[0].backgroundColor = themeColor('--chart-consumption');
            sets[1].backgroundColor = themeColor('--chart-production');
            if (sets[2]) sets[2].borderColor = sets[2].backgroundColor = themeColor('--chart-self');
          } else {
            sets[0].backgroundColor = cumColorsFor(sets[0].data);
          }
          // El modo 'none' de Chart.js no refresca las opciones compartidas de las barras: actualización
          // normal sin animación, para que el lienzo quede listo también al imprimir.
          const animation = chart.options.animation;
          chart.options.animation = false;
          chart.update();
          chart.options.animation = animation;
        });
      }
      function cumColorsFor(values) { return values.map(function (v) { return v < 0 ? themeColor('--chart-negative') : themeColor('--chart-positive'); }); }
      function onMedia(query, listener) {
        const media = window.matchMedia && window.matchMedia(query);
        if (media && media.addEventListener) media.addEventListener('change', listener);
      }
      document.addEventListener('pv-themechange', repaintCharts);
      onMedia('(prefers-color-scheme: dark)', repaintCharts);
      // El papel siempre en claro: los lienzos se repintan con el tema claro mientras se imprime.
      // La página ya sale en claro por CSS; esto solo afecta a los lienzos, que CSS no puede repintar.
      function printing(on) {
        if (on === document.documentElement.hasAttribute('data-print')) return;
        if (on) document.documentElement.setAttribute('data-print', ''); else document.documentElement.removeAttribute('data-print');
        repaintCharts();
      }
      window.addEventListener('beforeprint', function () { printing(true); });
      window.addEventListener('afterprint', function () { printing(false); });
      onMedia('print', function (event) { printing(event.matches); });
    });
  </script>`;
}
