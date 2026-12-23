import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, fromHex, hmac, hmacSha256Hex, isValidRf, pbkdf2, rfReference, safeEqual, sha1, sha256, sha256Hex, toHex, totp, utf8, verifyTotp } from "./crypto";

describe("crypto helpers (published test vectors)", () => {
  it("SHA-256 FIPS 180 vectors", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    expect(toHex(sha256(utf8("Ελληνικά")))).toHaveLength(64);
  });
  it("SHA-1 vector", () => {
    expect(toHex(sha1(utf8("abc")))).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  });
  it("HMAC-SHA256 RFC 4231 case 1 and 2", () => {
    expect(toHex(hmac(sha256, fromHex("0b".repeat(20)), "Hi There"))).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    expect(hmacSha256Hex("Jefe", "what do ya want for nothing?")).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });
  it("PBKDF2-HMAC-SHA256 RFC 7914 vector", () => {
    expect(toHex(pbkdf2("passwd", "salt", 1, 64))).toBe("55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783");
  });
  it("TOTP RFC 6238 SHA-1 vectors and verification window", () => {
    const secret = utf8("12345678901234567890");
    expect(totp(secret, 59, 8)).toBe("94287082");
    expect(totp(secret, 1111111109, 8)).toBe("07081804");
    expect(totp(secret, 20000000000, 8)).toBe("65353130");
    const code = totp(secret, 1000);
    expect(verifyTotp(secret, code, 1020)).toBe(true);
    expect(verifyTotp(secret, code, 1100)).toBe(false);
  });
  it("base32 round trip", () => {
    expect(base32Encode(utf8("foobar"))).toBe("MZXW6YTBOI");
    expect(new TextDecoder().decode(base32Decode("MZXW6YTBOI"))).toBe("foobar");
    expect(() => base32Decode("1!")).toThrow();
  });
  it("RF creditor reference ISO 11649", () => {
    expect(rfReference("539007547034")).toBe("RF18539007547034");
    expect(isValidRf("RF18 5390 0754 7034")).toBe(true);
    expect(isValidRf("RF19539007547034")).toBe(false);
    const r = rfReference("B1-U5-2027-02");
    expect(isValidRf(r)).toBe(true);
  });
  it("constant-time equality", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
