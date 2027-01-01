import { toolApi } from "../../api/client";
import type {
  IndicesResponse,
  LocationListResponse,
  MinutelyResponse,
  WeatherLocation,
  WeatherOverview,
} from "./types";

function coordsParams(lat: number, lon: number): string {
  const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  return params.toString();
}

export function searchLocations(q: string, signal?: AbortSignal): Promise<LocationListResponse> {
  const params = new URLSearchParams({ q });
  return toolApi<LocationListResponse>("weather", `/search?${params.toString()}`, { signal });
}

export function resolveLocation(lat: number, lon: number, signal?: AbortSignal): Promise<WeatherLocation> {
  return toolApi<WeatherLocation>("weather", `/resolve?${coordsParams(lat, lon)}`, { signal });
}

export function fetchOverview(lat: number, lon: number, signal?: AbortSignal): Promise<WeatherOverview> {
  return toolApi<WeatherOverview>("weather", `/overview?${coordsParams(lat, lon)}`, { signal });
}

export function fetchIndices(lat: number, lon: number, signal?: AbortSignal): Promise<IndicesResponse> {
  return toolApi<IndicesResponse>("weather", `/indices?${coordsParams(lat, lon)}`, { signal });
}

export function fetchMinutely(lat: number, lon: number, signal?: AbortSignal): Promise<MinutelyResponse> {
  return toolApi<MinutelyResponse>("weather", `/minutely?${coordsParams(lat, lon)}`, { signal });
}
