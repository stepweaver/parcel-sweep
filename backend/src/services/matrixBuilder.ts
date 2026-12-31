import axios from "axios";
import { haversineMeters } from "./clusterer.js";
import { Cluster, LatLng, LegMetrics } from "../types/index.js";

const AVG_DRIVE_MPH = 25;
const METERS_PER_MILE = 1609.344;

interface OsrmTableResponse {
  code: string;
  durations: number[][];
  distances?: number[][];
}

interface OsrmRouteResponse {
  code: string;
  routes: Array<{
    distance: number;
    duration: number;
    geometry?: {
      type: "LineString";
      coordinates: [number, number][];
    };
  }>;
}

/**
 * Build the coordinate string expected by OSRM: "lng,lat;lng,lat;..."
 */
function toOsrmCoords(points: LatLng[]): string {
  return points.map((p) => `${p.lng},${p.lat}`).join(";");
}

/**
 * Fetch a duration matrix from the OSRM Table service for all nodes
 * (depot + cluster centroids).
 *
 * Returns an NxN matrix where matrix[i][j] is the drive duration in seconds
 * from node i to node j.  Index 0 is always the depot (start address).
 */
export async function buildDurationMatrix(
  depot: LatLng,
  clusters: Cluster[],
  osrmBaseUrl: string
): Promise<number[][]> {
  const points: LatLng[] = [depot, ...clusters.map((c) => c.centroid)];
  const coords = toOsrmCoords(points);

  const url = `${osrmBaseUrl}/table/v1/driving/${coords}`;
  const response = await axios.get<OsrmTableResponse>(url, {
    params: { annotations: "duration" },
    timeout: 60_000,
    validateStatus: (status) => status < 500,
  });

  if (response.status >= 400) {
    throw new Error(`OSRM table HTTP ${response.status} (${clusters.length} clusters)`);
  }

  if (response.data.code !== "Ok") {
    throw new Error(`OSRM table request failed: ${response.data.code}`);
  }

  return response.data.durations;
}

/** Estimate drive durations from straight-line distance at typical city speeds. */
export function buildHaversineDurationMatrix(
  depot: LatLng,
  clusters: Cluster[]
): number[][] {
  const points: LatLng[] = [depot, ...clusters.map((c) => c.centroid)];
  const n = points.length;
  const metersPerSecond = (AVG_DRIVE_MPH * METERS_PER_MILE) / 3600;
  const matrix: number[][] = Array.from({ length: n }, () => Array(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      matrix[i][j] = haversineMeters(points[i], points[j]) / metersPerSecond;
    }
  }

  return matrix;
}

export async function buildDurationMatrixWithFallback(
  depot: LatLng,
  clusters: Cluster[],
  osrmBaseUrl: string
): Promise<{ matrix: number[][]; source: "osrm" | "haversine" }> {
  try {
    const matrix = await buildDurationMatrix(depot, clusters, osrmBaseUrl);
    return { matrix, source: "osrm" };
  } catch (err) {
    console.warn(
      "[route] OSRM table unavailable, using haversine estimate:",
      err instanceof Error ? err.message : err
    );
    return { matrix: buildHaversineDurationMatrix(depot, clusters), source: "haversine" };
  }
}

/**
 * Fetch the actual driving distance and GeoJSON geometry between two points
 * using the OSRM Route service.
 */
export async function fetchLegMetrics(
  from: LatLng,
  to: LatLng,
  osrmBaseUrl: string
): Promise<LegMetrics> {
  const coords = toOsrmCoords([from, to]);
  const url = `${osrmBaseUrl}/route/v1/driving/${coords}`;

  const response = await axios.get<OsrmRouteResponse>(url, {
    params: { overview: "full", geometries: "geojson" },
    timeout: 30_000,
    validateStatus: (status) => status < 500,
  });

  if (response.status >= 400) {
    throw new Error(`OSRM route HTTP ${response.status}`);
  }

  if (response.data.code !== "Ok" || response.data.routes.length === 0) {
    throw new Error(`OSRM route request failed: ${response.data.code}`);
  }

  const route = response.data.routes[0];
  return {
    durationSeconds: route.duration,
    distanceMeters: route.distance,
    geometry: route.geometry?.coordinates ?? undefined,
  };
}

export async function fetchLegMetricsWithFallback(
  from: LatLng,
  to: LatLng,
  osrmBaseUrl: string
): Promise<LegMetrics> {
  try {
    return await fetchLegMetrics(from, to, osrmBaseUrl);
  } catch (err) {
    const distanceMeters = haversineMeters(from, to);
    const durationSeconds = (distanceMeters / METERS_PER_MILE / AVG_DRIVE_MPH) * 3600;
    return { durationSeconds, distanceMeters };
  }
}

export interface RouteMatrices {
  durations: number[][];
  distances: number[][];
  source: "osrm" | "haversine";
}

type FetchTable = (points: LatLng[], sources: number[], destinations: number[]) =>
  Promise<{ durations: number[][]; distances: number[][] }>;

// Keep the total unique coordinates in each request below the common OSRM
// 100-coordinate limit without enlarging geographic clusters or losing stops.
export const ROUTE_TABLE_BLOCK_SIZE = 40;

export async function buildQuickRouteMatrices(
  depot: LatLng,
  clusters: Cluster[],
  osrmBaseUrl: string,
  fetchTable: FetchTable = async (points, sources, destinations) => {
    const response = await axios.get<OsrmTableResponse>(
      `${osrmBaseUrl}/table/v1/driving/${toOsrmCoords(points)}`,
      {
        params: { annotations: "duration,distance", sources: sources.join(";"), destinations: destinations.join(";") },
        timeout: 15_000,
      },
    );
    if (response.data.code !== "Ok" || !response.data.distances) throw new Error("OSRM table incomplete");
    return { durations: response.data.durations, distances: response.data.distances };
  },
): Promise<RouteMatrices> {
  const points = [depot, ...clusters.map((cluster) => cluster.centroid)];
  const n = points.length;
  const durations: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
  const distances: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
  const indices = Array.from({ length: n }, (_, i) => i);
  const blocks: number[][] = [];
  for (let i = 0; i < n; i += ROUTE_TABLE_BLOCK_SIZE) {
    blocks.push(indices.slice(i, i + ROUTE_TABLE_BLOCK_SIZE));
  }
  const jobs = blocks.flatMap((from) => blocks.map((to) => ({ from, to })));
  try {
    for (let i = 0; i < jobs.length; i += 3) {
      await Promise.all(jobs.slice(i, i + 3).map(async ({ from, to }) => {
        const combined = [...new Set([...from, ...to])];
        const table = await fetchTable(
          combined.map((index) => points[index]),
          from.map((index) => combined.indexOf(index)),
          to.map((index) => combined.indexOf(index)),
        );
        for (const [r, source] of from.entries()) {
          for (const [c, destination] of to.entries()) {
            const duration = table.durations[r]?.[c];
            const distance = table.distances[r]?.[c];
            if (!Number.isFinite(duration) || !Number.isFinite(distance) || duration < 0 || distance < 0) {
              throw new Error("OSRM returned an unreachable or incomplete route");
            }
            durations[source][destination] = duration;
            distances[source][destination] = distance;
          }
        }
      }));
    }
    return { durations, distances, source: "osrm" };
  } catch {
    // No mixing partial road matrices with estimates; the whole result is
    // explicitly marked approximate so the user can decide whether to use it.
    return {
      durations: buildHaversineDurationMatrix(depot, clusters),
      distances: points.map((from) => points.map((to) => haversineMeters(from, to))),
      source: "haversine",
    };
  }
}
