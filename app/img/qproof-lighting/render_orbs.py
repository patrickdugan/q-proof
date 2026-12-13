"""Deterministic design asset: four concentric elliptical Gaussian-blurred green orbs.
Lengths are logical design pixels. Rasterized together to avoid four live blur surfaces on iOS.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter
import json
root = Path(__file__).resolve().parent
size, center, radius = 2048, 1024, 135
card_ratio = 85.6 / 53.98
layers = [(32, .60), (64, .6833333333), (128, .7666666667), (256, .85)]
canvas = Image.new('RGBA', (size, size))
for blur, opacity in reversed(layers):
    mask = Image.new('L', (size, size))
    ImageDraw.Draw(mask).ellipse((center-radius, center-radius, center+radius, center+radius), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(blur)).point(lambda a: round(a * opacity))
    orb = Image.new('RGBA', (size, size), (143, 255, 83, 0))
    orb.putalpha(mask)
    canvas = Image.alpha_composite(canvas, orb)
# Compress every layer equally to the card aspect ratio, including its Gaussian falloff.
canvas = canvas.resize((size, round(size / card_ratio)), Image.Resampling.LANCZOS)
canvas.save(root / 'card-orbs.png', optimize=True)
(root / 'card-orbs.json').write_text(json.dumps({
    'canvas': list(canvas.size), 'center': [center, canvas.height / 2], 'radius': [radius, radius / card_ratio], 'card_aspect_ratio': card_ratio, 'color': '#8fff53',
    'layers': [{'blur': b, 'opacity': o} for b,o in layers],
    'method': 'Four equal concentric orbs; Gaussian blur and source-over composition; the complete field is compressed vertically to the standard card aspect ratio, making the sources and their falloff elliptical. No offset sources or floor reflection.'
}, indent=2)+'\n')
