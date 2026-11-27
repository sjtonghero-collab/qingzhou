import { QINGZHOU_BRAND_ASSETS } from "../qingzhou/brand-assets.ts";

export const BRAND_ASSET_PATHS = {
  developmentIconComposerProject: "assets/dev/app-icon.icon",
  developmentIosIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  developmentUniversalIconPng: QINGZHOU_BRAND_ASSETS.iconPng,

  productionIconComposerProject: "assets/prod/app-icon.icon",
  productionIosIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  productionMacIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  productionLinuxIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  productionWindowsIconIco: QINGZHOU_BRAND_ASSETS.iconIco,
  productionWebFaviconIco: QINGZHOU_BRAND_ASSETS.webFaviconIco,
  productionWebFavicon16Png: QINGZHOU_BRAND_ASSETS.webFavicon16Png,
  productionWebFavicon32Png: QINGZHOU_BRAND_ASSETS.webFavicon32Png,
  productionWebAppleTouchIconPng: QINGZHOU_BRAND_ASSETS.webAppleTouchIconPng,
  productionWebIcon192Png: QINGZHOU_BRAND_ASSETS.webIcon192Png,
  productionWebIcon512Png: QINGZHOU_BRAND_ASSETS.webIcon512Png,

  nightlyIconComposerProject: "assets/nightly/app-icon.icon",
  nightlyIosIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  nightlyMacIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  nightlyLinuxIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  nightlyWindowsIconIco: QINGZHOU_BRAND_ASSETS.iconIco,
  nightlyWebFaviconIco: QINGZHOU_BRAND_ASSETS.webFaviconIco,
  nightlyWebFavicon16Png: QINGZHOU_BRAND_ASSETS.webFavicon16Png,
  nightlyWebFavicon32Png: QINGZHOU_BRAND_ASSETS.webFavicon32Png,
  nightlyWebAppleTouchIconPng: QINGZHOU_BRAND_ASSETS.webAppleTouchIconPng,
  nightlyWebIcon192Png: QINGZHOU_BRAND_ASSETS.webIcon192Png,
  nightlyWebIcon512Png: QINGZHOU_BRAND_ASSETS.webIcon512Png,

  developmentDesktopIconPng: QINGZHOU_BRAND_ASSETS.iconPng,
  developmentWindowsIconIco: QINGZHOU_BRAND_ASSETS.iconIco,
  developmentWebFaviconIco: QINGZHOU_BRAND_ASSETS.webFaviconIco,
  developmentWebFavicon16Png: QINGZHOU_BRAND_ASSETS.webFavicon16Png,
  developmentWebFavicon32Png: QINGZHOU_BRAND_ASSETS.webFavicon32Png,
  developmentWebAppleTouchIconPng: QINGZHOU_BRAND_ASSETS.webAppleTouchIconPng,
  developmentWebIcon192Png: QINGZHOU_BRAND_ASSETS.webIcon192Png,
  developmentWebIcon512Png: QINGZHOU_BRAND_ASSETS.webIcon512Png,
} as const;

export type WebAssetBrand = "development" | "nightly" | "production";

export const WEB_ASSET_CHANNELS = ["latest", "nightly"] as const;

export type WebAssetChannel = (typeof WEB_ASSET_CHANNELS)[number];

export function resolveWebAssetBrandForChannel(channel: WebAssetChannel): WebAssetBrand {
  return channel === "nightly" ? "nightly" : "production";
}

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

const WEB_ICON_TARGET_FILENAMES = {
  faviconIco: "favicon.ico",
  favicon16Png: "favicon-16x16.png",
  favicon32Png: "favicon-32x32.png",
  appleTouchIconPng: "apple-touch-icon.png",
  icon192Png: "icon-192x192.png",
  icon512Png: "icon-512x512.png",
} as const;

const WEB_ICON_SOURCE_PATHS_BY_BRAND = {
  development: {
    faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.developmentWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.developmentWebIcon512Png,
  },
  nightly: {
    faviconIco: BRAND_ASSET_PATHS.nightlyWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.nightlyWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.nightlyWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.nightlyWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.nightlyWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.nightlyWebIcon512Png,
  },
  production: {
    faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.productionWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.productionWebIcon512Png,
  },
} as const satisfies Record<WebAssetBrand, Record<keyof typeof WEB_ICON_TARGET_FILENAMES, string>>;

export function resolveWebIconOverrides(
  brand: WebAssetBrand,
  targetDirectory: string,
): ReadonlyArray<IconOverride> {
  const sourcePaths = WEB_ICON_SOURCE_PATHS_BY_BRAND[brand];
  return [
    {
      sourceRelativePath: sourcePaths.faviconIco,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.faviconIco}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon16Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon16Png}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon32Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon32Png}`,
    },
    {
      sourceRelativePath: sourcePaths.appleTouchIconPng,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.appleTouchIconPng}`,
    },
    {
      sourceRelativePath: sourcePaths.icon192Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon192Png}`,
    },
    {
      sourceRelativePath: sourcePaths.icon512Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon512Png}`,
    },
  ];
}

export const DEVELOPMENT_ICON_OVERRIDES = resolveWebIconOverrides("development", "dist/client");

export const DEVELOPMENT_PUBLIC_ICON_OVERRIDES = resolveWebIconOverrides(
  "development",
  "apps/web/public",
);
