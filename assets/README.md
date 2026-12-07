# J3 Code brand icons

Run `vp run icons:render:j3` from the repository root to regenerate the E1-b artwork for
production (yellow), development (blue), and nightly (purple). The renderer uses Node and
the scripts workspace's Sharp dependency on Windows, macOS, and Linux.

The renderer updates the platform PNG and ICO exports, the active Icon Composer SVG layers,
and the Android launcher, splash, notification, and widget artwork in their existing paths.
The public Web icon files use the development exports by default. Hosted builds select the
production or nightly files when the corresponding channel is configured.

The mobile iOS build reads the `app-icon.icon` projects directly. Production draws the complete
artwork in `text.svg`. Development and nightly stack their wordmark over `background.svg`.
Android uses the shared production wordmark inside the adaptive mask, with full-bleed
development and nightly backgrounds and channel-specific splash artwork.

Make artwork changes in `scripts/render-j3-brand-icons.ts` and regenerate the assets. The
upstream `icons:export` and `icons:export:android` commands produce different renditions.
