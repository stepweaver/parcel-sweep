import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import readExcel from "read-excel-file/node";
import { extractExcelAddresses, guessAddressColumns, MAX_EXCEL_ADDRESSES } from "./excelAddresses";

describe("Excel delivery address import", () => {
  it("reads a real .xlsx workbook with 70 address rows and ignores recipient/tracking fields", async () => {
    const workbook = await readExcel(fileURLToPath(new URL("./testdata/addresses.xlsx", import.meta.url)));
    assert.equal(workbook.length, 2);
    const rows = workbook[0].data;
    const addresses = extractExcelAddresses(rows, guessAddressColumns(rows));
    assert.equal(addresses.length, 70);
    assert.equal(addresses[0], "100 Example Avenue, South Bend, IN 46614");
    assert.equal(addresses[69], "169 Example Avenue, South Bend, IN 46614");
    assert.ok(addresses.every((address) => !address.includes("TEST ONLY") && !address.includes("FAKE")));
    const headerless = workbook[1].data;
    const list = extractExcelAddresses(headerless, guessAddressColumns(headerless));
    assert.equal(list.length, 3);
    assert.equal(list[0], list[1]); // duplicates are preserved for review
  });

  it("maps standard manifest columns, skips empty rows and keeps apartment and ZIP", () => {
    const rows = [
      [null, null, null, null],
      ["address_line_1", "address_line_2", "city", "state", "zip"],
      ["12 Example St", "Apt 5", "Test City", "CT", 6010],
      [null, null, null, null, null],
      ["13 Example St", null, "Test City", "CT", "06010"],
    ];
    assert.deepEqual(extractExcelAddresses(rows, guessAddressColumns(rows)), [
      "12 Example St, Apt 5, Test City, CT 06010",
      "13 Example St, Test City, CT 06010",
    ]);
  });

  it("doesn't guess among unknown columns; supports a manually chosen address column", () => {
    const rows = [["ID", "Location"], ["A", "1 Example Rd"], ["B", "2 Example Rd"]];
    assert.equal(guessAddressColumns(rows).address, -1);
    assert.throws(() => extractExcelAddresses(rows, guessAddressColumns(rows)), /Choose the column/);
    assert.deepEqual(extractExcelAddresses(rows, { address: 1, hasHeader: true }), ["1 Example Rd", "2 Example Rd"]);
  });

  it("does not mistake a nonnumeric first delivery row for a header", () => {
    const rows = [["PO Box 42"], ["12 Example St"]];
    assert.equal(guessAddressColumns(rows).hasHeader, false);
    assert.deepEqual(extractExcelAddresses(rows, guessAddressColumns(rows)), ["PO Box 42", "12 Example St"]);
  });

  it("reports data rows with missing addresses instead of silently dropping them", () => {
    const rows = [["Address", "Tracking"], ["12 Example St", "X"], [null, "Y"]];
    assert.throws(() => extractExcelAddresses(rows, guessAddressColumns(rows)), /row 3/);
  });

  it("refuses an oversized or empty worksheet without truncating stops", () => {
    const rows = [["Address"], ...Array.from({ length: MAX_EXCEL_ADDRESSES + 1 }, (_, index) => [`${index + 1} Example Rd`])];
    assert.throws(() => extractExcelAddresses(rows, guessAddressColumns(rows)), /81 addresses/);
    assert.throws(() => extractExcelAddresses([], { address: 0, hasHeader: false }), /empty/);
  });

  it("keeps a number after a street suffix in the same spreadsheet row", () => {
    const rows = [["Full Address"], ["12 Example St 12345"], ["14 Example St, Unit 2"]];
    assert.deepEqual(extractExcelAddresses(rows, guessAddressColumns(rows)), ["12 Example St 12345", "14 Example St, Unit 2"]);
  });
});
