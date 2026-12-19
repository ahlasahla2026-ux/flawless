# Draws flawless's app icons: white "fl" on the app's blue (#3157d5).
import sys
from PIL import Image, ImageDraw, ImageFont
out = sys.argv[1]
BLUE = (49, 87, 213, 255)
MARK = 'fl'  # the first letters of flawless
FONT = '/usr/share/fonts/opentype/inter/Inter-ExtraBold.otf'  # Inter ExtraBold; change the path on your computer

def draw(size, rounded, glyph_scale):
    s = size * 4  # draw large, then shrink for smooth edges
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=BLUE)
    else:
        d.rectangle([0, 0, s, s], fill=BLUE)
    font = ImageFont.truetype(FONT, int(s * glyph_scale))
    box = d.textbbox((0, 0), MARK, font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((s - w) / 2 - box[0], (s - h) / 2 - box[1]), MARK, font=font, fill='white')
    return img.resize((size, size), Image.LANCZOS)

draw(192, True, 0.5).save(f'{out}/icon-192.png')
draw(512, True, 0.5).save(f'{out}/icon-512.png')
# Maskable: full-bleed, the mark kept inside the middle 80% safe zone
draw(512, False, 0.38).save(f'{out}/icon-maskable-512.png')
# iPhone home screen: no transparency, iOS rounds the corners itself
draw(180, False, 0.48).convert('RGB').save(f'{out}/apple-touch-icon.png')
draw(48, True, 0.56).save(f'{out}/favicon.png')
