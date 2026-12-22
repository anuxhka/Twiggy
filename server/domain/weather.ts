// Current weather at the user's locality, for food suggestions (bonus:
// "suggestions based on time of day or weather").
//
// Source: Open-Meteo (free, no API key). Only a location rounded to about 1 km
// is sent, never the exact pin or anything about the user. Cached for 15 minutes per location,
// with a short timeout: if the service is slow or down we return null and
// everything works without weather.
export type WeatherMood = "rainy" | "hot" | "cold" | "pleasant";

export interface Weather {
  temperatureC: number;
  summary: string; // e.g. "light rain", "clear sky"
  mood: WeatherMood;
}

const CACHE_MS = 15 * 60_000;
// A failed lookup is retried after a minute, not hidden for the full 15.
const FAILED_CACHE_MS = 60_000;
const cache = new Map<string, { at: number; value: Weather | null }>();

/** WMO weather codes -> words. https://open-meteo.com/en/docs */
function describe(code: number): string {
  if (code === 0) return "clear sky";
  if (code <= 3) return "partly cloudy";
  if (code <= 48) return "foggy";
  if (code <= 57) return "drizzle";
  if (code <= 67) return code <= 63 ? "light rain" : "heavy rain";
  if (code <= 77) return "snow";
  if (code <= 82) return "rain showers";
  if (code <= 86) return "snow showers";
  return "thunderstorm";
}

export function moodOf(code: number, temperatureC: number): WeatherMood {
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || (code >= 95 && code <= 99)) return "rainy";
  if (temperatureC >= 32) return "hot";
  if (temperatureC <= 17) return "cold";
  return "pleasant";
}

export async function currentWeather(lat: number, lng: number): Promise<Weather | null> {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.value ? CACHE_MS : FAILED_CACHE_MS)) return hit.value;

  let value: Weather | null = null;
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&current=temperature_2m,weather_code&timezone=Asia%2FKolkata`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      const data = (await res.json()) as { current?: { temperature_2m: number; weather_code: number } };
      const t = data.current?.temperature_2m;
      const code = data.current?.weather_code;
      // Both must be real numbers: a null temperature would otherwise read as "0°C, cold".
      if (typeof t === "number" && Number.isFinite(t) && typeof code === "number" && Number.isFinite(code))
        value = { temperatureC: Math.round(t), summary: describe(code), mood: moodOf(code, t) };
    }
  } catch {
    value = null; // weather is a nice-to-have; never fail a request over it
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** A food angle for each kind of weather, used by Genie and the suggestion chips. */
export const WEATHER_FOOD_HINT: Record<WeatherMood, string> = {
  rainy: "it's raining, so hot street food like Pav Bhaji or Vada Pav, or a steaming biryani, suits the mood",
  hot: "it's hot, so light food like a salad or Sprouts Chaat, or a cold dessert like Rasmalai, suits the mood",
  cold: "it's cool out, so warm comforting food like Dal Makhani, Millet Khichdi or a hot curry suits the mood",
  pleasant: "the weather is pleasant, so anything goes",
};
