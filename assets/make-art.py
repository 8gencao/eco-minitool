#!/usr/bin/env python3
"""ECO icon (1024x1024) + cover (1080x1440): black cave, cyan echo rings."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'

def font(size):
    return ImageFont.truetype(FONT, size)

def rings_layer(w, h, cx, cy, radii, color, width=6):
    layer = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for r, alpha in radii:
        d.ellipse([cx - r, cy - r, cx + r, cy + r],
                  outline=color + (alpha,), width=width)
    return layer

def base(w, h):
    img = Image.new('RGB', (w, h), (2, 4, 8))
    d = ImageDraw.Draw(img)
    # faint stars
    import random
    random.seed(7)
    for _ in range(90):
        x, y = random.randint(0, w - 1), random.randint(0, h - 1)
        d.ellipse([x, y, x + 2, y + 2], fill=(60, 80, 100))
    return img

def save(img, path):
    img.save(path, quality=92)
    print(path, img.size)

# --- icon 1024 ---
img = base(1024, 1024)
cx, cy = 512, 470
glow = rings_layer(1024, 1024, cx, cy,
                   [(120, 90), (210, 130), (300, 170), (390, 110)], (150, 214, 255), 10)
glow = glow.filter(ImageFilter.GaussianBlur(3))
img = Image.alpha_composite(img.convert('RGBA'), glow)
d = ImageDraw.Draw(img)
# player dot
d.ellipse([cx - 26, cy - 26, cx + 26, cy + 26], fill=(232, 246, 255))
d.text((cx, 700), 'ECO', font=font(120), fill=(232, 246, 255), anchor='mm')
save(img.convert('RGB'), 'icon.png')

# --- cover 1080x1440 ---
img = base(1080, 1440)
cx, cy = 540, 560
glow = rings_layer(1080, 1440, cx, cy,
                   [(150, 90), (260, 130), (370, 170), (470, 110)], (150, 214, 255), 10)
glow = glow.filter(ImageFilter.GaussianBlur(3))
img = Image.alpha_composite(img.convert('RGBA'), glow)
d = ImageDraw.Draw(img)
d.ellipse([cx - 30, cy - 30, cx + 30, cy + 30], fill=(232, 246, 255))
d.text((cx, 920), '回声洞穴', font=font(130), fill=(232, 246, 255), anchor='mm')
d.text((cx, 1040), '听声辨位，摸黑找出口', font=font(52), fill=(180, 210, 235), anchor='mm')
d.text((cx, 1140), '10 关 · 洞穴回声 · 宝箱护盾', font=font(40), fill=(120, 150, 175), anchor='mm')
save(img.convert('RGB'), 'cover.png')
