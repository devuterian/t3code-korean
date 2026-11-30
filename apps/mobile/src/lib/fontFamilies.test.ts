import { describe, expect, it, vi } from "vite-plus/test";

import { DEFAULT_MOBILE_FONT_ID, resolveMobileFontId } from "./fontFamilies";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

describe("resolveMobileFontId", () => {
  it("follows the device font until a typeface is chosen", () => {
    expect(DEFAULT_MOBILE_FONT_ID).toBe("system");
    expect(resolveMobileFontId(undefined)).toBe("system");
    expect(resolveMobileFontId("not-a-font")).toBe("system");
  });

  it("keeps a chosen typeface", () => {
    expect(resolveMobileFontId("dm-sans")).toBe("dm-sans");
    expect(resolveMobileFontId("system")).toBe("system");
  });
});
