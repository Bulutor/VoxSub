"""Build the VoxSub app icon from build/logo.png.

Usage: python scripts/make-icon.py
The logo is centered on a square white canvas so Windows taskbar icons stay
legible on both light and dark themes. Run from apps/desktop.
"""
from pathlib import Path

from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "build" / "logo.png"
PNG_OUT = ROOT / "build" / "icon.png"
ICO_OUT = ROOT / "build" / "icon.ico"
ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]


def main() -> None:
    # The supplied logo has a transparent background; composite it over white
    # before measuring artwork, otherwise transparent pixels turn black in RGB.
    raw = Image.open(SOURCE).convert("RGBA")
    image = Image.alpha_composite(Image.new("RGBA", raw.size, (255, 255, 255, 255)), raw).convert("RGB")
    white = Image.new("RGB", image.size, (255, 255, 255))
    bbox = ImageChops.difference(image, white).getbbox()
    if not bbox:
        raise SystemExit("logo.png contains no visible artwork")
    crop = image.crop(bbox)
    # Keep the mark compact but never cramped: it fills 56% of the square,
    # with equal padding on all sides (the previous version used ~86% width
    # and looked bulky in the taskbar and header).
    side = round(crop.width / 0.56)
    if side % 2:
        side += 1
    canvas = Image.new("RGB", (side, side), (255, 255, 255))
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2))
    icon = canvas.resize((512, 512), Image.Resampling.LANCZOS)
    icon.save(PNG_OUT)
    icon.resize((256, 256), Image.Resampling.LANCZOS).save(ICO_OUT, format="ICO", sizes=ICO_SIZES)
    print(f"wrote {PNG_OUT.name} and {ICO_OUT.name} ({', '.join(f'{w}x{h}' for w, h in ICO_SIZES)})")


if __name__ == "__main__":
    main()
