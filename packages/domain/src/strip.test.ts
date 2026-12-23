import { describe, expect, it } from "vitest";
import { inspectFile } from "./inspect";
import { stripPrivate } from "./strip";

const cat = (...p: (Uint8Array | string | number[])[]) => Uint8Array.from(Buffer.concat(p.map((x) => (typeof x === "string" ? Buffer.from(x, "latin1") : Buffer.from(x)))));
const seg = (m: number, body: Uint8Array) => cat([0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255], body);
const exif = (rotation: number) => cat("Exif\0\0II*\0", [8, 0, 0, 0, 2, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, rotation, 0, 0, 0, 0x25, 0x88, 4, 0, 1, 0, 0, 0, 99, 0, 0, 0, 0, 0, 0, 0], "GPS 37.97 23.72");
const SOF = seg(0xc0, cat([8, 0, 1, 0, 1, 1, 1, 0x11, 0])), SOS = cat(seg(0xda, cat([1, 1, 0, 0, 63, 0])), [0x12, 0xff, 0, 0x34, 0xff, 0xd0, 0x56]), EOI = [0xff, 0xd9];
const photo = (rotation: number, tail = "") => cat([0xff, 0xd8], seg(0xe0, cat("JFIF\0")), seg(0xe1, exif(rotation)), seg(0xe2, cat("ICC_PROFILE\0profile")), seg(0xed, cat("Photoshop 3.0 author")), seg(0xfe, cat("my comment")), SOF, SOS, EOI, tail);
const str = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("hidden data in photos", () => {
  it("removes place, author and comments, keeps the picture, the colours and the rotation", async () => {
    const out = stripPrivate("image/jpeg", photo(6));
    expect(str(out)).not.toMatch(/GPS|Photoshop|my comment/);
    expect(str(out)).toMatch(/JFIF[^]*ICC_PROFILE/);
    expect(str(out)).toContain(str(cat(SOF, SOS, EOI)));
    expect(str(out)).toContain("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06");
    expect(await inspectFile("image/jpeg", out)).toEqual({ ok: true });
    expect(str(stripPrivate("image/jpeg", photo(1)))).not.toContain("Exif");
    expect(stripPrivate("image/jpeg", out)).toEqual(out); // a second run changes nothing
  });
  it("cuts off a video or a second picture that a phone added behind the photo", async () => {
    const p = photo(1, "ftypmp42 motion photo with sound");
    expect(await inspectFile("image/jpeg", p)).toEqual({ ok: false, reason: "TRAILING" });
    expect(await inspectFile("image/jpeg", stripPrivate("image/jpeg", p))).toEqual({ ok: true });
  });
  it("returns a file without the expected form unchanged, so the check refuses it", () => {
    for (const b of [cat("no picture"), photo(1).slice(0, 60), cat([0xff, 0xd8, 0xff]), new Uint8Array(0)]) for (const m of ["image/jpeg", "image/png", "image/webp", "application/pdf"]) expect(stripPrivate(m, b)).toEqual(b);
  });
});
