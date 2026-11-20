#!/usr/bin/env python3
"""ECO cover v2 (1080x1440): richer cave scene — echo rings, predator eyes,
exit glow, chest glint, rock silhouettes, glowing title."""
import math
import random
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1080, 1440
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'

def font(size):
    return ImageFont.truetype(FONT, size)

CX, CY = 540, 560  # player / echo centre

# ---------- background: vertical gradient ----------
img = Image.new('RGB', (W, H), (2, 3, 10))
d = ImageDraw.Draw(img)
for y in range(H):
    t = y / H
    r = int(7 + (1 - 7) * t)
    g = int(11 + (2 - 11) * t)
    b = int(22 + (10 - 22) * t)
    d.line([(0, y), (W, y)], fill=(r, g, b))
img = img.convert('RGBA')

# ---------- central radial glow behind the echo ----------
glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
for r in range(580, 0, -10):
    a = int(30 * (1 - r / 580) ** 2)
    gd.ellipse([CX - r, CY - r, CX + r, CY + r], fill=(36, 110, 165, a))
glow = glow.filter(ImageFilter.GaussianBlur(28))
img = Image.alpha_composite(img, glow)

# ---------- rock silhouettes: stalactites top, stalagmites bottom ----------
random.seed(42)
rock_layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
rd = ImageDraw.Draw(rock_layer)

def rock_row(edge, direction):
    x = -60
    while x < W + 60:
        w = random.randint(90, 220)
        dep = random.randint(90, 250) if direction == 'down' else random.randint(70, 150)
        tip_x = x + w // 2 + random.randint(-w // 4, w // 4)
        # jagged rock: base edge + two-step tip
        mid = (x + w // 2, (dep * 2) // 3 if direction == 'down' else H - (dep * 2) // 3)
        if direction == 'down':
            poly = [(x, 0), (x + w, 0), (tip_x + w // 6, dep // 2),
                    (tip_x, dep), (tip_x - w // 6, dep // 2)]
        else:
            poly = [(x, H), (x + w, H), (tip_x + w // 6, H - dep // 2),
                    (tip_x, H - dep), (tip_x - w // 6, H - dep // 2)]
        rd.polygon(poly, fill=(8, 14, 26, 255))
        x += w + random.randint(-20, 40)

rock_row(0, 'down')
rock_row(H, 'up')
# faint speckle on the rocks
for _ in range(160):
    x = random.randint(0, W - 1)
    y = random.choice([random.randint(0, 200), random.randint(H - 140, H - 1)])
    rd.ellipse([x, y, x + 2, y + 2], fill=(40, 60, 85, 120))
img = Image.alpha_composite(img, rock_layer)

# ---------- exit glow (gold, upper left) ----------
ex, ey = 215, 315
gold = Image.new('RGBA', (W, H), (0, 0, 0, 0))
gd2 = ImageDraw.Draw(gold)
for r in range(150, 0, -6):
    a = int(70 * (1 - r / 150) ** 2)
    gd2.ellipse([ex - r, ey - r, ex + r, ey + r], fill=(255, 196, 90, a))
gold = gold.filter(ImageFilter.GaussianBlur(12))
img = Image.alpha_composite(img, gold)
d = ImageDraw.Draw(img)
d.ellipse([ex - 12, ey - 12, ex + 12, ey + 12], fill=(255, 224, 150))

# ---------- predator haze + eyes (red, upper right) ----------
px_, py_ = 855, 300
red = Image.new('RGBA', (W, H), (0, 0, 0, 0))
rd2 = ImageDraw.Draw(red)
for r in range(170, 0, -6):
    a = int(60 * (1 - r / 170) ** 2)
    rd2.ellipse([px_ - r, py_ - r, px_ + r, py_ + r], fill=(200, 40, 40, a))
red = red.filter(ImageFilter.GaussianBlur(14))
img = Image.alpha_composite(img, red)
d = ImageDraw.Draw(img)
for exx in (px_ - 26, px_ + 26):
    d.ellipse([exx - 9, py_ - 7, exx + 9, py_ + 7], fill=(255, 70, 60))

# ---------- echo rings ----------
rings = Image.new('RGBA', (W, H), (0, 0, 0, 0))
rgd = ImageDraw.Draw(rings)
for r, a in [(130, 200), (220, 170), (310, 140), (400, 110), (480, 80)]:
    rgd.ellipse([CX - r, CY - r, CX + r, CY + r], outline=(140, 210, 255, a), width=9)
rings_blur = rings.filter(ImageFilter.GaussianBlur(4))
img = Image.alpha_composite(img, rings_blur)
img = Image.alpha_composite(img, rings)

# ---------- chest glint (gold diamond, lower right) ----------
gx, gy = 880, 950
glint = Image.new('RGBA', (W, H), (0, 0, 0, 0))
gld = ImageDraw.Draw(glint)
gld.polygon([(gx, gy - 34), (gx + 12, gy), (gx, gy + 34), (gx - 12, gy)],
            fill=(255, 205, 100, 230))
gld.polygon([(gx, gy - 34), (gx + 12, gy), (gx, gy + 34), (gx - 12, gy)],
            outline=(255, 240, 180, 255))
glint = glint.filter(ImageFilter.GaussianBlur(1))
img = Image.alpha_composite(img, glint)
d = ImageDraw.Draw(img)
d.ellipse([gx - 5, gy - 5, gx + 5, gy + 5], fill=(255, 244, 200))

# ---------- player orb ----------
orb = Image.new('RGBA', (W, H), (0, 0, 0, 0))
od = ImageDraw.Draw(orb)
for r in range(90, 0, -4):
    a = int(120 * (1 - r / 90) ** 2)
    od.ellipse([CX - r, CY - r, CX + r, CY + r], fill=(200, 235, 255, a))
orb = orb.filter(ImageFilter.GaussianBlur(6))
img = Image.alpha_composite(img, orb)
d = ImageDraw.Draw(img)
d.ellipse([CX - 28, CY - 28, CX + 28, CY + 28], fill=(235, 247, 255))
d.ellipse([CX - 14, CY - 14, CX + 14, CY + 14], fill=(255, 255, 255))

# ---------- text with glow ----------
def glow_text(base_img, xy, text, fnt, fill, glow_color, blur, anchor='mm'):
    layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    ld.text(xy, text, font=fnt, fill=glow_color + (255,), anchor=anchor)
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    out = Image.alpha_composite(base_img, layer)
    d2 = ImageDraw.Draw(out)
    d2.text(xy, text, font=fnt, fill=fill, anchor=anchor)
    return out

img = glow_text(img, (CX, 930), 'E C O', font(46), (150, 200, 235),
                (90, 170, 220), 6)
img = glow_text(img, (CX, 1055), '回声洞穴', font(150), (240, 248, 255),
                (80, 180, 255), 10)
img = glow_text(img, (CX, 1185), '听声辨位，摸黑找出口', font(54), (190, 220, 240),
                (90, 170, 220), 5)
img = glow_text(img, (CX, 1280), '10 关 · 宝箱护盾 · 捕食者', font(40), (130, 160, 185),
                (90, 170, 220), 4)

img.convert('RGB').save('cover-v2.png', quality=92)
print('cover-v2.png', img.size)
