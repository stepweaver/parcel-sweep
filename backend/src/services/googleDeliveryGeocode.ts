import axios from "axios";
import type { AutocompleteSuggestion } from "./addressAutocomplete.js";
import { rememberPlaceGeometry } from "./addressAutocomplete.js";
import { evaluateAddressSuggestion } from "./quickRouteVerify.js";
import { streetPortion } from "./addressMatch.js";

interface GoogleResult {
  place_id: string;
  formatted_address: string;
  partial_match?: boolean;
  address_components: Array<{ long_name: string; short_name: string; types: string[] }>;
  geometry: { location: { lat: number; lng: number }; location_type: string };
}

export function exactGeocodeCandidates(input: string, results: GoogleResult[]): AutocompleteSuggestion[] {
  return results.flatMap((result) => {
    const component = (type: string, short = false) => {
      const value = result.address_components.find((part) => part.types.includes(type));
      return short ? value?.short_name : value?.long_name;
    };
    // A partial match or an area/street centroid is not a verified delivery location.
    if (result.partial_match || !["ROOFTOP", "RANGE_INTERPOLATED"].includes(result.geometry.location_type)) return [];
    if (component("country", true) !== "US" || component("administrative_area_level_1", true) !== "IN") return [];
    const candidate: AutocompleteSuggestion = {
      placeId: result.place_id,
      displayName: result.formatted_address,
      ...result.geometry.location,
      houseNumber: component("street_number"),
      street: component("route"),
      city: component("locality"),
      state: component("administrative_area_level_1", true),
      zip: component("postal_code"),
      confidence: result.geometry.location_type === "ROOFTOP" ? "verified_rooftop" : "interpolated",
      rankReason: result.geometry.location_type === "ROOFTOP" ? "Google rooftop match" : "Interpolated address",
    };
    if (!candidate.placeId || !evaluateAddressSuggestion(input, candidate).canConfirm) return [];
    return [candidate];
  });
}

/** One direct address lookup, without a fan-out of autocomplete queries. */
export async function searchGoogleDeliveryAddress(input: string): Promise<AutocompleteSuggestion[]> {
  const key = process.env.GOOGLE_GEOCODING_API_KEY?.trim();
  if (!key) return [];
  const query = streetPortion(input) === input.trim() ? `${input}, South Bend, IN` : input;
  const response = await axios.get<{ status: string; results: GoogleResult[] }>(
    "https://maps.googleapis.com/maps/api/geocode/json",
    { params: { address: query, key, region: "us" }, timeout: 5_000 },
  );
  if (response.data.status === "ZERO_RESULTS") return [];
  if (response.data.status !== "OK") throw new Error(`Google geocoding: ${response.data.status}`);
  const candidates = exactGeocodeCandidates(input, response.data.results);
  for (const candidate of candidates) {
    rememberPlaceGeometry(candidate.placeId, { lat: candidate.lat!, lng: candidate.lng! });
  }
  return candidates;
}
