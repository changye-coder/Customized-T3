#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import sharp from "sharp";

import { BRAND_ASSET_PATHS, DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "./lib/brand-assets.ts";
import { encodePngIco, readPngDimensions, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const J_TOP = "M30 34H56V45H26V38L30 34Z";
const J_BODY = "M44 48H56V82L44 94H29L20 85V73H31.5V80.5L34.5 83.5H41L44 80.5V48Z";
const THREE_TOP = "M67 34H98L108 44V56H96V47.5L93.5 45H67V34Z";
const THREE_BOT = "M76 59H99L108 68V84L98 94H67V83H93.5L96 80.5V72.5L93.5 70H76V59Z";

const GRID_LINES =
  "M16 0V128M32 0V128M48 0V128M64 0V128M80 0V128M96 0V128M112 0V128" +
  "M0 16H128M0 32H128M0 48H128M0 64H128M0 80H128M0 96H128M0 112H128";

const CALIBRATION_COORDINATES = [24, 40, 56, 72, 88, 104];
const CALIBRATION_DOTS = CALIBRATION_COORDINATES.flatMap((y) =>
  CALIBRATION_COORDINATES.map((x) => `    <circle cx="${x}" cy="${y}" r="1.15"/>`),
).join("\n");

const HAZARD_STRIPES =
  "M20 106H25L20 111H15ZM30 106H35L30 111H25ZM40 106H45L40 111H35Z" +
  "M50 106H55L50 111H45ZM60 106H65L60 111H55Z";

const ICON_VIEWBOX = 128;
const WORDMARK_WIDTH = 108 - 20;
// Android masks 72dp of the 108dp adaptive canvas and two thirds of the splash canvas.
const ANDROID_WORDMARK_SCALE = (ICON_VIEWBOX * 0.54) / WORDMARK_WIDTH;
const ANDROID_ADAPTIVE_SIZE = 432;
const ANDROID_SPLASH_SIZE = 1152;

const CHANNELS = {
  production: {
    mobileSuffix: "prod",
    theme: {
      bgEnd: "#111315",
      frame: "#2C3038",
      slash: "#525866",
      tickMuted: "#3F4552",
      jColor: "#F3F5F7",
      accent: "#FFE600",
    },
    macos: BRAND_ASSET_PATHS.productionMacIconPng,
    universal: BRAND_ASSET_PATHS.productionLinuxIconPng,
  },
  development: {
    mobileSuffix: "dev",
    theme: {
      bgStart: "#142D4C",
      bgEnd: "#0B192C",
      texture: `<path d="${GRID_LINES}" stroke="#7DD3FC" stroke-opacity="0.13" stroke-width="0.8"/>`,
      frame: "#2B5B8E",
      slash: "#5482B3",
      tickMuted: "#2E547A",
      jColor: "#F0F9FF",
      accent: "#38BDF8",
    },
    macos: BRAND_ASSET_PATHS.developmentDesktopIconPng,
    universal: BRAND_ASSET_PATHS.developmentUniversalIconPng,
  },
  nightly: {
    mobileSuffix: "nightly",
    theme: {
      bgStart: "#1A1426",
      bgEnd: "#0D0A14",
      texture: `<g fill="#D8B4FE" fill-opacity="0.18">
${CALIBRATION_DOTS}
  </g>`,
      frame: "#392A54",
      slash: "#614D85",
      tickMuted: "#423261",
      jColor: "#F5F3FF",
      accent: "#C084FC",
    },
    macos: BRAND_ASSET_PATHS.nightlyMacIconPng,
    universal: BRAND_ASSET_PATHS.nightlyLinuxIconPng,
  },
};

type Channel = keyof typeof CHANNELS;
type IconTheme = (typeof CHANNELS)[Channel]["theme"];
type IconAsset = readonly [relativePath: string, contents: Uint8Array];

class BrandIconRenderError extends Schema.TaggedError<BrandIconRenderError>()(
  "BrandIconRenderError",
  { size: Schema.Int, cause: Schema.Defect() },
) {
  override get message() {
    return `Could not render a ${this.size}×${this.size} J3 Code icon.`;
  }
}

function wordmark(jColor: string, accent: string, scale = 1): string {
  const paths = `<path d="${J_TOP}" fill="${jColor}"/>
  <path d="${J_BODY}" fill="${jColor}"/>
  <path d="${THREE_TOP}" fill="${accent}"/>
  <path d="${THREE_BOT}" fill="${accent}"/>`;
  if (scale === 1) return paths;
  return `<g transform="translate(64 64) scale(${scale}) translate(-64 -64)">${paths}</g>`;
}

function svgDocument(body: string, dimensions = 'width="128" height="128" viewBox="0 0 128 128"') {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${dimensions} fill="none">
${body}
</svg>
`;
}

function buildJ3IconSvg(
  theme: IconTheme,
  {
    rx,
    includeWordmark = true,
    wordmarkScale = 1,
  }: {
    rx: number;
    includeWordmark?: boolean;
    wordmarkScale?: number;
  },
): string {
  const clip =
    rx > 0 ? `<rect width="128" height="128" rx="${rx}"/>` : '<rect width="128" height="128"/>';
  const gradient =
    "bgStart" in theme
      ? `
  <linearGradient id="bg" x1="0" y1="0" x2="128" y2="128" gradientUnits="userSpaceOnUse">
    <stop stop-color="${theme.bgStart}"/>
    <stop offset="1" stop-color="${theme.bgEnd}"/>
  </linearGradient>`
      : "";
  const backgroundFill = gradient ? "url(#bg)" : theme.bgEnd;
  const texture = "texture" in theme ? `\n  ${theme.texture}` : "";
  return svgDocument(`<defs>${gradient}
  <clipPath id="outer">${clip}</clipPath>
  <clipPath id="haz"><rect x="20" y="106" width="44" height="5"/></clipPath>
</defs>
<g clip-path="url(#outer)">
  <rect width="128" height="128" fill="${backgroundFill}"/>${texture}
  <path d="M12 8H105L120 23V116L116 120H23L8 105V12L12 8Z" stroke="${theme.frame}" stroke-width="1.5"/>
  <path d="M107 8H120V21L107 8Z" fill="${theme.accent}"/>
  <path d="M16 18H24M20 14V22" stroke="${theme.accent}" stroke-width="1.6"/>
  <path d="M31 21L35 15M37 21L41 15" stroke="${theme.slash}" stroke-width="1.8" stroke-linecap="square"/>${includeWordmark ? `\n  ${wordmark(theme.jColor, theme.accent, wordmarkScale)}` : ""}
  <rect x="20" y="106" width="44" height="5" fill="${theme.bgEnd}"/>
  <g clip-path="url(#haz)"><path d="${HAZARD_STRIPES}" fill="${theme.accent}"/></g>
  <rect x="72" y="107.5" width="18" height="2" fill="${theme.tickMuted}"/>
  <rect x="94" y="107.5" width="14" height="2" fill="${theme.accent}"/>
</g>`);
}

const renderPng = (svg: string, size: number) =>
  Effect.tryPromise({
    try: async () => {
      const png = await sharp(Buffer.from(svg), { density: (72 * size) / ICON_VIEWBOX })
        .png()
        .toBuffer();
      const { width, height } = readPngDimensions(png);
      if (width !== size || height !== size) {
        throw new Error(`Rendered ${width}×${height}, expected ${size}×${size}.`);
      }
      return png;
    },
    catch: (cause) => new BrandIconRenderError({ size, cause }),
  });

const renderChannel = Effect.fn("j3BrandIcons.renderChannel")(function* (channel: Channel) {
  const { mobileSuffix, theme, macos, universal } = CHANNELS[channel];
  const iconProject = BRAND_ASSET_PATHS[`${channel}IconComposerProject`];
  const rounded = buildJ3IconSvg(theme, { rx: 20 });
  const square = buildJ3IconSvg(theme, { rx: 0 });
  const favicon16 = yield* renderPng(rounded, 16);
  const favicon32 = yield* renderPng(rounded, 32);
  const favicon48 = yield* renderPng(rounded, 48);
  const favicons = new Map([
    [16, favicon16],
    [32, favicon32],
    [48, favicon48],
  ]);
  const windowsRenditions = yield* Effect.forEach(WINDOWS_ICON_SIZES, (size) => {
    const favicon = favicons.get(size);
    return (favicon ? Effect.succeed(favicon) : renderPng(rounded, size)).pipe(
      Effect.map((contents) => ({ size, contents })),
    );
  });

  const wordmarkLayer =
    channel === "production" ? square : svgDocument(wordmark(theme.jColor, theme.accent));
  const splash = buildJ3IconSvg(theme, { rx: 0, wordmarkScale: ANDROID_WORDMARK_SCALE });
  const assets: IconAsset[] = [
    [`${iconProject}/Assets/text.svg`, Buffer.from(wordmarkLayer)],
    [BRAND_ASSET_PATHS[`${channel}IosIconPng`], yield* renderPng(square, 1024)],
    [macos, yield* renderPng(buildJ3IconSvg(theme, { rx: 22 }), 1024)],
    [universal, yield* renderPng(rounded, 1024)],
    [BRAND_ASSET_PATHS[`${channel}WindowsIconIco`], encodePngIco(windowsRenditions)],
    [
      BRAND_ASSET_PATHS[`${channel}WebFaviconIco`],
      encodePngIco([...favicons].map(([size, contents]) => ({ size, contents }))),
    ],
    [BRAND_ASSET_PATHS[`${channel}WebFavicon16Png`], favicon16],
    [BRAND_ASSET_PATHS[`${channel}WebFavicon32Png`], favicon32],
    [BRAND_ASSET_PATHS[`${channel}WebAppleTouchIconPng`], yield* renderPng(rounded, 180)],
    [BRAND_ASSET_PATHS[`${channel}WebIcon192Png`], yield* renderPng(rounded, 192)],
    [BRAND_ASSET_PATHS[`${channel}WebIcon512Png`], yield* renderPng(rounded, 512)],
    [
      `apps/mobile/assets/android-splash-icon-${mobileSuffix}.png`,
      yield* renderPng(splash, ANDROID_SPLASH_SIZE),
    ],
  ];

  if (channel === "production") {
    assets.push(["assets/prod/logo.svg", Buffer.from(rounded)]);
  } else {
    const background = buildJ3IconSvg(theme, { rx: 0, includeWordmark: false });
    assets.push(
      [`${iconProject}/Assets/background.svg`, Buffer.from(background)],
      [
        `apps/mobile/assets/android-icon-background-${mobileSuffix}.png`,
        yield* renderPng(background, ANDROID_ADAPTIVE_SIZE),
      ],
    );
  }
  return assets;
});

export const renderJ3BrandIcons = Effect.fn("j3BrandIcons.render")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const generated = new Map<string, Uint8Array>();
  for (const channel of ["production", "development", "nightly"] as const) {
    for (const [target, contents] of yield* renderChannel(channel)) {
      generated.set(target, contents);
    }
  }

  for (const { sourceRelativePath, targetRelativePath } of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const source = generated.get(sourceRelativePath);
    if (!source)
      return yield* Effect.die(new Error(`Missing rendered web icon: ${sourceRelativePath}`));
    generated.set(targetRelativePath, source);
  }

  const { jColor, accent } = CHANNELS.production.theme;
  const foreground = svgDocument(wordmark(jColor, accent, ANDROID_WORDMARK_SCALE));
  const monochrome = svgDocument(wordmark("#FFFFFF", "#FFFFFF", ANDROID_WORDMARK_SCALE));
  const widget = svgDocument(
    wordmark("#000000", "#000000"),
    'width="111" height="74" viewBox="8.5 27 111 74"',
  );
  generated.set(
    "apps/mobile/assets/android-icon-foreground.png",
    yield* renderPng(foreground, ANDROID_ADAPTIVE_SIZE),
  );
  generated.set(
    "apps/mobile/assets/android-icon-mark.png",
    yield* renderPng(monochrome, ANDROID_ADAPTIVE_SIZE),
  );
  generated.set(
    "apps/mobile/assets/android-notification-icon.png",
    yield* renderPng(monochrome, 96),
  );
  generated.set("apps/mobile/assets/widget/T3Mark.svg", Buffer.from(widget));

  for (const relativePath of generated.keys()) {
    yield* fs.access(path.join(root, relativePath));
  }
  for (const [relativePath, contents] of generated) {
    const target = path.join(root, relativePath);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const temporary = yield* fs.makeTempFileScoped({ directory: path.dirname(target) });
        yield* fs.writeFile(temporary, contents);
        yield* fs.rename(temporary, target);
      }),
    );
  }
  yield* Console.log(`Rendered ${generated.size} J3 Code icon assets.`);
});

const command = Command.make("render-j3-brand-icons", {}, () => renderJ3BrandIcons());

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
