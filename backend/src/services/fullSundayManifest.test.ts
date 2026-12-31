import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAddressList } from "./addressParser.js";
import { buildGoogleValidationRequest } from "./googleAddressValidation.js";
import { evaluateAddressSuggestion } from "./quickRouteVerify.js";
import { exactGeocodeCandidates } from "./googleDeliveryGeocode.js";
import { buildQuickRouteMatrices } from "./matrixBuilder.js";
import { clusterStops } from "./clusterer.js";
import { optimizeRoute } from "./routeOptimizer.js";

test("111 full addresses remain separate and a 5-digit house is never interpreted as a ZIP", async () => {
  const lines = Array.from({length: 111}, (_, i) => `${12000+i} Sample Rd, South Bend, IN 46614`);
  const parsed = await parseAddressList(lines.join("\n"));
  assert.equal(parsed.addresses.length, 111);
  for (const [i, row] of parsed.addresses.entries()) {
    assert.equal(row.addressInput, lines[i]);
    const street = `${12000+i} Sample Rd`;
    assert.equal(buildGoogleValidationRequest(street).address.postalCode, undefined);
    const request = buildGoogleValidationRequest(row.addressInput);
    assert.equal(request.address.postalCode, "46614");
    assert.deepEqual(request.address.addressLines, [street]);
    const result = {
      placeId: `mock-${i}`, displayName: row.addressInput, houseNumber: String(12000+i),
      street: "Sample Road", city: "South Bend", state: "IN", zip: "46614",
      lat: 41.59, lng: -86.25, confidence: "verified_rooftop" as const,
    };
    assert.equal(evaluateAddressSuggestion(row.addressInput, result).verificationStatus, "verified");
    assert.notEqual(evaluateAddressSuggestion(row.addressInput, {...result, zip: "46613"}).verificationStatus, "verified");
    assert.notEqual(evaluateAddressSuggestion(row.addressInput, {...result, street: "Other Road"}).verificationStatus, "verified");
  }
});

test("direct Google geocoding requires exact premise and matching postal code", () => {
  const components = [
    ["street_number", "12001"], ["route", "Sample Road"], ["locality", "South Bend"],
    ["administrative_area_level_1", "IN"], ["postal_code", "46614"], ["country", "US"],
  ].map(([type, value]) => ({types: [type], long_name:value, short_name:value}));
  const input = "12001 Sample Rd, South Bend, IN 46614";
  const result = {
    place_id: "mock", formatted_address: input, address_components: components,
    geometry: {location:{lat:41.59, lng:-86.25}, location_type:"ROOFTOP"},
  };
  assert.equal(exactGeocodeCandidates(input, [result])[0]?.confidence, "verified_rooftop");
  assert.equal(exactGeocodeCandidates(input, [{...result, partial_match:true}]).length, 0);
  assert.equal(exactGeocodeCandidates(input, [{...result, geometry:{...result.geometry, location_type:"GEOMETRIC_CENTER"}}]).length, 0);
  assert.equal(exactGeocodeCandidates(input.replace("46614","46613"), [result]).length, 0);
});

test("111 distinct locations route without exceeding OSRM table size and no stops are lost", async () => {
  const depot = {lat:41.59,lng:-86.25};
  const deliveries = Array.from({length:111}, (_, i) => ({
    address: `${12000+i} Sample Rd`, lat:41.60 + Math.floor(i/12)*0.002,
    lng:-86.30 + (i%12)*0.002, packageCount:1,
  }));
  const clusters = clusterStops(deliveries, 50);
  assert.equal(clusters.length, 111);
  let calls = 0;
  const matrices = await buildQuickRouteMatrices(depot, clusters, "", async (points, sources, destinations) => {
    calls++;
    assert.ok(points.length <= 80);
    const distances = sources.map((s) => destinations.map(d => Math.hypot(points[s].lat-points[d].lat,points[s].lng-points[d].lng)*100_000));
    return {distances, durations: distances.map(row=>row.map(m=>m/10))};
  });
  assert.equal(matrices.source, "osrm");
  assert.equal(calls, 9);
  assert.equal(matrices.durations.length, 112);
  const order = optimizeRoute(matrices.durations);
  assert.equal(order.length, 111);
  assert.equal(new Set(order).size, 111);
  assert.equal(order.reduce((n,index)=>n+clusters[index].totalPackages,0),111);
  const fallback = await buildQuickRouteMatrices(depot, clusters, "", async () => {throw new Error("unavailable");});
  assert.equal(fallback.source, "haversine");
  assert.equal(optimizeRoute(fallback.durations).length,111);
});
