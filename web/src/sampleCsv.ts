/**
 * Sample files for CSV uploads: a header row and one or two example rows, made in the browser (nothing is fetched or sent).
 * Saved with a UTF-8 byte order mark so Excel opens Indian names and ₹ correctly. Edit in Excel or Google Sheets,
 * keep the header row, then save as "CSV UTF-8" and upload.
 */
const cell = (v: string | number) => { const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function downloadSampleCsv(fileName: string, header: string[], rows: (string | number)[][]) {
  const text = [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`\uFEFF${text}`], { type: 'text/csv;charset=utf-8' }));
  a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The line shown under each "Download sample" button. */
export const SAMPLE_HINT = 'Open it in Excel or Google Sheets, replace the example rows with your own, keep the first row as it is, then save as "CSV UTF-8" and upload it here.';
