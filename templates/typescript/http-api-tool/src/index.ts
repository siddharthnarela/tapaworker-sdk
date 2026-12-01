/**
 * {{resource_name}}: calls one public JSON API (Open-Meteo) through ctx.fetch.
 *
 * ctx.fetch only reaches hosts in network.allow, only with the methods the action's internet.* permission
 * allows, and maps HTTP errors to TapAworker error codes (401/403 UNAUTHORIZED, 404 NOT_FOUND,
 * 429 RATE_LIMITED, 5xx UPSTREAM_ERROR). Never call the global fetch: it bypasses those checks.
 */
import { Resource, TapaworkerError, retry, z } from "@tapaworker/resource-sdk";

const API = "https://api.open-meteo.com/v1/forecast";

const Units = z.enum(["metric", "imperial"]);

const WeatherInput = z
  .object({
    latitude: z.number().min(-90).max(90).describe("Latitude in decimal degrees."),
    longitude: z.number().min(-180).max(180).describe("Longitude in decimal degrees."),
    units: Units.optional().describe("metric (°C, km/h) or imperial (°F, mph)."),
  })
  .strict();

const WeatherOutput = z.object({
  temperature: z.number(),
  temperature_unit: z.string(),
  wind_speed: z.number(),
  wind_speed_unit: z.string(),
  weather_code: z.number().int(),
  conditions: z.string(),
  observed_at: z.string(),
});

/** The upstream response, validated: never trust an API's shape blindly. */
const OpenMeteoResponse = z.object({
  current: z.object({ time: z.string(), temperature_2m: z.number(), wind_speed_10m: z.number(), weather_code: z.number().int() }),
  current_units: z.object({ temperature_2m: z.string(), wind_speed_10m: z.string() }),
});

// WMO weather interpretation codes (https://open-meteo.com/en/docs).
const CONDITIONS: Record<number, string> = {
  0: "Clear sky", 1: "Mainly clear", 2: "Partly cloudy", 3: "Overcast", 45: "Fog", 48: "Depositing rime fog",
  51: "Light drizzle", 53: "Drizzle", 55: "Dense drizzle", 61: "Light rain", 63: "Rain", 65: "Heavy rain",
  71: "Light snow", 73: "Snow", 75: "Heavy snow", 80: "Rain showers", 81: "Heavy rain showers", 82: "Violent rain showers",
  95: "Thunderstorm", 96: "Thunderstorm with hail", 99: "Thunderstorm with heavy hail",
};

export default Resource.create({
  actions: {
    get_current_weather: {
      description: "Returns the current temperature, wind speed and conditions at a latitude and longitude.",
      input: WeatherInput,
      output: WeatherOutput,
      permissions: ["internet.read"],
      async execute(input, ctx) {
        const units = input.units ?? Units.catch("metric").parse(ctx.config.get("default_units"));
        const url = new URL(API);
        url.searchParams.set("latitude", String(input.latitude));
        url.searchParams.set("longitude", String(input.longitude));
        url.searchParams.set("current", "temperature_2m,wind_speed_10m,weather_code");
        if (units === "imperial") {
          url.searchParams.set("temperature_unit", "fahrenheit");
          url.searchParams.set("wind_speed_unit", "mph");
        }
        // Retry transient failures (5xx, rate limits, network errors) within the deadline.
        const res = await retry(() => ctx.fetch(url, { headers: { accept: "application/json" } }), {
          retries: 2,
          minDelayMs: 100,
          signal: ctx.signal,
          onRetry: (err, attempt) => ctx.logger.warn("retrying Open-Meteo", { attempt, error: String(err) }),
        });
        const parsed = OpenMeteoResponse.safeParse(await res.json());
        if (!parsed.success) {
          throw new TapaworkerError("UPSTREAM_ERROR", "Open-Meteo returned an unexpected response", { retryable: false });
        }
        const { current, current_units } = parsed.data;
        ctx.logger.info("weather fetched", { units, code: current.weather_code });
        return {
          temperature: current.temperature_2m,
          temperature_unit: current_units.temperature_2m,
          wind_speed: current.wind_speed_10m,
          wind_speed_unit: current_units.wind_speed_10m,
          weather_code: current.weather_code,
          conditions: CONDITIONS[current.weather_code] ?? "Unknown",
          observed_at: current.time,
        };
      },
    },
  },
});
