import { useMemo, useState } from "react";
import type { Sheet } from "read-excel-file/browser";
import {
  extractExcelAddresses,
  firstPopulatedRow,
  guessAddressColumns,
  MAX_EXCEL_BYTES,
  type AddressColumnMapping,
} from "../utils/excelAddresses";

interface ExcelAddressImportProps {
  disabled: boolean;
  onImport: (addresses: string[]) => void;
}

export function ExcelAddressImport({ disabled, onImport }: ExcelAddressImportProps) {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [selected, setSelected] = useState(0);
  const [mapping, setMapping] = useState<AddressColumnMapping>({ address: -1, hasHeader: true });
  const [fileName, setFileName] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const sheet = sheets[selected];
  const preview = useMemo(() => {
    if (!sheet) return { addresses: [], error: "" };
    try {
      return { addresses: extractExcelAddresses(sheet.data, mapping), error: "" };
    } catch (err) {
      return { addresses: [], error: err instanceof Error ? err.message : "Couldn't read delivery addresses." };
    }
  }, [sheet, mapping]);

  const loadFile = async (file: File) => {
    setError("");
    setSheets([]);
    setFileName("");
    if (!/\.xlsx$/i.test(file.name)) {
      setError("Choose an Excel .xlsx workbook. Older .xls files must be saved as .xlsx first.");
      return;
    }
    if (file.size > MAX_EXCEL_BYTES) {
      setError("Choose an Excel workbook under 5 MB.");
      return;
    }
    setReading(true);
    try {
      const { default: readExcel } = await import("read-excel-file/browser");
      const workbook = await readExcel(file);
      if (!workbook.length) throw new Error("Empty workbook");
      const first = Math.max(0, workbook.findIndex((s) => guessAddressColumns(s.data).address >= 0));
      setSheets(workbook);
      setSelected(first);
      setMapping(guessAddressColumns(workbook[first].data));
      setFileName(file.name);
    } catch {
      setError("Couldn't open this workbook. Make sure it's a valid, unprotected .xlsx file.");
    } finally {
      setReading(false);
    }
  };

  const selectSheet = (index: number) => {
    setSelected(index);
    setMapping(guessAddressColumns(sheets[index].data));
  };

  const firstRow = sheet?.data[firstPopulatedRow(sheet.data)] ?? [];
  const columnCount = sheet?.data.reduce((max, row) => Math.max(max, row.length), 0) ?? 0;
  return (
    <div className="qr-excel-import">
      <label htmlFor="qr-excel-file" className="batch-entry-copy">Or upload an Excel file (.xlsx)</label>
      <input
        id="qr-excel-file"
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={disabled || reading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void loadFile(file);
        }}
      />
      {reading && <p className="text-muted" role="status">Reading workbook…</p>}
      {error && <p className="batch-entry-error" role="alert">{error}</p>}
      {sheet && (
        <>
          <p className="text-muted">{fileName}</p>
          {sheets.length > 1 && (
            <label>
              Worksheet
              <select value={selected} disabled={disabled} onChange={(event) => selectSheet(Number(event.target.value))}>
                {sheets.map((item, index) => <option key={index} value={index}>{item.sheet}</option>)}
              </select>
            </label>
          )}
          <label>
            Address column
            <select
              value={mapping.address}
              disabled={disabled}
              onChange={(event) => setMapping({ ...mapping, address: Number(event.target.value) })}
            >
              <option value={-1}>Select column…</option>
              {Array.from({ length: columnCount }, (_, index) => (
                <option key={index} value={index}>
                  Column {index + 1}{mapping.hasHeader && typeof firstRow[index] === "string" ? ` — ${firstRow[index]}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="batch-entry-clear">
            <input
              type="checkbox"
              checked={mapping.hasHeader}
              disabled={disabled}
              onChange={(event) => setMapping({ address: mapping.address, hasHeader: event.target.checked })}
            />
            First populated row is a header
          </label>
          {preview.error ? (
            <p className="batch-entry-error" role="alert">{preview.error}</p>
          ) : (
            <>
              <p role="status">{preview.addresses.length} address{preview.addresses.length === 1 ? "" : "es"} found</p>
              <ul className="qr-excel-preview">
                {preview.addresses.slice(0, 3).map((address, index) => <li key={index}>{address}</li>)}
                {preview.addresses.length > 3 && <li>…and {preview.addresses.length - 3} more</li>}
              </ul>
              <button
                type="button"
                className="btn-secondary"
                disabled={disabled || !preview.addresses.length}
                onClick={() => onImport(preview.addresses)}
              >
                Check {preview.addresses.length} addresses
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
