# Makes the Android launcher icons and splash screen from the desktop app's icon (run once; results are committed).
import os, sys
from PIL import Image, ImageDraw
here = os.path.dirname(os.path.abspath(__file__))
res = os.path.join(here, '..', 'android', 'app', 'src', 'main', 'res')
src = Image.open(os.path.join(here, '..', '..', 'app', 'icon.png')).convert('RGBA')
legacy = {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}
for d, px in legacy.items():
    out = os.path.join(res, 'mipmap-' + d)
    src.resize((px, px), Image.LANCZOS).save(os.path.join(out, 'ic_launcher.png'))
    m = Image.new('L', (px * 4, px * 4), 0); ImageDraw.Draw(m).ellipse((0, 0, px * 4 - 1, px * 4 - 1), fill=255)
    sq = src.crop((40, 40, 472, 472)).resize((px, px), Image.LANCZOS); sq.putalpha(m.resize((px, px), Image.LANCZOS))
    sq.save(os.path.join(out, 'ic_launcher_round.png'))
    fg = 108 * px // 48   # adaptive icon foreground is 108 dp
    src.crop((40, 40, 472, 472)).resize((fg, fg), Image.LANCZOS).save(os.path.join(out, 'ic_launcher_foreground.png'))
open(os.path.join(res, 'values', 'ic_launcher_background.xml'), 'w').write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#B44FD0</color>\n</resources>\n')
# splash: dark studio background with the icon in the middle
for root, dirs, files in os.walk(res):
    for f in files:
        if f == 'splash.png':
            p = os.path.join(root, f); w, h = Image.open(p).size
            im = Image.new('RGB', (w, h), (15, 16, 19)); s = min(w, h) // 4
            ic = src.resize((s, s), Image.LANCZOS); im.paste(ic, ((w - s) // 2, (h - s) // 2), ic); im.save(p)
print('icons done')
