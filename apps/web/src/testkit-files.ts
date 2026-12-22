/** A small, complete PDF for tests. Synthetic. */
export const PDF: Uint8Array<ArrayBuffer> = new TextEncoder().encode(["%PDF-1.4", "1 0 obj", "<< /Type /Catalog /Pages 2 0 R >>", "endobj", "2 0 obj", "<< /Type /Pages /Kids [] /Count 0 >>", "endobj", "trailer << /Root 1 0 R >>", "startxref", "0", "%%EOF", ""].join("\n"));
