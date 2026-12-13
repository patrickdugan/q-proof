"""A faint, truly blurred inner reflection, clipped inside a 22-point rounded card."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageChops
root = Path(__file__).resolve().parent
scale = 3
w, h = 354 * scale, 223 * scale
mask = Image.new('L', (w, h))
ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=22 * scale, fill=255)
# Pad before blurring so all four sides receive an inside reflection, not just the corners.
pad = 24 * scale
field = Image.new('L', (w + 2 * pad, h + 2 * pad), 255)
field.paste(ImageChops.invert(mask), (pad, pad))
reflection = field.filter(ImageFilter.GaussianBlur(5 * scale)).crop((pad, pad, pad + w, pad + h))
reflection = ImageChops.multiply(reflection, mask)
rgba = Image.new('RGBA', (w, h))
pixels = rgba.load()
alpha = reflection.load()
for y in range(h):
    t = y / (h - 1)
    # Green gradient, restrained enough to stay an interior reflection rather than a rim light.
    rgb = (round(167 - 79*t), 255, round(130 - 47*t))
    for x in range(w):
        pixels[x,y] = (*rgb, round(alpha[x,y] * (0.20 - 0.08*t)))
rgba.save(root / 'glass-inner-edge@3x.png', optimize=True)
rgba.resize((354, 223), Image.Resampling.LANCZOS).save(root / 'glass-inner-edge.png', optimize=True)
