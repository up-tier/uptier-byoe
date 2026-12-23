#!/usr/bin/env python3
"""Generate the Microsoft Store (AppX) tile/logo assets for electron-builder.

Source of truth is the existing app icon, build/icon.png (the green
script-U). This script only resizes/centers that artwork at the exact
sizes electron-builder expects in build/appx/; it does not redesign it.
Non-square tiles (Wide310x150Logo, SplashScreen) keep the icon's aspect
ratio, centered on a transparent canvas, instead of stretching it.

Usage:
    pip install Pillow
    python scripts/generate-appx-assets.py

Re-run this whenever build/icon.png changes, and commit the regenerated
also runs it before building, so a stale tile cannot silently ship.
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "build" / "icon.png"
OUTPUT_DIR = ROOT / "build" / "appx"

# electron-builder AppX assets: filename -> (width, height) in pixels.
# StoreLogo, Square44x44Logo, Square150x150Logo and Wide310x150Logo are
# required; the rest are the optional assets electron-builder picks up
# when present (small/large tiles, badge/lock-screen logo, splash screen).
# Square71x71Logo/Square310x310Logo and SmallTile/LargeTile are the same
# tiles under the names used by different electron-builder versions, and
# BadgeLogo/LockScreenLogo likewise; generating both names keeps the
# package correct across versions.
ASSETS = {
    "StoreLogo.png": (50, 50),
    "Square44x44Logo.png": (44, 44),
    "Square150x150Logo.png": (150, 150),
    "Wide310x150Logo.png": (310, 150),
    "Square71x71Logo.png": (71, 71),
    "SmallTile.png": (71, 71),
    "Square310x310Logo.png": (310, 310),
    "LargeTile.png": (310, 310),
    "BadgeLogo.png": (24, 24),
    "LockScreenLogo.png": (24, 24),
    "SplashScreen.png": (620, 300),
}


def render(icon: Image.Image, width: int, height: int) -> Image.Image:
    """Fit the icon inside a transparent width x height canvas, centered."""
    fitted = icon.copy()
    fitted.thumbnail((width, height), Image.LANCZOS)
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    canvas.alpha_composite(
        fitted,
        ((width - fitted.width) // 2, (height - fitted.height) // 2),
    )
    return canvas


def main() -> None:
    icon = Image.open(SOURCE).convert("RGBA")
    print(f"source: {SOURCE.relative_to(ROOT)} ({icon.width}x{icon.height})")
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, (width, height) in ASSETS.items():
        render(icon, width, height).save(OUTPUT_DIR / name)
        print(f"  build/appx/{name}: {width}x{height}")


if __name__ == "__main__":
    main()
