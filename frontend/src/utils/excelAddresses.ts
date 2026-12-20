import type { SheetData } from "read-excel-file/browser";

export const MAX_EXCEL_BYTES = 5 * 1024 * 1024;
export const MAX_EXCEL_ADDRESSES = 80; // Matches the backend batch-resolve limit.

const aliases = {
  address: ["address", "fulladdress", "deliveryaddress", "destinationaddress", "streetaddress", "street", "address1", "addressline1", "streetaddress1", "streetaddressline1", "deliveryaddress1", "deliveryaddressline1"],
  unit: ["address2", "addressline2", "streetaddress2", "streetaddressline2", "deliveryaddress2", "apartment", "apt", "unit", "suite"],
  city: ["city", "town", "locality", "deliverycity"],
  state: ["state", "province", "deliverystate"],
  zip: ["zip", "zipcode", "postalcode", "deliveryzip", "deliveryzipcode", "zip5"],
} as const;

export interface AddressColumnMapping {
  address: number;
  hasHeader: boolean;
  unit?: number;
  city?: number;
  state?: number;
  zip?: number;
}

function cellText(cell: unknown): string {
  return typeof cell === "string" || typeof cell === "number"
    ? String(cell).replace(/\s+/g, " ").trim()
    : "";
}

function rowHasData(row: readonly unknown[]): boolean {
  return row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== "");
}

function headerKey(cell: unknown): string {
  return cellText(cell).toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function firstPopulatedRow(rows: SheetData): number {
  return rows.findIndex(rowHasData);
}

export function guessAddressColumns(rows: SheetData): AddressColumnMapping {
  const first = firstPopulatedRow(rows);
  if (first < 0) return { address: -1, hasHeader: false };
  const keys = rows[first].map(headerKey);
  const find = (names: readonly string[]) => {
    const matches = keys.flatMap((key, index) => names.includes(key) ? [index] : []);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const address = find(aliases.address);
  if (address !== undefined) {
    const isFullAddress = keys[address] === "fulladdress";
    return {
      address,
      hasHeader: true,
      unit: isFullAddress ? undefined : find(aliases.unit),
      city: isFullAddress ? undefined : find(aliases.city),
      state: isFullAddress ? undefined : find(aliases.state),
      zip: isFullAddress ? undefined : find(aliases.zip),
    };
  }
  // A genuinely single-column, headerless list is safe to detect automatically.
  const used = new Set<number>();
  for (const row of rows) {
    row.forEach((value, index) => { if (rowHasData([value])) used.add(index); });
  }
  const only = used.size === 1 ? [...used][0] : -1;
  return { address: only, hasHeader: only < 0 };
}

function zipText(cell: unknown): string {
  if (typeof cell === "number" && Number.isInteger(cell) && cell >= 0 && cell <= 99999) {
    return String(cell).padStart(5, "0");
  }
  return cellText(cell);
}

export function extractExcelAddresses(rows: SheetData, mapping: AddressColumnMapping): string[] {
  const first = firstPopulatedRow(rows);
  if (first < 0) throw new Error("This worksheet is empty.");
  if (mapping.address < 0) throw new Error("Choose the column containing delivery addresses.");
  const start = first + (mapping.hasHeader ? 1 : 0);
  const addresses: string[] = [];
  const missing: number[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i];
    if (!rowHasData(row)) continue;
    const address = cellText(row[mapping.address]);
    if (!address || !/\d/.test(address) || !/\p{L}/u.test(address)) {
      missing.push(i + 1);
      continue;
    }
    const get = (column?: number) => column === undefined || column === mapping.address ? "" : cellText(row[column]);
    const unit = get(mapping.unit);
    const city = get(mapping.city);
    const state = get(mapping.state);
    const zip = mapping.zip === undefined || mapping.zip === mapping.address ? "" : zipText(row[mapping.zip]);
    addresses.push([address, unit, city, [state, zip].filter(Boolean).join(" ")].filter(Boolean).join(", "));
  }
  if (missing.length) {
    const sample = missing.slice(0, 5).join(", ");
    throw new Error(`Missing or invalid address in worksheet row${missing.length === 1 ? "" : "s"} ${sample}${missing.length > 5 ? ", …" : ""}. Check the address column before importing.`);
  }
  if (!addresses.length) throw new Error("No delivery addresses found.");
  if (addresses.length > MAX_EXCEL_ADDRESSES) {
    throw new Error(`This worksheet has ${addresses.length} addresses. Quick Route can check up to ${MAX_EXCEL_ADDRESSES} per import. Split the list into smaller routes.`);
  }
  return addresses;
}
