"""MariTower final artwork — true-curve geometry via skia-pathops.

Symbol "Port to Port": a disc cut at the waterline, its halves slid past each other (offset 12).
Wordmark "Waterline": MARITOWER (Noto Sans Bold, outlined) with the same swell cut through it.

Usage: python kit.py <out_dir>
"""
import math, os, sys
from pathops import Path, PathOp, op, simplify
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

FONT_B = "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf"
KAPPA = 0.5522847498

# shared waterline (all units in a 256-high artboard)
SIZE, BASE, TRACK = 116, 172, 2
CAP = SIZE * 0.714
WL_Y = BASE - CAP * 0.40
AMP, PER, GW = SIZE * 4.5 / 120, SIZE * 118 / 120, SIZE * 11 / 120

PAL = {  # tonal blue: light sky over deep sea
    "light": {"sky": "#4f86f7", "sea": "#1e3a8a", "word": "#1e3a8a"},
    "dark": {"sky": "#9dbcff", "sea": "#2f6fed", "word": "#eef3ff"},
}


def ntos(v):
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


def d_of(path):
    pen = SVGPathPen(None, ntos=ntos)
    path.draw(pen)
    return pen.getCommands()


def transformed(path, t):
    out = Path()
    path.draw(TransformPen(out.getPen(), t))
    return out


def circle(cx, cy, r):
    p, k = Path(), KAPPA * r
    p.moveTo(cx + r, cy)
    p.cubicTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r)
    p.cubicTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy)
    p.cubicTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r)
    p.cubicTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy)
    p.close()
    return p


def wave(y0, amp, per, shift=0.0):
    f = lambda x: y0 + amp * math.sin(2 * math.pi * (x - shift) / per)
    df = lambda x: amp * 2 * math.pi / per * math.cos(2 * math.pi * (x - shift) / per)
    return f, df


def add_wave(p, f, df, xa, xb, per):
    """Hermite → cubic segments, 8 per period (error < 0.01 units)."""
    n = max(2, math.ceil(abs(xb - xa) / (per / 8)))
    h = (xb - xa) / n
    for i in range(n):
        x0, x1 = xa + i * h, xa + (i + 1) * h
        p.cubicTo(x0 + h / 3, f(x0) + h / 3 * df(x0), x1 - h / 3, f(x1) - h / 3 * df(x1), x1, f(x1))


def half_plane(f, df, per, xa, xb, side):
    """Region above (side=-1) or below (side=+1) the curve f."""
    far = -1000 if side < 0 else 1000
    p = Path()
    p.moveTo(xa, far)
    p.lineTo(xb, far)
    p.lineTo(xb, f(xb))
    add_wave(p, f, df, xb, xa, per)
    p.close()
    return p


def band(f_top, df_top, f_bot, df_bot, per, xa, xb):
    p = Path()
    p.moveTo(xa, f_top(xa))
    add_wave(p, f_top, df_top, xa, xb, per)
    p.lineTo(xb, f_bot(xb))
    add_wave(p, f_bot, df_bot, xb, xa, per)
    p.close()
    return p


# ── symbol ────────────────────────────────────────────────────────────────────
def symbol(slide=12, gap=18, r=114, amp=AMP, per=PER, y0=WL_Y):
    """Returns (sky, sea) paths on a 256 artboard."""
    halves = []
    for sgn, side in ((1, -1), (-1, 1)):                      # sky slides right, sea slides left
        f, df = wave(y0 + side * gap / 2, amp, per, shift=sgn * slide)
        region = half_plane(f, df, per, -40 + sgn * slide, 296 + sgn * slide, side)
        halves.append(op(circle(128 + sgn * slide, 128, r), region, PathOp.INTERSECTION))
    return halves


# ── wordmark ──────────────────────────────────────────────────────────────────
def glyphs(text, x, base=BASE, size=SIZE, track=TRACK):
    font = TTFont(FONT_B)
    gs, cmap, k = font.getGlyphSet(), font.getBestCmap(), size / font["head"].unitsPerEm
    p = Path()
    for ch in text:
        g = cmap[ord(ch)]
        gs[g].draw(TransformPen(p.getPen(), (k, 0, 0, -k, x, base)))
        x += font["hmtx"][g][0] * k + track
    return simplify(p), x - track


def wordmark(x=0, cut=True):
    p, end = glyphs("MARITOWER", x)
    if cut:
        ft, dft = wave(WL_Y - GW / 2, AMP, PER)
        fb, dfb = wave(WL_Y + GW / 2, AMP, PER)
        p = op(p, band(ft, dft, fb, dfb, PER, x - 20, end + 20), PathOp.DIFFERENCE)
    return p, end


# ── svg writers ───────────────────────────────────────────────────────────────
def svg(w, h, parts, title="MariTower logo"):
    body = "".join(f'<path fill="{c}" d="{d_of(p)}"/>' for p, c in parts)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {ntos(w)} {ntos(h)}">'
            f'<title>{title}</title>{body}</svg>\n')


def main(out):
    os.makedirs(out, exist_ok=True)
    W = lambda name, s: open(os.path.join(out, name), "w").write(s)
    sky, sea = symbol()
    sky_s, sea_s = symbol(gap=30, amp=6, per=172)               # small-size cut: wider gap, one calm swell

    for theme, c in PAL.items():
        W(f"maritower-symbol-{theme}.svg", svg(256, 256, [(sky, c["sky"]), (sea, c["sea"])]))
        W(f"maritower-symbol-small-{theme}.svg", svg(256, 256, [(sky_s, c["sky"]), (sea_s, c["sea"])]))

    # horizontal lockup: symbol 0–256, wordmark from 300; waterline continuous through both
    wm, end = wordmark(300)
    wm_small, end_s = wordmark(300, cut=False)
    for theme, c in PAL.items():
        W(f"maritower-horizontal-{theme}.svg", svg(end + 6, 256, [(sky, c["sky"]), (sea, c["sea"]), (wm, c["word"])]))
        W(f"maritower-horizontal-small-{theme}.svg", svg(end_s + 6, 256, [(sky_s, c["sky"]), (sea_s, c["sea"]), (wm_small, c["word"])]))

    # wordmark alone
    wm0, end0 = wordmark(0)
    for theme, c in PAL.items():
        W(f"maritower-wordmark-{theme}.svg", svg(end0, 256, [(wm0, c["word"])]))

    # stacked: symbol 200 high centred over the wordmark
    sw = end0
    k = 200 / 256
    sky_st = transformed(sky, (k, 0, 0, k, (sw - 200) / 2, 0))
    sea_st = transformed(sea, (k, 0, 0, k, (sw - 200) / 2, 0))
    wm_st = transformed(wm0, (1, 0, 0, 1, 0, 200 + 34 - (BASE - CAP)))
    for theme, c in PAL.items():
        W(f"maritower-stacked-{theme}.svg", svg(sw, 200 + 34 + CAP + 2, [(sky_st, c["sky"]), (sea_st, c["sea"]), (wm_st, c["word"])]))

    # one-colour masters (navy / black / white) — horizontal and symbol
    for name, col in (("navy", "#1e3a8a"), ("black", "#000000"), ("white", "#ffffff")):
        W(f"maritower-symbol-{name}.svg", svg(256, 256, [(sky, col), (sea, col)]))
        W(f"maritower-horizontal-{name}.svg", svg(end + 6, 256, [(sky, col), (sea, col), (wm, col)]))
    print("ok", out)


if __name__ == "__main__":
    main(sys.argv[1])
