#!/usr/bin/env python3
"""Generate the raster and vector brand assets for awsmadi.github.io:
assets/og.png (1200x630), assets/apple-touch-icon.png (180, full-bleed
opaque for iOS masking), assets/favicon-32.png, assets/favicon.svg.

Run from the repo root: python3 tools/make-og.py [--allow-fallback]

Fails closed: without fontTools+brotli (to instance the committed Fraunces
woff2) or without DejaVu Sans Mono, it exits 1 and writes NOTHING, so a
half-matched icon set never lands on disk. --allow-fallback permits DejaVu
substitutes and says so on stderr. All renders happen in memory first;
files are written only after every render succeeded. Axes are set by NAME
(wght 600, opsz 64) through fontTools' instancer on both the env-provided
TTF and the woff2 path, so axis order can't silently flip the weight.
"""
import argparse
import io
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

BG = (16, 19, 23)        # #101317
INK = (233, 236, 241)    # #e9ecf1
MUTED = (155, 165, 177)  # #9ba5b1, the site's --muted token
AMBER = (227, 168, 78)   # #e3a84e

AXES = {"wght": 600, "opsz": 64}  # moderate optical size: hairlines survive


def _instanced_source():
    """Return a BytesIO of Fraunces instanced at AXES, or raise ImportError/OSError."""
    from fontTools.ttLib import TTFont
    from fontTools.varLib.instancer import instantiateVariableFont

    src = os.environ.get("FRAUNCES_TTF")
    if not (src and os.path.exists(src)):
        src = os.path.join(ROOT, "assets", "fonts", "fraunces-latin.woff2")
    f = TTFont(src)
    axes = {a.axisTag: a for a in f["fvar"].axes} if "fvar" in f else {}
    wanted = {k: v for k, v in AXES.items() if k in axes}
    if wanted:
        instantiateVariableFont(f, wanted, inplace=True)
    f.flavor = None
    buf = io.BytesIO()
    f.save(buf)
    buf.seek(0)
    return buf


class Fonts:
    def __init__(self, allow_fallback: bool):
        self.fallbacks = []
        try:
            self._display_buf = _instanced_source().getvalue()
        except ImportError as exc:
            if not allow_fallback:
                sys.exit(f"make-og: Fraunces needs fontTools+brotli ({exc}); "
                         "nothing written. Re-run with --allow-fallback to use DejaVu.")
            self._display_buf = None
            self.fallbacks.append("display: DejaVu Serif for Fraunces")
        try:
            ImageFont.truetype("DejaVuSansMono.ttf", 12)
            self._mono_ok = True
        except OSError:
            if not allow_fallback:
                sys.exit("make-og: DejaVu Sans Mono not found; nothing written. "
                         "Re-run with --allow-fallback to draw mono text in the display face.")
            self._mono_ok = False
            self.fallbacks.append("mono: display face for DejaVu Sans Mono")

    def display(self, size: int) -> ImageFont.FreeTypeFont:
        if self._display_buf is not None:
            return ImageFont.truetype(io.BytesIO(self._display_buf), size)
        return ImageFont.truetype("DejaVuSerif.ttf", size)

    def mono(self, size: int) -> ImageFont.FreeTypeFont:
        if self._mono_ok:
            return ImageFont.truetype("DejaVuSansMono.ttf", size)
        return self.display(size)


def og_card(fonts: Fonts) -> Image.Image:
    img = Image.new("RGB", (1200, 630), BG)
    d = ImageDraw.Draw(img)
    d.rectangle([84, 96, 148, 104], fill=AMBER)
    d.text((84, 140), "awsmadi", font=fonts.mono(30), fill=AMBER)
    # x=80 compensates Fraunces' left side bearing so the M aligns
    # optically with the mono text at x=84.
    d.text((80, 200), "Madison Hope", font=fonts.display(96), fill=INK)
    d.text((80, 304), "Steiner", font=fonts.display(96), fill=INK)
    d.text((84, 452), "Systems architect, CISSP. Public open source:",
           font=fonts.mono(31), fill=MUTED)
    d.text((84, 500), "scanners, policy, builds, proofs, agent tooling.",
           font=fonts.mono(31), fill=MUTED)
    d.text((84, 564), "awsmadi.github.io", font=fonts.mono(26), fill=AMBER)
    return img


GLYPH_SHARE = 0.56  # the "a" outline's height as a share of the tile


def icon_tile(fonts: Fonts, size: int) -> Image.Image:
    """Tile icon matching favicon.svg: the glyph's INK BOX sized to
    GLYPH_SHARE of the tile and centered, same as svg_favicon()."""
    s = size * 4  # draw at 4x, downsample for clean edges
    if size >= 180:
        # iOS applies its own mask and fills alpha with black: full-bleed opaque
        img = Image.new("RGB", (s, s), BG)
        d = ImageDraw.Draw(img)
    else:
        img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 14 / 64), fill=BG)
    probe_size = s  # measure at a known size, then scale to the ink box
    probe = fonts.display(probe_size)
    x0, y0, x1, y1 = probe.getbbox("a")
    target = s * GLYPH_SHARE
    final_size = max(1, int(round(probe_size * target / (y1 - y0))))
    font = fonts.display(final_size)
    gx0, gy0, gx1, gy1 = font.getbbox("a")
    x = (s - (gx1 - gx0)) / 2 - gx0
    y = (s - (gy1 - gy0)) / 2 - gy0
    d.text((x, y), "a", font=font, fill=AMBER)
    return img.resize((size, size), Image.LANCZOS)


def svg_favicon_text() -> str:
    """favicon.svg from the same Fraunces glyph outline, same share, centered
    on the outline box. Raises on missing fontTools/brotli."""
    from fontTools.pens.boundsPen import BoundsPen
    from fontTools.pens.svgPathPen import SVGPathPen
    from fontTools.pens.transformPen import TransformPen
    from fontTools.misc.transform import Transform
    from fontTools.ttLib import TTFont

    f = TTFont(io.BytesIO(_instanced_source().getvalue()))
    glyphs = f.getGlyphSet()
    glyph = glyphs[f.getBestCmap()[ord("a")]]
    bp = BoundsPen(glyphs)
    glyph.draw(bp)
    gx0, gy0, gx1, gy1 = bp.bounds
    target = 64 * GLYPH_SHARE
    scale = target / (gy1 - gy0)
    x = (64 - (gx1 - gx0) * scale) / 2 - gx0 * scale
    y = (64 + (gy1 - gy0) * scale) / 2 + gy0 * scale
    pen = SVGPathPen(glyphs, ntos=lambda v: f"{v:.2f}".rstrip("0").rstrip("."))
    glyph.draw(TransformPen(pen, Transform(scale, 0, 0, -scale, x, y)))
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n'
        '  <rect width="64" height="64" rx="14" fill="#101317"/>\n'
        f'  <path d="{pen.getCommands()}" fill="#e3a84e"/>\n'
        "</svg>\n"
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--allow-fallback", action="store_true",
                    help="permit DejaVu substitutes instead of exiting")
    args = ap.parse_args()
    fonts = Fonts(args.allow_fallback)

    # render everything first; write nothing until all renders succeed
    renders = {
        "assets/og.png": og_card(fonts),
        "assets/apple-touch-icon.png": icon_tile(fonts, 180),
        "assets/favicon-32.png": icon_tile(fonts, 32),
    }
    svg = None
    try:
        svg = svg_favicon_text()
    except ImportError as exc:
        if not args.allow_fallback:
            sys.exit(f"make-og: favicon.svg needs fontTools+brotli ({exc}); nothing written.")
        fonts.fallbacks.append("favicon.svg: kept the committed file")

    for rel, img in renders.items():
        out = os.path.join(ROOT, rel)
        img.save(out, optimize=True)
        print(out, os.path.getsize(out), "bytes")
    if svg is not None:
        out = os.path.join(ROOT, "assets", "favicon.svg")
        with open(out, "w") as fh:
            fh.write(svg)
        print(out, os.path.getsize(out), "bytes")
    for note in fonts.fallbacks:
        print("fallback:", note, file=sys.stderr)


if __name__ == "__main__":
    main()
