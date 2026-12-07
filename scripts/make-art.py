#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Draw Patch Radar's art: the home-screen tile, its backgrounds and the app's own background.

Run it with the toolchain's Python, which has Pillow:
  "${PATCH_RADAR_TOOLCHAIN:-$HOME/.cache/patch-radar}/ps5-react/.venv/bin/python" scripts/make-art.py

Writes, always the same bytes for the same Pillow version (no clock, no random numbers, no network):
  app/sce_sys/icon0.png   512x512    home-screen tile
  app/sce_sys/icon0.dds   512x512    the same tile in the DDS form retail titles ship for system UI
                                     reads it: BC7_UNORM, DX10 header, one mip level, 262,292 bytes
  app/sce_sys/pic0.png    1920x1080  home-screen background
  app/sce_sys/pic1.png    1920x1080  splash shown until the first frame
  app/sce_sys/pic0.dds    3840x2160  the same two pictures as the home screen reads them:
  app/sce_sys/pic1.dds               BC7_UNORM, DX10 header, one mip level
  app/assets/background.png  1280x720   what the app draws behind its panels; half the render size,
                                        the app holds it unpacked (3.7 MB) and the console scales it
  app/assets/mark.png        80x80      the dial beside the app's name in its header
  app/assets/buttons/*.png   36 high    the controller buttons beside the hints: triangle, circle,
                                        cross and square (36x36), l1, r1, l2 and r2 (60x36),
                                        dpad-lr (36x36): the directional pad, left and right arm lit

The fonts are the Chakra Petch files in app/assets. A picture is drawn once at 3840x2160 and scaled
down for the PNG, so the PNG and the DDS show the same thing.

The BC7 encoder below writes mode 6 blocks only (two RGBA endpoints with 7 bits and a shared low
bit, sixteen 4-bit indices). Its endpoints are the darkest and the brightest pixel of a block, which
suits this art: flat dark ground, thin lines and soft ramps of one colour. Every DDS is decoded
again with Pillow and compared with the picture it was made from; the script fails when they differ
by more than a few steps.
"""
import math
import struct
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageMath, ImageStat

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "app/assets"
SCE_SYS = ROOT / "app/sce_sys"
FONT_BOLD = ASSETS / "ChakraPetch-SemiBold.ttf"
FONT_MEDIUM = ASSETS / "ChakraPetch-Medium.ttf"

GROUND = (5, 8, 13)
CYAN = (37, 226, 255)
AMBER = (255, 176, 32)
TEXT = (232, 244, 248)
DIM = (143, 163, 176)

NAME = "PATCH RADAR"
TAGLINE = "KNOW WHERE NEWER VERSIONS ARE"

SUPERSAMPLE = 2  # shapes are drawn at twice the size and scaled down: smooth edges
BUTTON_HEIGHT = 36  # render pixels: 18 on screen, the height of a line of hints
BUTTON_WIDE = 60  # a shoulder button with its name
BUTTON_SUPERSAMPLE = 8
BUTTON_FRAME_ALPHA = 0.6  # the ring or frame around a symbol, dimmer than the symbol
BUTTON_STROKE = 2.75  # a symbol's line: cross and circle stay apart at half this size
MIN_PSNR_DB = 40.0  # a decoded DDS must be at least this close to its picture


def die(message):
    sys.exit(f"make-art: {message}")


class Canvas:
    """A picture of `size` pixels drawn in design units: `unit` pixels each. On the dark ground,
    or `transparent` (straight alpha) for something the app draws over its own background."""

    def __init__(self, size, unit, transparent=False):
        self.image = Image.new("RGBA", size, (0, 0, 0, 0)) if transparent else Image.new("RGB", size, GROUND)
        self.unit = unit

    def fill(self, color, mask):
        if self.image.mode == "RGBA":
            layer = Image.new("RGBA", self.image.size, color + (0,))
            layer.putalpha(mask)
            self.image = Image.alpha_composite(self.image, layer)
        else:
            self.image.paste(color, (0, 0), mask)

    def paint(self, color, alpha, draw, glow=0.0, soft=0.0):
        """Fills what `draw(d, k)` draws (k: pixels per design unit) with `color` at `alpha`.
        `glow` adds a blurred copy of the shape under it, that many design units wide; `soft`
        blurs the shape itself by that much."""
        width, height = self.image.size
        mask = Image.new("L", (width * SUPERSAMPLE, height * SUPERSAMPLE), 0)
        draw(ImageDraw.Draw(mask), self.unit * SUPERSAMPLE)
        mask = mask.reduce(SUPERSAMPLE)
        if soft > 0:
            mask = mask.filter(ImageFilter.GaussianBlur(soft * self.unit))
        if glow > 0:
            halo = mask.filter(ImageFilter.GaussianBlur(glow * self.unit)).point(lambda v: round(v * alpha * 0.55))
            self.fill(color, halo)
        if alpha < 1:
            mask = mask.point(lambda v: round(v * alpha))
        self.fill(color, mask)

    def grid(self, step, alpha):
        """Hairlines every `step` design units, both ways."""
        width, height = self.image.size
        mask = Image.new("L", (width, height), 0)
        d = ImageDraw.Draw(mask)
        line = max(1, round(self.unit))
        level = round(255 * alpha)
        x = 0.0
        while x < width:
            d.rectangle((round(x), 0, round(x) + line - 1, height), fill=level)
            x += step * self.unit
        y = 0.0
        while y < height:
            d.rectangle((0, round(y), width, round(y) + line - 1), fill=level)
            y += step * self.unit
        self.fill(CYAN, mask)

    def text(self, font_file, size, text, color, x, baseline, tracking=0.0, anchor="left"):
        """One line with `tracking` (in em) after every letter. `anchor`: 'left' or 'center' of x."""
        def draw(d, k):
            font = ImageFont.truetype(str(font_file), round(size * k))
            gap = tracking * size * k
            widths = [font.getlength(char) for char in text]
            total = sum(widths) + gap * (len(text) - 1)
            at = x * k - (total / 2 if anchor == "center" else 0)
            for char, advance in zip(text, widths):
                d.text((at, baseline * k), char, font=font, fill=255, anchor="ls")
                at += advance + gap
        self.paint(color, 1, draw)


def circle(cx, cy, r):
    return lambda k: ((cx - r) * k, (cy - r) * k, (cx + r) * k, (cy + r) * k)


def ring(canvas, cx, cy, r, width, alpha, glow=0.0):
    box = circle(cx, cy, r + width / 2)
    canvas.paint(CYAN, alpha, lambda d, k: d.ellipse(box(k), outline=255, width=max(1, round(width * k))), glow)


def disc(canvas, cx, cy, r, color, alpha=1.0, glow=0.0):
    box = circle(cx, cy, r)
    canvas.paint(color, alpha, lambda d, k: d.ellipse(box(k), fill=255), glow)


def wedge(canvas, cx, cy, r, start, end, alpha):
    """A slice of the dial between two angles in degrees, clockwise from three o'clock."""
    box = circle(cx, cy, r)
    canvas.paint(CYAN, alpha, lambda d, k: d.pieslice(box(k), start, end, fill=255))


def spoke(canvas, cx, cy, r, angle, width, alpha, glow=0.0):
    x = cx + r * math.cos(math.radians(angle))
    y = cy + r * math.sin(math.radians(angle))
    canvas.paint(CYAN, alpha, lambda d, k: d.line((cx * k, cy * k, x * k, y * k), fill=255, width=max(1, round(width * k))), glow)


def dial(canvas, cx, cy, r, stroke, sweep_from, sweep_to, strong):
    """Three rings, a swept slice and its leading edge. `strong` is the tile's dial, else a backdrop."""
    for scale, alpha in ((1.0, 1.0 if strong else 0.35), (0.66, 0.55 if strong else 0.28), (0.32 if strong else 0.39, 0.35 if strong else 0.22)):
        ring(canvas, cx, cy, r * scale, stroke * (1 if scale == 1.0 or not strong else 0.67), alpha, glow=stroke * 2.5 if scale == 1.0 else 0)
    wedge(canvas, cx, cy, r, sweep_from, sweep_to, 0.3 if strong else 0.12)


def icon():
    """The tile: a radar dial with one amber blip over the name."""
    canvas = Canvas((512, 512), 1)
    cx, cy, r = 256, 236, 170
    for x0, y0, x1, y1 in ((cx, cy - r - 20, cx, cy + r + 20), (cx - r - 20, cy, cx + r + 20, cy)):
        canvas.paint(CYAN, 0.3, lambda d, k, box=(x0, y0, x1, y1): d.line([v * k for v in box], fill=255, width=round(2 * k)))
    dial(canvas, cx, cy, r, 6, 270, 330, True)
    spoke(canvas, cx, cy, r, 330, 6, 1, glow=10)
    ring_amber = circle(330, 150, 31.5)
    canvas.paint(AMBER, 0.6, lambda d, k: d.ellipse(ring_amber(k), outline=255, width=round(3 * k)))
    disc(canvas, 330, 150, 16, AMBER, glow=12)
    disc(canvas, cx, cy, 8, CYAN)
    canvas.text(FONT_BOLD, 47, NAME, TEXT, 256, 470, tracking=0.19, anchor="center")
    return canvas.image


def mark():
    """The small dial beside the app's name in its header: 40x40 on screen, drawn at the render size."""
    canvas = Canvas((80, 80), 2, transparent=True)
    ring(canvas, 20, 20, 17, 2, 1)
    ring(canvas, 20, 20, 9, 2, 0.5)
    wedge(canvas, 20, 20, 18, 270, 330, 0.35)
    disc(canvas, 28, 13, 3, AMBER)
    return canvas.image


def button(width, shapes):
    """One button picture, light on transparent. `shapes(frame, symbol, k)` draws on two masks at k
    times the size: the frame comes out dimmer than the symbol."""
    k = BUTTON_SUPERSAMPLE
    large = (width * k, BUTTON_HEIGHT * k)
    frame, symbol = Image.new("L", large, 0), Image.new("L", large, 0)
    shapes(ImageDraw.Draw(frame), ImageDraw.Draw(symbol), k)
    alpha = ImageChops.lighter(frame.point(lambda level: round(level * BUTTON_FRAME_ALPHA)), symbol)
    image = Image.new("RGBA", (width, BUTTON_HEIGHT), TEXT + (0,))
    image.putalpha(alpha.resize((width, BUTTON_HEIGHT), Image.LANCZOS))
    return image


def face_button(symbol_shape):
    """A face button as a pad shows it: a thin ring with the symbol inside, from plain geometry."""
    def shapes(frame, symbol, k):
        frame.ellipse((1 * k, 1 * k, 35 * k, 35 * k), outline=255, width=2 * k)
        symbol_shape(symbol, k, round(BUTTON_STROKE * k))
    return button(BUTTON_HEIGHT, shapes)


def scaled(points, k):
    return [(x * k, y * k) for x, y in points]


def triangle_shape(d, k, stroke):
    corners = [(18, 8.6), (27.1, 24.4), (8.9, 24.4)]
    d.line(scaled(corners + corners[:2], k), fill=255, width=stroke, joint="curve")


def circle_shape(d, k, stroke):
    d.ellipse((9.75 * k, 9.75 * k, 26.25 * k, 26.25 * k), outline=255, width=stroke)


def cross_shape(d, k, stroke):
    d.line(scaled([(11.25, 11.25), (24.75, 24.75)], k), fill=255, width=stroke)
    d.line(scaled([(24.75, 11.25), (11.25, 24.75)], k), fill=255, width=stroke)


def square_shape(d, k, stroke):
    d.rectangle((10.5 * k, 10.5 * k, 25.5 * k, 25.5 * k), outline=255, width=stroke)


def shoulder_button(name):
    """A shoulder button or trigger: its name in a rounded frame."""
    def shapes(frame, symbol, k):
        frame.rounded_rectangle((1 * k, 3 * k, (BUTTON_WIDE - 1) * k, 33 * k), radius=9 * k, outline=255, width=2 * k)
        font = ImageFont.truetype(str(FONT_BOLD), 21 * k)
        left, top, right, bottom = font.getbbox(name, anchor="ls")
        x = (BUTTON_WIDE * k - (left + right)) / 2
        y = (BUTTON_HEIGHT * k - (top + bottom)) / 2
        symbol.text((x, y), name, font=font, fill=255, anchor="ls")
    return button(BUTTON_WIDE, shapes)


DPAD = [(13, 3), (23, 3), (23, 13), (33, 13), (33, 23), (23, 23), (23, 33), (13, 33), (13, 23), (3, 23), (3, 13), (13, 13)]
DPAD_ARMS = {"left": (3, 13, 13, 23), "right": (23, 13, 33, 23)}


def dpad_button(directions):
    """The directional pad as a plus-shaped outline, with the arms to press filled."""
    def shapes(frame, symbol, k):
        frame.line(scaled(DPAD + DPAD[:2], k), fill=255, width=2 * k, joint="curve")
        for direction in directions:
            left, top, right, bottom = DPAD_ARMS[direction]
            symbol.rectangle(((left - 1) * k, (top - 1) * k, (right + 1) * k, (bottom + 1) * k), fill=255)
    return button(BUTTON_HEIGHT, shapes)


def buttons():
    """File name without the extension -> picture, for every button the app names."""
    pictures = {
        "triangle": face_button(triangle_shape), "circle": face_button(circle_shape),
        "cross": face_button(cross_shape), "square": face_button(square_shape),
    }
    for name in ("L1", "R1", "L2", "R2"):
        pictures[name.lower()] = shoulder_button(name)
    pictures["dpad-lr"] = dpad_button(("left", "right"))
    return pictures


def backdrop(size, unit, cx, cy, r, grid_step, grid_alpha, dim=1.0, marks=True):
    """Dark ground, grid and a large dial, with its sweep and blips when `marks`. Design units are
    1920x1080 pixels."""
    canvas = Canvas(size, unit)
    halo = Image.new("L", size, 0)
    ImageDraw.Draw(halo).ellipse(circle(cx, cy, r * 0.75)(unit), fill=round(40 * dim))
    canvas.image.paste(CYAN, (0, 0), halo.filter(ImageFilter.GaussianBlur(r * 0.35 * unit)))
    canvas.grid(grid_step, grid_alpha)
    for scale, alpha in ((1.0, 0.35), (0.7, 0.28), (0.4, 0.22)):
        ring(canvas, cx, cy, r * scale, 3, alpha * dim, glow=6 if scale == 1.0 else 0)
    if marks:
        wedge(canvas, cx, cy, r, 210, 270, 0.12 * dim)
        spoke(canvas, cx, cy, r, 210, 3, 0.5 * dim)
        disc(canvas, cx - 0.36 * r, cy - 0.42 * r, 0.027 * r, AMBER, alpha=dim, glow=0.03 * r)
        disc(canvas, cx + 0.5 * r, cy - 0.5 * r, 0.018 * r, CYAN, alpha=dim)
    return canvas


def home(size):
    """The home-screen background: the dial off to the right, name and tagline bottom left."""
    canvas = backdrop(size, size[0] / 1920, 1497, 486, 696, 48, 0.07)
    canvas.text(FONT_BOLD, 134, NAME, TEXT, 118, 906, tracking=0.14)
    canvas.text(FONT_MEDIUM, 42, TAGLINE, DIM, 122, 968, tracking=0.12)
    return canvas.image


def splash(size):
    """Shown until the first frame: the name in the middle of the dial."""
    canvas = backdrop(size, size[0] / 1920, 960, 470, 430, 48, 0.07)
    # A darker patch under the words, fading out, so the rings do not cut through the letters.
    canvas.paint(GROUND, 0.8, lambda d, k: d.rectangle((330 * k, 440 * k, 1590 * k, 640 * k), fill=255), soft=45)
    canvas.text(FONT_BOLD, 150, NAME, TEXT, 960, 560, tracking=0.16, anchor="center")
    canvas.text(FONT_MEDIUM, 40, TAGLINE, CYAN, 960, 626, tracking=0.14, anchor="center")
    return canvas.image


def app_background(size):
    """Behind the app's panels: the same ground, quieter and without sweep or blips, so that the
    text over it stays easy to read and nothing in it looks like a part of the screen."""
    return backdrop(size, size[0] / 1920, 1560, 620, 700, 60, 0.05, dim=0.45, marks=False).image


# --- BC7 ------------------------------------------------------------------------------------------

def block_planes(image):
    """Sixteen quarter-size RGB pictures: number k holds pixel k (row by row) of every 4x4 block."""
    width, height = image.size
    bands = [band.tobytes() for band in image.split()]
    planes = []
    for y in range(4):
        for x in range(4):
            parts = []
            for band in bands:
                rows = (band[row * width + x:(row + 1) * width:4] for row in range(y, height, 4))
                parts.append(Image.frombytes("L", (width // 4, height // 4), b"".join(rows)))
            planes.append(Image.merge("RGB", parts))
    return planes


def integer(image):
    return image.convert("I")


def bc7_mode6(image):
    """`image` (RGB, sides a multiple of 4) as BC7 blocks, row by row."""
    planes = block_planes(image)
    lumas = [plane.convert("L") for plane in planes]
    low, high, low_y, high_y = planes[0], planes[0], lumas[0], lumas[0]
    for plane, luma in zip(planes[1:], lumas[1:]):
        brighter = ImageChops.subtract(luma, high_y).point(lambda v: 255 if v else 0)
        darker = ImageChops.subtract(low_y, luma).point(lambda v: 255 if v else 0)
        high = Image.composite(plane, high, brighter)
        low = Image.composite(plane, low, darker)
        high_y = ImageChops.lighter(high_y, luma)
        low_y = ImageChops.darker(low_y, luma)
    # Endpoints keep 7 bits a channel; the shared low bit is 1 (alpha 127 and that bit make 255).
    e0 = [integer(band.point(lambda v: v >> 1)) for band in low.split()]
    e1 = [integer(band.point(lambda v: v >> 1)) for band in high.split()]
    full0 = [ImageMath.lambda_eval(lambda a: a["e"] * 2 + 1, e=band) for band in e0]
    step = [ImageMath.lambda_eval(lambda a: a["b"] * 2 - a["a"] * 2, a=a, b=b) for a, b in zip(e0, e1)]
    length = ImageMath.lambda_eval(lambda a: a["r"] * a["r"] + a["g"] * a["g"] + a["b"] * a["b"], r=step[0], g=step[1], b=step[2])
    indices = []
    for plane in planes:
        r, g, b = (integer(band) for band in plane.split())
        indices.append(ImageMath.lambda_eval(
            lambda a: a["min"](a["max"](((a["r"] - a["r0"]) * a["dr"] + (a["g"] - a["g0"]) * a["dg"] + (a["b"] - a["b0"]) * a["db"]) * 30
                                        + a["len"], 0) / (a["max"](a["len"], 1) * 2), 15),
            r=r, g=g, b=b, r0=full0[0], g0=full0[1], b0=full0[2], dr=step[0], dg=step[1], db=step[2], len=length))
    # The first index keeps its top bit clear: where it is not, the endpoints change places.
    swap = ImageMath.lambda_eval(lambda a: a["i"] / 8, i=indices[0])
    indices = [ImageMath.lambda_eval(lambda a: a["i"] + a["s"] * (15 - a["i"] * 2), i=index, s=swap) for index in indices]
    first = [ImageMath.lambda_eval(lambda a: a["a"] + a["s"] * (a["b"] - a["a"]), a=a, b=b, s=swap) for a, b in zip(e0, e1)]
    second = [ImageMath.lambda_eval(lambda a: a["b"] - a["s"] * (a["b"] - a["a"]), a=a, b=b, s=swap) for a, b in zip(e0, e1)]
    (r0, g0, b0), (r1, g1, b1) = first, second
    words = [
        ImageMath.lambda_eval(lambda a: 64 + a["r0"] * 128 + (a["r1"] % 4) * 16384, r0=r0, r1=r1),
        ImageMath.lambda_eval(lambda a: a["r1"] / 4 + a["g0"] * 32 + (a["g1"] % 16) * 4096, r1=r1, g0=g0, g1=g1),
        ImageMath.lambda_eval(lambda a: a["g1"] / 16 + a["b0"] * 8 + (a["b1"] % 64) * 1024, g1=g1, b0=b0, b1=b1),
        ImageMath.lambda_eval(lambda a: a["b1"] / 64 + 65534, b1=b1),
        ImageMath.lambda_eval(lambda a: 1 + a["i0"] * 2 + a["i1"] * 16 + a["i2"] * 256 + a["i3"] * 4096,
                              i0=indices[0], i1=indices[1], i2=indices[2], i3=indices[3]),
    ]
    for at in (4, 8, 12):
        words.append(ImageMath.lambda_eval(lambda a: a["i0"] + a["i1"] * 16 + a["i2"] * 256 + a["i3"] * 4096,
                                           i0=indices[at], i1=indices[at + 1], i2=indices[at + 2], i3=indices[at + 3]))
    count = (image.size[0] // 4) * (image.size[1] // 4)
    out = bytearray(16 * count)
    for at, word in enumerate(words):
        raw = word.tobytes()  # 32-bit integers in this machine's byte order
        low_byte, high_byte = (0, 1) if sys.byteorder == "little" else (3, 2)
        out[2 * at::16] = raw[low_byte::4]
        out[2 * at + 1::16] = raw[high_byte::4]
    return bytes(out)


def dds(image):
    """A DDS file with a DX10 header: one 2D BC7_UNORM texture, one mip level."""
    width, height = image.size
    header = bytearray(148)
    header[:4] = b"DDS "
    struct.pack_into("<7I", header, 4, 124, 0xA1007, height, width, width * height, 0, 1)
    struct.pack_into("<2I", header, 76, 32, 4)
    header[84:88] = b"DX10"
    struct.pack_into("<I", header, 108, 0x1000)
    struct.pack_into("<5I", header, 128, 98, 3, 0, 1, 0)
    return bytes(header) + bc7_mode6(image)


def psnr(a, b):
    squares = ImageStat.Stat(ImageChops.difference(a, b)).sum2
    mean = sum(squares) / (a.size[0] * a.size[1] * 3)
    return 99.0 if mean == 0 else 10 * math.log10(255 * 255 / mean)


def write_dds(path, picture):
    """`picture` as a DDS at `path`, decoded again and checked against it: (PSNR, largest step)."""
    path.write_bytes(dds(picture))
    with Image.open(path) as decoded:
        decoded.load()
        if decoded.size != picture.size:
            die(f"{path.name}: decodes to {decoded.size}")
        alpha = decoded.getchannel("A").getextrema() if "A" in decoded.getbands() else (255, 255)
        close = psnr(decoded.convert("RGB"), picture)
        worst = max(high for _, high in ImageChops.difference(decoded.convert("RGB"), picture).getextrema())
    if alpha != (255, 255) or close < MIN_PSNR_DB:
        die(f"{path.name}: decoded picture differs (PSNR {close:.1f} dB, alpha {alpha})")
    return close, worst


def write_backgrounds(name, picture):
    """<name>.png at 1920x1080 and <name>.dds at 3840x2160, the DDS checked against the picture."""
    picture.resize((1920, 1080), Image.LANCZOS).save(SCE_SYS / f"{name}.png", optimize=True)
    path = SCE_SYS / f"{name}.dds"
    close, worst = write_dds(path, picture)
    print(f"  {name}.png 1920x1080, {name}.dds 3840x2160 BC7 ({path.stat().st_size} bytes; decoded: PSNR {close:.1f} dB, largest step {worst})")


def main():
    for font in (FONT_BOLD, FONT_MEDIUM):
        if not font.is_file():
            die(f"{font} is missing")
    SCE_SYS.mkdir(parents=True, exist_ok=True)
    tile = icon()
    tile.save(SCE_SYS / "icon0.png", optimize=True)
    path = SCE_SYS / "icon0.dds"
    close, worst = write_dds(path, tile)
    print(f"  icon0.png 512x512, icon0.dds 512x512 BC7 ({path.stat().st_size} bytes; decoded: PSNR {close:.1f} dB, largest step {worst})")
    write_backgrounds("pic0", home((3840, 2160)))
    write_backgrounds("pic1", splash((3840, 2160)))
    app_background((1280, 720)).save(ASSETS / "background.png", optimize=True)
    mark().save(ASSETS / "mark.png", optimize=True)
    print("  app/assets/background.png 1280x720, app/assets/mark.png 80x80")
    (ASSETS / "buttons").mkdir(exist_ok=True)
    pictures = buttons()
    for name, picture in pictures.items():
        picture.save(ASSETS / "buttons" / f"{name}.png", optimize=True)
    print(f"  app/assets/buttons: {', '.join(f'{name} {p.width}x{p.height}' for name, p in pictures.items())}")


if __name__ == "__main__":
    main()
