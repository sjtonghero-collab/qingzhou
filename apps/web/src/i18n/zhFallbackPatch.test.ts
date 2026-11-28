import { describe, expect, it } from "vite-plus/test";

import { applyZhFallbackPatch } from "./zhFallbackPatch";

describe("applyZhFallbackPatch", () => {
  it("patches known untranslated Chinese catalog keys and rebrands leftover product strings", () => {
    const patched = applyZhFallbackPatch({
      "956ff7ddb9fcbbd4": "API token",
      b922f4a5b6f53dff: "webhook URL",
      "64d380898f3dc4ee": "请更新 {host} 上的 T3 Code 后再连接。",
      arrayKey: ["请重启 ", "T3 Code", " 以完成更新"],
      b0b5de2fdc9514b5: "T3 Connect",
    });

    expect(patched["956ff7ddb9fcbbd4"]).toBe("API 令牌");
    expect(patched["b922f4a5b6f53dff"]).toBe("Webhook 地址");
    expect(patched["64d380898f3dc4ee"]).toBe("请更新 {host} 上的 青舟 后再连接。");
    expect(patched["arrayKey"]).toEqual(["请重启 ", "青舟", " 以完成更新"]);
    expect(patched["b0b5de2fdc9514b5"]).toBe("T3 Connect");
  });
});
