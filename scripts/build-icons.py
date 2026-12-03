"""Builds the favicon and app icons from the master logo (public/brand/biddr-logo.png).

The logo is not redrawn or restyled: it is cropped to its own edges, resized and placed on
the site background (#0A0A0B) with a "lighten" blend, so only the logo's own pixels show.
Run: python3 scripts/build-icons.py   (needs Pillow)
"""
from PIL import Image, ImageChops

BG = (10, 10, 11)  # #0A0A0B
SRC = "public/brand/biddr-logo.png"

logo = Image.open(SRC).convert("RGB")
# Crop to the mark's own edges (everything brighter than the near-black background).
bbox = logo.convert("L").point(lambda v: 255 if v > 24 else 0).getbbox()
mark = logo.crop(bbox)


def render(size, width_ratio, bg=BG):
    """The mark centred on a square canvas, `width_ratio` of the canvas wide (or high, if taller)."""
    canvas = Image.new("RGB", (size, size), bg)
    scale = min(size * width_ratio / mark.width, size * width_ratio / mark.height)
    w, h = max(1, round(mark.width * scale)), max(1, round(mark.height * scale))
    m = mark.resize((w, h), Image.LANCZOS)
    layer = Image.new("RGB", (size, size), (0, 0, 0))
    layer.paste(m, ((size - w) // 2, (size - h) // 2))
    return ImageChops.lighter(canvas, layer)  # logo pixels over the background, nothing redrawn


# Icons that sit on their own background: ~66% wide leaves a clear margin.
render(512, 0.66).save("public/icon-512.png", optimize=True)
render(192, 0.66).save("public/icon-192.png", optimize=True)
render(180, 0.66).save("app/apple-icon.png", optimize=True)  # opaque (RGB), as iOS wants
render(192, 0.66).save("app/icon.png", optimize=True)
# Maskable: the whole mark inside the central safe circle (80% of the icon), full-bleed background.
render(512, 0.56).save("public/icon-512-maskable.png", optimize=True)
# favicon.ico: 16, 32 and 48 px, drawn tighter so the mark reads in a tab.
sizes = [16, 32, 48]
ico = [render(s, 0.86 if s == 16 else 0.8) for s in sizes]
ico[-1].save("app/favicon.ico", format="ICO", sizes=[(s, s) for s in sizes], append_images=ico[:-1])
print("mark", mark.size)
