/**
 * Service to fetch historical monthly solar radiation (HSP - Peak Sun Hours / kWh/m²/day)
 * for specific coordinates (Lat, Lng) using Open-Meteo & NASA POWER Solar APIs.
 */

export interface SolarIrradiationFetchResult {
  success: boolean;
  latitude: number;
  longitude: number;
  monthlyHSP: number[]; // 12 values (Jan-Dec) in kWh/m²/day
  avgHSP: number;
  source: string;
  error?: string;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export async function fetchSolarRadiationByCoordinates(lat: number, lng: number): Promise<SolarIrradiationFetchResult> {
  const place = { latitude: lat, longitude: lng, source: 'Open-Meteo Solar API' };
  try {
    // Open-Meteo Historical Solar Radiation endpoint for full 12 months
    const res = await fetch(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lng}&start_date=2023-01-01&end_date=2023-12-31&daily=shortwave_radiation_sum&timezone=auto`);
    if (!res.ok) throw new Error(`Error en API solar (${res.status})`);
    const { daily } = await res.json();
    if (!daily?.time || !daily.shortwave_radiation_sum) throw new Error('Formato de datos no reconocido');

    // Days (YYYY-MM-DD) grouped by month; MJ/m² to kWh/m² (1 MJ/m² = 0.277778 kWh/m²).
    const months = Array.from({ length: 12 }, () => ({ sum: 0, count: 0 }));
    (daily.time as string[]).forEach((day, index) => {
      const value: number | null = daily.shortwave_radiation_sum[index];
      if (value === null || isNaN(value)) return;
      const month = months[parseInt(day.split('-')[1], 10) - 1];
      month.sum += value * 0.277778;
      month.count += 1;
    });
    const monthlyHSP = months.map(({ sum, count }) => round2(sum / (count || 1)));
    return { success: true, ...place, monthlyHSP, avgHSP: round2(monthlyHSP.reduce((a, b) => a + b, 0) / 12) };
  } catch (err: any) {
    return { success: false, ...place, monthlyHSP: [], avgHSP: 0, error: err.message || 'No se pudo conectar a la API solar' };
  }
}
