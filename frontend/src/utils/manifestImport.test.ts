import assert from "node:assert/strict";
import { test } from "node:test";
import { manifestAddressLines } from "./manifestImport";
import { resolveManifest } from "./resolveManifest";
import { segmentAddresses } from "./addressSegmenter";
import { applyResolvedBatchEntry, newStopFromSegment } from "./quickRouteStops";

test("import 111 parcel rows, preserve 88 distinct locations and verify in small batches", async () => {
  const rows = [
    ["Manifest Grid: Dynamic Dynamic"], ["Export metadata"], ["Date"], [],
    ["Index", "Route Name", "Seq.", "Address", "City", "State", "Zip Code", "Adds"],
    ...Array.from({length:111}, (_, i)=>[i+1,"TEST",i+1,`${12000 + i%88} Sample Rd`,"SOUTH BEND","IN","46614",null]),
  ];
  const lines = manifestAddressLines(rows);
  assert.equal(lines.length,111);
  assert.equal(new Set(lines).size,88);
  const segments = segmentAddresses(lines.join("\n"));
  assert.equal(segments.length,111);
  const addresses = segments.map((s,i)=>({...s,id:String(i)}));
  let checked = 0;
  let finalProgress = 0;
  const res = await resolveManifest(addresses, async (chunk) => {
    assert.ok(chunk.length<=8);
    checked += chunk.length;
    const results = chunk.map(row=>({
      id:row.id, rawInput:row.rawInput, normalizedInput:row.searchInput!,status:"verified" as const,
      candidate:{placeId:"mock-"+row.id, displayName:row.rawInput, houseNumber:row.rawInput.split(" ")[0],
        street:"Sample Road",city:"South Bend",state:"IN",zip:"46614",lat:41.59,lng:-86.25,
        confidence:"verified_rooftop" as const,rankReason:"Test"},
    }));
    return {results,count:{parsed:chunk.length,verified:chunk.length,needsReview:0,unresolved:0,accountedFor:chunk.length,ok:true}};
  },(done)=>{finalProgress=done;});
  assert.equal(checked,88);
  assert.equal(finalProgress,111);
  assert.equal(res.results.length,111);
  const stops = res.results.map((result,i)=>applyResolvedBatchEntry(newStopFromSegment(segments[i],result.id),result));
  assert.equal(stops.filter(s=>s.verificationStatus==="verified").length,111);
});

test("one failed verification request retains the rows for retry", async () => {
  const entries = Array.from({length:17},(_,i)=>({id:String(i),rawInput:`${i+1} Sample Rd`}));
  let calls=0;
  const response = await resolveManifest(entries, async (rows)=>{
    calls++;
    if(calls===2) throw new Error("Timeout");
    return {results:rows.map(row=>({...row,normalizedInput:row.rawInput,status:"unresolved" as const,reason:"No match"})),
      count:{parsed:rows.length,verified:0,needsReview:0,unresolved:rows.length,accountedFor:rows.length,ok:true}};
  });
  assert.equal(response.results.length,17);
  assert.equal(response.count.ok,true);
  assert.equal(response.results.filter(r=>r.reason?.includes("unavailable")).length,8);
});

test("missing data is reported, not silently skipped",()=>{
  assert.throws(()=>manifestAddressLines([["Address","City","State","Zip Code"],["12000 Sample Road","SOUTH BEND","IN",null]]),/row 2/);
});
