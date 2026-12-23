import { describe, expect, it } from "vitest";
import { readXlsx, planImport } from "./structureImport";

// Synthetic two-row workbooks made once with a standard zip tool: deflate and stored entries.
const DEFLATE = "UEsDBBQAAAAIAJdSlV3HHBc8CgAAAAgAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLMJqSxILda3AwBQSwMEFAAAAAgAl1KVXTeRkZ1PAAAAmAAAABQAAAB4bC9zaGFyZWRTdHJpbmdzLnhtbLMpLi6xsynOtLMpsUsqzcxJycxLt9EHCumDxCDiyfkpqehiJZUFGGLl8bmZOeiCTjn5ydkKaom5BdYK/nkYehILEotKclPzShAS+iAnAQBQSwMEFAAAAAgAl1KVXaiGbBSeAAAAzAEAABgAAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWx9kVEKgzAMQK8ivUBsusE+YmCbN9jPfkUKKxsKbdHrr+qotTi/0vSF5IXQ2Nu3e2ntmeZQN75hsv1Y2EpIwdROj6sUha+EC/nAJcHABO2P3VImt+yeMtyyOmUqMgizowBGAUyKT5nAwkz3MZ1+eBtqjGPy/Aw2YS+YslUp7XTOlHBZAst9HRV11IGO+qeDezrqQEfNv5fcBpJLwXrAL1BLAQIUAxQAAAAIAJdSlV3HHBc8CgAAAAgAAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAl1KVXTeRkZ1PAAAAmAAAABQAAAAAAAAAAAAAAIABOwAAAHhsL3NoYXJlZFN0cmluZ3MueG1sUEsBAhQDFAAAAAgAl1KVXaiGbBSeAAAAzAEAABgAAAAAAAAAAAAAAIABvAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbFBLBQYAAAAAAwADAMkAAACQAQAAAAA=";
const STORED = "UEsDBBQAAAAAAJdSlV3HHBc8CAAAAAgAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbDxUeXBlcy8+UEsDBBQAAAAAAJdSlV03kZGdmAAAAJgAAAAUAAAAeGwvc2hhcmVkU3RyaW5ncy54bWw8c3N0PjxzaT48dD5idWlsZGluZzwvdD48L3NpPjxzaT48dD5jb2RlPC90Pjwvc2k+PHNpPjx0PnR5cGU8L3Q+PC9zaT48c2k+PHQ+d19taWw8L3Q+PC9zaT48c2k+PHQ+QmxvY2sgJmFtcDsgT25lPC90Pjwvc2k+PHNpPjx0PmFwYXJ0bWVudDwvdD48L3NpPjwvc3N0PlBLAwQUAAAAAACXUpVdqIZsFMwBAADMAQAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbDx3b3Jrc2hlZXQ+PHNoZWV0RGF0YT48cm93IHI9IjEiPjxjIHI9IkExIiB0PSJzIj48dj4wPC92PjwvYz48YyByPSJCMSIgdD0icyI+PHY+MTwvdj48L2M+PGMgcj0iQzEiIHQ9InMiPjx2PjI8L3Y+PC9jPjxjIHI9IkQxIiB0PSJzIj48dj4zPC92PjwvYz48L3Jvdz48cm93IHI9IjIiPjxjIHI9IkEyIiB0PSJzIj48dj40PC92PjwvYz48YyByPSJCMiIgdD0iaW5saW5lU3RyIj48aXM+PHQ+WDE8L3Q+PC9pcz48L2M+PGMgcj0iQzIiIHQ9InMiPjx2PjU8L3Y+PC9jPjxjIHI9IkQyIj48dj4xMjA8L3Y+PC9jPjwvcm93Pjxyb3cgcj0iMyI+PGMgcj0iQTMiIHQ9InMiPjx2PjQ8L3Y+PC9jPjxjIHI9IkIzIiB0PSJpbmxpbmVTdHIiPjxpcz48dD5YMjwvdD48L2lzPjwvYz48YyByPSJDMyIgdD0icyI+PHY+NTwvdj48L2M+PGMgcj0iRDMiPjx2PjgwPC92PjwvYz48L3Jvdz48L3NoZWV0RGF0YT48L3dvcmtzaGVldD5QSwECFAMUAAAAAACXUpVdxxwXPAgAAAAIAAAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAAAJdSlV03kZGdmAAAAJgAAAAUAAAAAAAAAAAAAACAATkAAAB4bC9zaGFyZWRTdHJpbmdzLnhtbFBLAQIUAxQAAAAAAJdSlV2ohmwUzAEAAMwBAAAYAAAAAAAAAAAAAACAAQMBAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWxQSwUGAAAAAAMAAwDJAAAABQMAAAAA";
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe("xlsx reader", () => {
  for (const [name, data] of [["deflate", DEFLATE], ["stored", STORED]] as const) {
    it(`reads shared strings, inline strings and numbers (${name})`, async () => {
      const t = await readXlsx(bytes(data));
      expect(t).toEqual([["building", "code", "type", "w_mil"], ["Block & One", "X1", "apartment", "120"], ["Block & One", "X2", "apartment", "80"]]);
      // A building without a postal address is refused as a whole.
      const noAddr = planImport(t, { from: "2027-02-01", existingCodes: [] });
      expect(noAddr.errors.map((e) => e.message).join()).toMatch(/no postal address/);
      const withAddr = t.map((r, i) => [...r, ...(i === 0 ? ["street", "number", "postal_code", "city", "country"] : i === 1 ? ["Test St", "1", "10000", "Athens", "GR"] : ["", "", "", "", ""])]);
      const plan = planImport(withAddr, { from: "2027-02-01", existingCodes: [] });
      expect(plan.errors).toEqual([]);
      expect(plan.units.map((u) => u.weights["mil"])).toEqual([120, 80]);
    });
  }
  it("refuses files that are not a workbook and truncated archives", async () => {
    await expect(readXlsx(new TextEncoder().encode("hello"))).rejects.toThrow(/NOT_XLSX/);
    await expect(readXlsx(bytes(DEFLATE).subarray(0, 40))).rejects.toThrow();
  });
});
