import { deflateSync, crc32 } from "node:zlib";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { inspectFile } from "./inspect";

const bin = (s: string) => Uint8Array.from(Buffer.from(s, "latin1"));
const cat = (...p: (Uint8Array | string)[]) => Uint8Array.from(Buffer.concat(p.map((x) => (typeof x === "string" ? Buffer.from(x, "latin1") : Buffer.from(x)))));
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return Uint8Array.from(b); };
const chunk = (type: string, data: Uint8Array) => cat(u32(data.length), type, data, u32(crc32(cat(type, data))));
const PNG_SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const png = (w = 1, h = 1, extra: Uint8Array = new Uint8Array(0)) => cat(PNG_SIG, chunk("IHDR", cat(u32(w), u32(h), Uint8Array.of(8, 0, 0, 0, 0))), extra, chunk("IDAT", Uint8Array.from(deflateSync(Buffer.of(0, 0)))), chunk("IEND", new Uint8Array(0)));
const jpeg = (w = 1, h = 1) => cat(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0xff, 0, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9));
const webp = (w = 1) => { const d = Buffer.alloc(10); d[3] = 0x9d; d[4] = 1; d[5] = 0x2a; d.writeUInt16LE(w, 6); d.writeUInt16LE(1, 8); const n = Buffer.alloc(4); n.writeUInt32LE(22); const l = Buffer.alloc(4); l.writeUInt32LE(10); return cat("RIFF", n, "WEBPVP8 ", l, d); };
const pdf = (body: string | Uint8Array = "") => cat("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n", body, "\nxref\n0 1\ntrailer << /Root 1 0 R >>\nstartxref\n0\n%%EOF\n");
const objStm = (inner: string, dict = "/Filter /FlateDecode") => { const z = Uint8Array.from(deflateSync(Buffer.from(inner))); return cat(`5 0 obj\n<< /Type /ObjStm /N 1 /First 4 ${dict} /Length ${z.length} >>\nstream\n`, z, "\nendstream\nendobj"); };
const verdict = async (mime: string, b: Uint8Array) => { const r = await inspectFile(mime, b); return r.ok ? "ok" : r.reason; };

describe("inspection of uploaded files", () => {
  it("accepts complete plain files", async () => {
    expect(await verdict("image/png", png())).toBe("ok");
    expect(await verdict("image/jpeg", jpeg())).toBe("ok");
    expect(await verdict("image/webp", webp())).toBe("ok");
    expect(await verdict("application/pdf", pdf("2 0 obj << /S /URI /URI (https://example.invalid) >> endobj"))).toBe("ok");
    expect(await verdict("application/pdf", pdf(objStm("7 0 << /Type /Page >>")))).toBe("ok");
  });
  it("refuses a wrong or unknown type", async () => {
    expect(await verdict("image/png", jpeg())).toBe("TYPE");
    expect(await verdict("application/pdf", cat("MZ", pdf()))).toBe("TYPE");
    expect(await verdict("image/svg+xml", bin("<svg onload=alert(1)>"))).toBe("TYPE");
    expect(await verdict("application/zip", png())).toBe("TYPE");
  });
  it("refuses content behind the end of the file (two files in one)", async () => {
    for (const [m, b] of [["image/png", png()], ["image/jpeg", jpeg()], ["image/webp", webp()], ["application/pdf", pdf()]] as const) expect(await verdict(m, cat(b, "PK\x03\x04 a second file")), m).toBe("TRAILING");
  });
  it("refuses cut and damaged files", async () => {
    for (const [m, b] of [["image/png", png()], ["image/jpeg", jpeg()], ["image/webp", webp()], ["application/pdf", pdf()]] as const) expect(await verdict(m, b.slice(0, b.length - 12)), m).toMatch(/BROKEN|TYPE/);
    const p = png(); p[20] = 9; // the checksum of the header no longer fits
    expect(await verdict("image/png", p)).toBe("BROKEN");
  });
  it("refuses pictures that are huge when they are opened", async () => {
    expect(await verdict("image/png", png(60000, 60000))).toBe("TOO_MANY_PIXELS");
    expect(await verdict("image/jpeg", jpeg(16000, 16000))).toBe("TOO_MANY_PIXELS");
  });
  it("refuses active content in a PDF, also with a disguised name", async () => {
    for (const x of ["/S /JavaScript /JS (app.alert(1))", "/S /J#61vaScript /JS (x)", "/S /Launch /F (cmd.exe)", "/Type /EmbeddedFile", "/XFA (x)", "/S /SubmitForm", "/S /GoToE"]) expect(await verdict("application/pdf", pdf(`2 0 obj << ${x} >> endobj`)), x).toBe("ACTIVE");
  });
  it("opens compressed object streams and refuses what it cannot open", async () => {
    expect(await verdict("application/pdf", pdf(objStm("7 0 << /S /JavaScript /JS (x) >>")))).toBe("ACTIVE");
    expect(await verdict("application/pdf", pdf(objStm("7 0 << >>", "/Filter /LZWDecode")))).toBe("UNREADABLE");
    expect(await verdict("application/pdf", pdf(objStm("7 0 << >>", "/Filter [/ASCIIHexDecode /FlateDecode]")))).toBe("UNREADABLE");
    expect(await verdict("application/pdf", pdf(objStm("0".repeat(40_000_000))))).toBe("UNREADABLE"); // 40 MB out of a few kB
    expect(await verdict("application/pdf", pdf("3 0 obj << /Filter /Standard >> endobj trailer << /Encrypt 3 0 R >>"))).toBe("ENCRYPTED");
  });
  it("refuses the standard test file of virus scanners, also inside an allowed file", async () => {
    const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR", "-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join("");
    expect(await verdict("application/pdf", pdf(`% ${eicar}`))).toBe("KNOWN_BAD");
    expect(await verdict("image/png", png(1, 1, chunk("tEXt", bin(`Comment\0${eicar}`))))).toBe("KNOWN_BAD");
    expect(await verdict("application/pdf", bin(eicar))).toBe("TYPE");
  });
  it("the server's worker runs exactly this code", () => {
    expect(readFileSync(new URL("../../../supabase/functions/connect-push/inspect.ts", import.meta.url), "utf8")).toBe(readFileSync(new URL("./inspect.ts", import.meta.url), "utf8"));
  });
});
