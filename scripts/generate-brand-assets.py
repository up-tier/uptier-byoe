#!/usr/bin/env python3
"""Generate Uptier BYOE brand assets from the approved green app icon.

Source: assets/brand/uptier-app-icon-green.png — the approved script-U
(wide bars, left bar shorter, small curls top-left and bottom-right),
rendered in emerald green on a white background.

The strong emerald-to-teal-to-cyan gradient is sampled from the approved
header mockup assets/brand/header-avatar-green-gradient-strong.png
(dark navy #0A1937 background, bright lime on the left through emerald
and teal to deep cyan-blue on the right):
  left bar (lime)       (33, 225, 120)
  bottom curve (emerald)(10, 205, 140)
  right bar (teal-cyan) (0, 179, 180)
The U shape itself is never redrawn: the script extracts the U's alpha
mask from the source icon (white background -> transparent) and recolors
it with the gradient above.

Outputs (all derived, do not edit by hand):
  public/uptier-logo-gradient.png      header logo (tight U, transparent)
  public/favicon.png                   square favicon (U on transparent)
  build/icon.png                       1024x1024 app icon (transparent)
  build/icon.ico                       Windows icon (multi-size)
  build/icon.icns                      macOS icon (128/256/512/1024 PNG)

Requires: Pillow (pip install pillow). Run from the repo root:
  python3 scripts/generate-brand-assets.py
"""
from __future__ import annotations

import io
import struct
from pathlib import Path

from PIL import Image, ImageChops, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "brand" / "uptier-app-icon-green.png"

# Gradient stops: (relative x across the U, RGB), sampled from the mockup.
STOPS = [
    (0.00, (33, 225, 120)),
    (0.25, (20, 215, 132)),
    (0.50, (10, 205, 140)),
    (0.75, (5, 192, 160)),
    (1.00, (0, 179, 180)),
]


def gradient_color(t: float) -> tuple[int, int, int]:
    """Linear interpolation between gradient stops at relative x t."""
    for (t0, c0), (t1, c1) in zip(STOPS, STOPS[1:]):
        if t0 <= t <= t1:
            f = 0.0 if t1 == t0 else (t - t0) / (t1 - t0)
            return tuple(round(c0[i] + (c1[i] - c0[i]) * f) for i in range(3))
    return STOPS[-1][1]


def load_gradient_u() -> Image.Image:
    """Return the source U recolored with the strong gradient, transparent bg."""
    icon = Image.open(SRC).convert("RGB")
    r, g, b = icon.split()
    # The source U is dark (at least one low channel) on pure white, so
    # alpha = 255 - min(R, G, B) recovers the U with antialiased edges.
    alpha = ImageOps.invert(ImageChops.darker(ImageChops.darker(r, g), b))
    mask = alpha.point(lambda v: 255 if v > 12 else 0)
    bbox = mask.getbbox()
    assert bbox, "no U found in source icon"
    x0, y0, x1, y1 = bbox
    w, h = x1 - x0, y1 - y0
    # Horizontal multi-stop gradient across the U's width.
    strip = Image.new("RGB", (w, 1))
    px = strip.load()
    for x in range(w):
        px[x, 0] = gradient_color(x / max(w - 1, 1))
    gradient = strip.resize((w, h)).convert("RGBA")
    # Drop sub-visible specks (alpha < 8) so transparent areas are truly clear.
    clean = alpha.crop(bbox).point(lambda v: 0 if v < 8 else v)
    gradient.putalpha(clean)
    return gradient


def fitted_square(u: Image.Image, size: int, fill: float) -> Image.Image:
    """Center the U on a transparent square canvas, scaled to `fill`."""
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    scale = min(size * fill / u.width, size * fill / u.height)
    nw, nh = round(u.width * scale), round(u.height * scale)
    resized = u.resize((nw, nh), Image.LANCZOS)
    canvas.alpha_composite(resized, ((size - nw) // 2, (size - nh) // 2))
    return canvas


def write_icns(u: Image.Image, path: Path) -> None:
    """Write a macOS .icns with PNG entries (ic07/ic08/ic09/ic10)."""
    elements = b""
    for size, code in [(128, b"ic07"), (256, b"ic08"), (512, b"ic09"), (1024, b"ic10")]:
        buf = io.BytesIO()
        fitted_square(u, size, 0.86).save(buf, format="PNG")
        data = buf.getvalue()
        elements += code + struct.pack(">I", 8 + len(data)) + data
    path.write_bytes(b"icns" + struct.pack(">I", 8 + len(elements)) + elements)


def main() -> None:
    u = load_gradient_u()
    print(f"source U: {u.width}x{u.height} (from {SRC.name})")
    # Header / website logo: tight U at 512 px tall.
    logo = u.resize((round(u.width * 512 / u.height), 512), Image.LANCZOS)
    for target in [ROOT / "public" / "uptier-logo-gradient.png",
        logo.save(target)
        print(f"wrote {target.relative_to(ROOT)} ({logo.width}x{logo.height})")
    # Square favicon.
    favicon = fitted_square(u, 192, 0.88)
    for target in [ROOT / "public" / "favicon.png",
        favicon.save(target)
        print(f"wrote {target.relative_to(ROOT)} (192x192)")
    # Desktop app icon set.
    icon_png = fitted_square(u, 1024, 0.86)
    icon_png.save(ROOT / "build" / "icon.png")
    print("wrote build/icon.png (1024x1024)")
    ico_src = fitted_square(u, 256, 0.86)
    ico_src.save(ROOT / "build" / "icon.ico", format="ICO",
                 sizes=[(16, 16), (24, 24), (32, 32), (48, 48),
                        (64, 64), (128, 128), (256, 256)])
    print("wrote build/icon.ico (16/24/32/48/64/128/256)")
    write_icns(u, ROOT / "build" / "icon.icns")
    print("wrote build/icon.icns (ic07/ic08/ic09/ic10)")


if __name__ == "__main__":
    main()
