/** Read only the delivery columns; never include route metadata or tracking fields. */
type Cell = string | number | boolean | Date | null | undefined;
const clean = (cell: Cell): string => typeof cell === "string" || typeof cell === "number"
  ? String(cell).trim() : "";
const header = (cell: Cell): string => clean(cell).toLowerCase().replace(/[^a-z0-9]/g, "");

export function manifestAddressLines(rows: Cell[][]): string[] {
  const headerIndex = rows.findIndex((row) => {
    const names = row.map(header);
    return names.some((name) => ["address", "streetaddress", "deliveryaddress", "address1"].includes(name))
      && names.includes("city") && names.includes("state")
      && names.some((name) => ["zip", "zipcode", "postalcode"].includes(name));
  });
  if (headerIndex < 0) throw new Error("No Address, City, State and ZIP columns found.");
  const names = rows[headerIndex].map(header);
  const address = names.findIndex((name) => ["address", "streetaddress", "deliveryaddress", "address1"].includes(name));
  const city = names.indexOf("city");
  const state = names.indexOf("state");
  const zip = names.findIndex((name) => ["zip", "zipcode", "postalcode"].includes(name));
  const result: string[] = [];
  for (const [index, row] of rows.slice(headerIndex + 1).entries()) {
    if (!row.some((cell) => clean(cell))) continue;
    const street = clean(row[address]);
    const locality = clean(row[city]);
    const region = clean(row[state]);
    const postal = clean(row[zip]);
    if (!street || !locality || !region || !/^\d{5}(?:-\d{4})?$/.test(postal)) {
      throw new Error(`Worksheet row ${headerIndex + index + 2} is missing an address, city, state or valid ZIP.`);
    }
    result.push(`${street}, ${locality}, ${region} ${postal}`);
  }
  if (!result.length) throw new Error("The worksheet has no delivery addresses.");
  return result;
}

export async function importManifestFile(file: File): Promise<string[]> {
  if (!file.name.toLowerCase().endsWith(".xlsx")) throw new Error("Choose an Excel .xlsx workbook.");
  if (file.size > 10 * 1024 * 1024) throw new Error("Workbook exceeds 10 MB.");
  const { readSheet } = await import("read-excel-file/browser");
  const rows = await readSheet(file);
  return manifestAddressLines(rows);
}
