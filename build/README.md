# Build assets

electron-builder reads icons from this folder. Drop these files in before
running `npm run electron:dist:win`:

- `icon.ico`  — Windows installer + .exe icon. **256×256 multi-resolution .ico**
                (electron-builder will reject a small one-resolution file).
- `icon.icns` — macOS bundle icon (only needed for the mac dist target).
- `icon.png`  — Linux AppImage icon (512×512 PNG).

The brand mark used in-app lives at `public/logo.svg` — start from that file
when generating these binary icon formats so the desktop app icon matches the
header logo and favicon.

If you skip these, electron-builder falls back to the default Electron icon
(the gray Atom-shaped logo). The build still succeeds.

## Generating the .ico from public/logo.svg

```bash
# macOS / Linux — needs imagemagick + librsvg
# 1) Rasterize the SVG at high resolution
rsvg-convert -w 1024 -h 1304 ../public/logo.svg -o source.png
# 2) Pad to a square canvas (electron-builder wants square)
convert source.png -gravity center -background none -extent 1304x1304 icon.png
# 3) Generate the multi-res .ico
convert -density 384 -background none icon.png -define icon:auto-resize=256,128,96,64,48,32,16 icon.ico

# Or use an online converter on public/logo.svg directly:
# https://convertio.co/svg-ico/  (set output size to 256×256, pad to square)
```

If you build on Windows, electron-builder can also auto-generate the .ico from
a 1024×1024 `build/icon.png` — but cross-platform builds (e.g. on macOS) fail
unless `icon.ico` is present.

## macOS .icns

```bash
# After producing icon.png at 1024×1024:
mkdir icon.iconset
for size in 16 32 64 128 256 512; do
  sips -z $size $size icon.png --out icon.iconset/icon_${size}x${size}.png
  sips -z $((size*2)) $((size*2)) icon.png --out icon.iconset/icon_${size}x${size}@2x.png
done
iconutil -c icns icon.iconset
```
