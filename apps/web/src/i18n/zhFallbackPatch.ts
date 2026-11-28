/**
 * Standalone Simplified Chinese fallback patch applied at runtime on top of `zh.json`.
 * Keeps upstream `zh.json` merge conflicts near zero while fixing untranslated terms
 * and replacing leftover upstream product-name strings in Chinese UI copy.
 */
const ZH_EXACT_KEY_PATCHES: Readonly<Record<string, string>> = {
  "956ff7ddb9fcbbd4": "API 令牌",
  "8dd881ec9fd8c074": "{host} 令牌",
  b922f4a5b6f53dff: "Webhook 地址",
  "204ac030de627c0a": "Git 地址",
  "6f6dc9b7786b1f8a": "耗时区间",
  "1acde59e9137a63c": "耗时区间",
  "90bdd3b254b5264a": "耗时区间",
  "54f59582f641cbaf": "议题",
  "24303a7d08e18647": "议题",
  "8e9626aa27cb188a": "议题",
  "02d9667ff2c8e0b8": "议题 {key}：{title}",
  d1d2b3130458bf2e: "汇编",
};

function patchChineseString(value: string): string {
  // Replace upstream product name in Chinese prose while leaving protocol schemes untouched.
  if (!value.includes("T3 Code")) return value;
  return value.replaceAll("T3 Code", "青舟");
}

function patchTranslationEntry(value: unknown): unknown {
  if (typeof value === "string") {
    return patchChineseString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? patchChineseString(item) : item));
  }
  return value;
}

export function applyZhFallbackPatch(catalog: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(catalog)) {
    next[key] = patchTranslationEntry(value);
  }
  for (const [key, override] of Object.entries(ZH_EXACT_KEY_PATCHES)) {
    next[key] = override;
  }
  return next;
}
