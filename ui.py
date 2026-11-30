"""Reusable MAKFAST widgets in the "Neon Glass" style.

Rounded buttons, pill chips and menu items are drawn as images (PIL) on small
canvases, so they can have gradients and a neon glow. Panels are rounded glass
cards with a bright top rim. Headers and the home page sit on a deep navy
background lit by soft neon orbs.
"""
import tkinter as tk
from tkinter import ttk
import tkinter.font as tkfont

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageTk

import theme
from theme import (
    BG, SURFACE, SURFACE_2, SURFACE_3, INPUT_BG, BORDER, BORDER_STRONG,
    ACCENT, ACCENT_HOVER, ACCENT_SOFT, CYAN, ON_CYAN,
    TEXT, TEXT_2, TEXT_3, SUCCESS, DANGER, FONT, FONT_SEMI, SEMI_WEIGHT, FONT_MONO,
    ON_ACCENT, ON_SUCCESS, SUCCESS_HOVER, SUCCESS_PRESSED,
    GRADIENT, TITLE_GRADIENT, GLOW_TOP, GLOW_BOTTOM, GLOW_THIRD, GLOW_ALPHA, IS_DARK, mix,
    GLASS_EDGE, GLASS_EDGE_TOP,
)

try:
    from tkinterdnd2 import DND_FILES
    DND_AVAILABLE = True
except Exception:  # package missing or tkdnd failed to load
    DND_FILES = None
    DND_AVAILABLE = False


# ---------------------------------------------------------------------------
# Scaling (set from the real screen DPI in setup_styles)
# ---------------------------------------------------------------------------
_dpi = 96.0
_scale = 1.0


def px(n):
    """Design pixels (at 96 dpi) -> screen pixels."""
    return max(1, int(round(n * _scale)))


# ---------------------------------------------------------------------------
# Image helpers
# ---------------------------------------------------------------------------
_SS = 3            # supersampling for smooth diagonal edges
_cache = {}


def _rgb(color):
    return tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))


def _lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def gradient_color(stops, t):
    """Colour at position t (0..1) along a list of hex stops, as hex."""
    cols = [_rgb(s) for s in stops]
    n = len(cols) - 1
    seg = min(int(t * n), n - 1)
    c = _lerp(cols[seg], cols[seg + 1], t * n - seg)
    return "#%02X%02X%02X" % c


def _gradient(w, h, stops):
    cols = [_rgb(s) for s in stops]
    n = len(cols) - 1
    row = Image.new("RGB", (max(w, 1), 1))
    pix = row.load()
    for x in range(max(w, 1)):
        t = x / (w - 1) if w > 1 else 0
        seg = min(int(t * n), n - 1)
        pix[x, 0] = _lerp(cols[seg], cols[seg + 1], t * n - seg)
    return row.resize((max(w, 1), max(h, 1)))


def _remember(key, value):
    if len(_cache) > 500:
        _cache.clear()      # widgets keep their own reference, so this is safe
    _cache[key] = value
    return value


def _round_box(m, W, H, r):
    """Box + radius for a rounded rectangle inset by m, radius clamped to fit."""
    box = [m, m, W - m - 1, H - m - 1]
    r = max(0, min(r, (box[2] - box[0]) // 2, (box[3] - box[1]) // 2))
    return box, r


def cut_image(w, h, fill, bg=None, cut=8, margin=0, glow=None, outline=None, sheen=False):
    """PhotoImage of a rounded shape (the name is kept from the old cut-corner look).

    fill: hex colour, a tuple of hex stops (horizontal gradient), an RGBA tuple,
    or None. bg=None leaves the outside transparent. cut: corner radius.
    glow: hex colour of a soft neon glow drawn inside `margin`. sheen: add a
    soft white gloss on the upper half (glass highlight).
    """
    w, h = max(int(w), 2), max(int(h), 2)
    key = ("round", w, h, fill, bg, cut, margin, glow, outline, sheen)
    if key in _cache:
        return _cache[key]
    W, H, S = w * _SS, h * _SS, _SS
    m = margin * S
    box, r = _round_box(m, W, H, cut * S)
    base = Image.new("RGBA", (W, H), (0, 0, 0, 0) if bg is None else _rgb(bg) + (255,))

    if glow and margin > 0 and GLOW_ALPHA > 0:
        layer = Image.new("RGBA", (W, H), _rgb(glow) + (0,))
        alpha = Image.new("L", (W, H), 0)
        ImageDraw.Draw(alpha).rounded_rectangle(box, r, fill=int(255 * GLOW_ALPHA))
        alpha = alpha.filter(ImageFilter.GaussianBlur(m * 0.55))
        layer.putalpha(alpha)
        base = Image.alpha_composite(base, layer)

    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, r, fill=255)
    if fill is not None:
        fmask = mask
        if isinstance(fill, str):
            layer = Image.new("RGBA", (W, H), _rgb(fill) + (255,))
        elif len(fill) == 4 and isinstance(fill[0], int):
            layer = Image.new("RGBA", (W, H), tuple(fill[:3]) + (255,))
            fmask = mask.point(lambda v, a=fill[3]: v * a // 255)
        else:
            layer = _gradient(W, H, fill).convert("RGBA")
        layer.putalpha(fmask)
        base = Image.alpha_composite(base, layer)

    if sheen:
        # white gloss fading out from the top edge to the middle
        fade = Image.linear_gradient("L").resize((W, H)).point(
            lambda v: max(0, int((1 - v / 255 * 2) * (60 if IS_DARK else 90))))
        gloss = Image.new("RGBA", (W, H), (255, 255, 255, 0))
        gloss.putalpha(ImageChops.multiply(fade, mask))
        base = Image.alpha_composite(base, gloss)

    if outline:
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        ImageDraw.Draw(layer).rounded_rectangle(box, r, outline=_rgb(outline) + (255,),
                                                width=max(2, int(1.2 * S)))
        base = Image.alpha_composite(base, layer)

    img = base.resize((w, h), Image.Resampling.LANCZOS)
    return _remember(key, ImageTk.PhotoImage(img))


def glass_panel_image(w, h, fill, bg, radius):
    """Rounded glass panel (solid fill + bright top rim) of any size.

    Built from a small supersampled tile stretched in nine slices, so even a
    big panel redraws in a few milliseconds while the window is resized.
    """
    w, h = max(int(w), 4), max(int(h), 4)
    r = max(2, min(int(radius), w // 2 - 1, h // 2 - 1))
    key = ("glass", w, h, fill, bg, r)
    if key in _cache:
        return _cache[key]
    tkey = ("glass-tile", fill, bg, r)
    tile = _cache.get(tkey)
    if tile is None:
        n = 2 * r + 3                       # tile size: two corners + a centre pixel
        S = _SS
        T = n * S
        img = Image.new("RGBA", (T, T), _rgb(bg) + (255,))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle([0, 0, T - 1, T - 1], r * S, fill=_rgb(fill) + (255,))
        # rim: vertical gradient from the bright top edge to the dim sides
        rim = Image.new("RGBA", (T, T), (0, 0, 0, 0))
        top, side = _rgb(GLASS_EDGE_TOP), _rgb(GLASS_EDGE)
        grad = Image.new("RGBA", (1, T))
        for y in range(T):
            t = min(1.0, y / (r * S * 1.6 + 1))
            grad.putpixel((0, y), _lerp(top, side, t) + (255,))
        grad = grad.resize((T, T))
        ring = Image.new("L", (T, T), 0)
        ImageDraw.Draw(ring).rounded_rectangle([0, 0, T - 1, T - 1], r * S,
                                               outline=255, width=max(2, int(1.1 * S)))
        rim.paste(grad, (0, 0), ring)
        img = Image.alpha_composite(img, rim)
        tile = img.resize((n, n), Image.Resampling.LANCZOS)
        _cache[tkey] = tile
    n = tile.width
    c = r + 1                               # corner size in the tile
    out = Image.new("RGBA", (w, h))
    mw, mh = w - 2 * c, h - 2 * c
    # corners
    out.paste(tile.crop((0, 0, c, c)), (0, 0))
    out.paste(tile.crop((n - c, 0, n, c)), (w - c, 0))
    out.paste(tile.crop((0, n - c, c, n)), (0, h - c))
    out.paste(tile.crop((n - c, n - c, n, n)), (w - c, h - c))
    # edges + centre
    if mw > 0:
        out.paste(tile.crop((c, 0, c + 1, c)).resize((mw, c)), (c, 0))
        out.paste(tile.crop((c, n - c, c + 1, n)).resize((mw, c)), (c, h - c))
    if mh > 0:
        out.paste(tile.crop((0, c, c, c + 1)).resize((c, mh)), (0, c))
        out.paste(tile.crop((n - c, c, n, c + 1)).resize((c, mh)), (w - c, c))
    if mw > 0 and mh > 0:
        out.paste(Image.new("RGBA", (mw, mh), _rgb(fill) + (255,)), (c, c))
    return _remember(key, ImageTk.PhotoImage(out))


def text_image(text, size_pt, stops=TITLE_GRADIENT, bold=True, glow=None):
    """Gradient text as a transparent PhotoImage. Returns (image, pad) or None."""
    path = theme.FONT_FILE_BOLD if bold else theme.FONT_FILE
    if not path:
        return None
    key = ("text", text, size_pt, stops, bold, glow, _dpi)
    if key in _cache:
        return _cache[key]
    try:
        size = max(8, int(round(size_pt * _dpi / 72)))
        font = ImageFont.truetype(path, size)
    except Exception:
        return None
    lines = text.split("\n")
    line_h = int(size * 1.08)
    widths = [int(font.getlength(line)) for line in lines]
    pad = int(size * 0.35) if glow else 2
    W = max(widths) + 2 * pad
    H = line_h * len(lines) + int(size * 0.25) + 2 * pad
    mask = Image.new("L", (W, H), 0)
    d = ImageDraw.Draw(mask)
    for i, line in enumerate(lines):
        d.text((pad, pad + i * line_h), line, font=font, fill=255)
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    if glow and GLOW_ALPHA > 0:
        g = Image.new("RGBA", (W, H), _rgb(glow) + (0,))
        g.putalpha(mask.point(lambda v: int(v * 0.55 * GLOW_ALPHA)).filter(
            ImageFilter.GaussianBlur(size * 0.2)))
        out = Image.alpha_composite(out, g)
    grad = _gradient(W, H, stops).convert("RGBA")
    grad.putalpha(mask)
    out = Image.alpha_composite(out, grad)
    return _remember(key, (ImageTk.PhotoImage(out), pad))


_logo_source = None


def _logo_rgba():
    """The user's LOGO.png, trimmed to its visible part (None if missing)."""
    global _logo_source
    if _logo_source is None:
        try:
            with Image.open(theme.LOGO_PATH) as im:
                img = im.convert("RGBA")
            box = img.getchannel("A").getbbox()
            _logo_source = img.crop(box) if box else img
        except Exception:
            _logo_source = False
    return _logo_source or None


def logo_image(max_w, max_h, emblem=False):
    """LOGO.png scaled to fit max_w x max_h. emblem=True gives only the "M" mark."""
    key = ("logo", int(max_w), int(max_h), emblem)
    if key in _cache:
        return _cache[key]
    img = _logo_rgba()
    if img is None:
        return None
    if emblem:
        img = img.crop((0, 0, int(img.width * 0.35), img.height))
        box = img.getchannel("A").getbbox()
        if box:
            img = img.crop(box)
    img = img.copy()
    img.thumbnail((max(int(max_w), 1), max(int(max_h), 1)), Image.Resampling.LANCZOS)
    return _remember(key, ImageTk.PhotoImage(img))


def background_pil(w, h, fade=False, header=False):
    """The neon-orb background as a PIL RGB image (see grid_background)."""
    w, h = max(int(w), 2), max(int(h), 2)
    key = ("bg-pil", w, h, fade, header, _scale)
    if key in _cache:
        return _cache[key]
    img = Image.new("RGB", (w, h), _rgb(BG))
    plain = img

    def light(cx, cy, rx, ry, color, strength):
        nonlocal img
        sw, sh = max(w // 8, 2), max(h // 8, 2)
        mask = Image.new("L", (sw, sh), 0)
        md = ImageDraw.Draw(mask)
        steps = 24
        for i in range(steps):
            f = 1 - i / steps                         # outer -> inner
            a = int(255 * strength * (1 - f) ** 1.6)
            md.ellipse([cx * sw - rx * sw * f, cy * sh - ry * sh * f,
                        cx * sw + rx * sw * f, cy * sh + ry * sh * f], fill=a)
        mask = mask.filter(ImageFilter.GaussianBlur(2)).resize((w, h), Image.Resampling.BILINEAR)
        img = Image.composite(Image.new("RGB", (w, h), _rgb(color)), img, mask)

    if header:
        light(0.22, -0.6, 0.34, 2.4, *GLOW_TOP)
        light(0.55, -0.9, 0.22, 2.0, GLOW_BOTTOM[0], GLOW_BOTTOM[1] * 0.7)
    else:
        light(0.80, -0.10, 0.55, 0.70, *GLOW_TOP)
        light(0.05, 1.10, 0.50, 0.60, *GLOW_BOTTOM)
        light(0.45, 0.55, 0.30, 0.35, *GLOW_THIRD)

    if fade:
        # Fade the light out towards the bottom and the right side, so the
        # header melts into the page and the buttons on the right sit on a
        # plain background (Tk widgets cannot be see-through).
        down = Image.linear_gradient("L").resize((w, h))                  # 0 top -> 255 bottom
        across = Image.linear_gradient("L").rotate(90).resize((w, h))     # 0 left -> 255 right
        across = across.point(lambda v: max(0, min(255, (v - 130) * 3)))
        img = Image.composite(plain, img, ImageChops.lighter(down, across))
    return _remember(key, img)


def frosted_tile(bg_img, x, y, w, h, radius, color, hot=False):
    """Frosted-glass tile: the background under it blurred and whitened, a soft
    glow of `color` in the top-left corner and a bright rim (coloured on hover).

    bg_img: the PIL background the tile sits on (from background_pil).
    """
    w, h = max(int(w), 4), max(int(h), 4)
    key = ("frost", id(bg_img), x, y, w, h, radius, color, hot)
    if key in _cache:
        return _cache[key]
    S = 2
    region = bg_img.crop((x, y, x + w, y + h)).convert("RGBA")
    glass = region.filter(ImageFilter.GaussianBlur(px(18)))
    tint = theme.TILE_FILL
    glass = Image.alpha_composite(glass, Image.new("RGBA", (w, h), tuple(tint[:3]) + (tint[3],)))

    # coloured light inside the glass, top-left
    glow = Image.new("L", (w // 4 + 1, h // 4 + 1), 0)
    gw, gh = glow.size
    ImageDraw.Draw(glow).ellipse([-gw * 0.45, -gh * 0.6, gw * 0.55, gh * 0.55],
                                 fill=int(255 * (0.30 if hot else 0.16) * (1 if IS_DARK else 0.6)))
    glow = glow.filter(ImageFilter.GaussianBlur(max(gw, gh) * 0.12)).resize((w, h), Image.Resampling.BILINEAR)
    layer = Image.new("RGBA", (w, h), _rgb(color) + (0,))
    layer.putalpha(glow)
    glass = Image.alpha_composite(glass, layer)

    # rounded mask + rim (supersampled for smooth corners)
    W, H = w * S, h * S
    box, r = _round_box(0, W, H, radius * S)
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, r, fill=255)
    ring = Image.new("L", (W, H), 0)
    ImageDraw.Draw(ring).rounded_rectangle(box, r, outline=255, width=max(2, int((1.6 if hot else 1.1) * S)))
    if hot:
        rim_col = Image.new("RGBA", (W, H), _rgb(color) + (255,))
    else:
        top, side = _rgb(GLASS_EDGE_TOP), _rgb(GLASS_EDGE)
        col = Image.new("RGBA", (1, H))
        for yy in range(H):
            col.putpixel((0, yy), _lerp(top, side, min(1.0, yy / (H * 0.45))) + (255,))
        rim_col = col.resize((W, H))
    mask = mask.resize((w, h), Image.Resampling.LANCZOS)
    ring = ring.resize((w, h), Image.Resampling.LANCZOS)
    rim_col = rim_col.resize((w, h))
    rim_col.putalpha(ring)
    glass = Image.alpha_composite(glass, rim_col)
    glass.putalpha(ImageChops.multiply(glass.getchannel("A"), mask))
    return _remember(key, ImageTk.PhotoImage(glass))


def grid_background(w, h, fade=False, header=False):
    """Deep navy background lit by soft neon orbs, as a PhotoImage of size w x h.

    (The name is kept from the old grid look.)
    """
    w, h = max(int(w), 2), max(int(h), 2)
    key = ("grid", w, h, fade, header, _scale)
    if key in _cache:
        return _cache[key]
    return _remember(key, ImageTk.PhotoImage(background_pil(w, h, fade, header)))


# ---------------------------------------------------------------------------
# Cut-corner canvas base
# ---------------------------------------------------------------------------
class _CutCanvas(tk.Canvas):
    def __init__(self, parent, width, height, cursor="hand2"):
        tk.Canvas.__init__(self, parent, width=width, height=height,
                           bg=parent.cget("bg"), highlightthickness=0, bd=0, cursor=cursor)
        self._img = None
        self._job = None
        tk.Canvas.bind(self, "<Configure>", lambda _e: self._schedule(), add="+")

    def _schedule(self):
        if self._job is None:
            self._job = self.after_idle(self._redraw_now)

    def _redraw_now(self):
        self._job = None
        self._redraw()

    def _size(self):
        w, h = self.winfo_width(), self.winfo_height()
        if w <= 2 or h <= 2:
            w, h = int(tk.Canvas.cget(self, "width")), int(tk.Canvas.cget(self, "height"))
        return w, h

    def _draw_shape(self, w, h, fill, cut, margin, glow=None, outline=None, sheen=False):
        self.delete("all")
        if fill is None and not outline:
            return
        self._img = cut_image(w, h, fill, tk.Canvas.cget(self, "bg"), cut, margin, glow,
                              outline, sheen)
        self.create_image(0, 0, anchor="nw", image=self._img)

    def _redraw(self):
        pass


# ---------------------------------------------------------------------------
# Buttons
# ---------------------------------------------------------------------------
class Button(_CutCanvas):
    """Cut-corner button. kind: primary (gradient + glow), secondary, ghost,
    success, danger. Keeps the old API: configure(text=..., state=...),
    cget("state"), set_kind(), set_enabled()."""

    def __init__(self, parent, text, command=None, kind="secondary", small=False,
                 width=None, **_ignored):
        self.command = command
        self.kind = kind
        self.small = small
        self._chars = width
        self._raw = text
        self._state = "normal"
        self._hover = self._pressed = False
        self._font = tkfont.Font(family=FONT_SEMI, size=9 if small else 10, weight=SEMI_WEIGHT)
        self._m = px(3 if small else 5)
        self._padx = px(11 if small else 18)
        self._pady = px(5 if small else 8)
        w, h = self._request()
        super().__init__(parent, w, h)
        for seq, fn in (("<Enter>", self._on_enter), ("<Leave>", self._on_leave),
                        ("<ButtonPress-1>", self._on_press), ("<ButtonRelease-1>", self._on_release)):
            tk.Canvas.bind(self, seq, fn, add="+")

    # -- text / size --------------------------------------------------------
    @property
    def _text(self):
        return self._raw if self.small else self._raw.upper()

    def _request(self):
        tw = self._font.measure(self._text)
        if self._chars:
            tw = max(tw, self._font.measure("0") * self._chars)
        return tw + 2 * (self._padx + self._m), self._font.metrics("linespace") + 2 * (self._pady + self._m)

    # -- old tk.Button API ----------------------------------------------------
    def configure(self, cnf=None, **kw):
        if cnf:
            kw.update(cnf)
        redraw = False
        if "text" in kw:
            self._raw = kw.pop("text")
            w, h = self._request()
            tk.Canvas.configure(self, width=w, height=h)
            redraw = True
        if "state" in kw:
            self._state = str(kw.pop("state"))
            redraw = True
        for k in ("fg", "activebackground", "activeforeground", "disabledforeground"):
            kw.pop(k, None)
        if kw:
            tk.Canvas.configure(self, **kw)
        if redraw:
            self._redraw()

    config = configure

    def cget(self, key):
        if key == "state":
            return self._state
        if key == "text":
            return self._raw
        return tk.Canvas.cget(self, key)

    def set_kind(self, kind):
        self.kind = kind
        self._redraw()

    def set_enabled(self, enabled):
        self._state = "normal" if enabled else "disabled"
        tk.Canvas.configure(self, cursor="hand2" if enabled else "arrow")
        self._redraw()

    # -- events ---------------------------------------------------------------
    def _on_enter(self, _e):
        self._hover = True
        self._redraw()

    def _on_leave(self, _e):
        self._hover = self._pressed = False
        self._redraw()

    def _on_press(self, _e):
        if self._state != "disabled":
            self._pressed = True
            self._redraw()

    def _on_release(self, e):
        was = self._pressed
        self._pressed = False
        self._redraw()
        if was and self._state != "disabled" and self.command:
            if 0 <= e.x < self.winfo_width() and 0 <= e.y < self.winfo_height():
                self.command()

    # -- drawing --------------------------------------------------------------
    def _colors(self):
        """(fill, text colour, glow, outline) for the current kind and state."""
        k, hov, prs = self.kind, self._hover, self._pressed
        parent_bg = tk.Canvas.cget(self, "bg")
        if self._state == "disabled":
            return (None if k == "ghost" else SURFACE_2), TEXT_3, None, None
        if k == "primary":
            if prs:
                return tuple(mix(c, "#000000", 0.85) for c in GRADIENT), ON_ACCENT, ACCENT, None
            if hov:
                return tuple(mix(c, "#FFFFFF", 0.82) for c in GRADIENT), ON_ACCENT, ACCENT, None
            return GRADIENT, ON_ACCENT, ACCENT, None
        if k == "success":
            return (SUCCESS_PRESSED if prs else SUCCESS_HOVER if hov else SUCCESS), ON_SUCCESS, \
                (SUCCESS if hov else None), None
        if k == "danger":
            return mix(DANGER, parent_bg, 0.30 if prs else 0.24 if hov else 0.14), DANGER, None, \
                mix(DANGER, parent_bg, 0.45 if hov else 0.30)
        if k == "ghost":
            return (SURFACE_3 if prs else SURFACE_2 if hov else None), (TEXT if hov else TEXT_2), \
                None, None
        # secondary: frosted glass pill with a thin rim
        return (BORDER_STRONG if prs else SURFACE_3 if hov else SURFACE_2), TEXT, None, \
            (ACCENT if hov else BORDER_STRONG)

    def _redraw(self):
        w, h = self._size()
        fill, fg, glow, outline = self._colors()
        sheen = self.kind in ("primary", "secondary") and self._state != "disabled"
        self._draw_shape(w, h, fill, px(9 if self.small else 11), self._m, glow, outline, sheen)
        self.create_text(w / 2, h / 2, text=self._text, fill=fg, font=self._font)


class Chip(_CutCanvas):
    """Small selectable cut-corner chip. style: "grad" or "cyan" when selected."""

    def __init__(self, parent, text, command=None, style="grad", padx=9):
        self.command = command
        self.style = style
        self.text = text
        self.selected = False
        self._hover = False
        self._font = tkfont.Font(family=FONT_SEMI, size=9, weight=SEMI_WEIGHT)
        self._m = px(3)
        w = self._font.measure(text) + 2 * (px(padx) + self._m)
        h = self._font.metrics("linespace") + 2 * (px(5) + self._m)
        super().__init__(parent, w, h)
        tk.Canvas.bind(self, "<Enter>", lambda _e: self._set_hover(True), add="+")
        tk.Canvas.bind(self, "<Leave>", lambda _e: self._set_hover(False), add="+")
        tk.Canvas.bind(self, "<Button-1>", lambda _e: self.command and self.command(), add="+")

    def _set_hover(self, value):
        self._hover = value
        self._redraw()

    def set_selected(self, value):
        if value != self.selected:
            self.selected = value
            self._redraw()

    def _redraw(self):
        w, h = self._size()
        if self.selected:
            if self.style == "cyan":
                fill, fg, glow = CYAN, ON_CYAN, CYAN
            else:
                fill, fg, glow = GRADIENT, ON_ACCENT, ACCENT
        else:
            fill, fg, glow = (SURFACE_3 if self._hover else SURFACE_2), (TEXT if self._hover else TEXT_2), None
        outline = None if self.selected else (BORDER_STRONG if self._hover else None)
        # pill shape: radius = half the height
        self._draw_shape(w, h, fill, (h - 2 * self._m) // 2, self._m, glow, outline,
                         sheen=self.selected)
        self.create_text(w / 2, h / 2, text=self.text, fill=fg, font=self._font)


class NavItem(_CutCanvas):
    """Sidebar menu row: coloured icon, UPPERCASE title, shortcut number."""

    def __init__(self, parent, icon, title, number, color, command, width):
        self.icon, self.title, self.number, self.color = icon, title.upper(), str(number), color
        self.command = command
        self.active = False
        self._hover = False
        self._font = tkfont.Font(family=FONT_SEMI, size=9, weight=SEMI_WEIGHT)
        self._m = px(4)
        super().__init__(parent, width, px(36) + 2 * self._m)
        tk.Canvas.bind(self, "<Enter>", lambda _e: self._set_hover(True), add="+")
        tk.Canvas.bind(self, "<Leave>", lambda _e: self._set_hover(False), add="+")
        tk.Canvas.bind(self, "<Button-1>", lambda _e: self.command(), add="+")

    def _set_hover(self, value):
        self._hover = value
        self._redraw()

    def set_active(self, value):
        self.active = value
        self._redraw()

    def _redraw(self):
        w, h = self._size()
        if self.active:
            fill, glow, ic, fg, num = GRADIENT, ACCENT, ON_ACCENT, ON_ACCENT, ON_ACCENT
        else:
            fill = SURFACE_3 if self._hover else None
            glow, ic, fg, num = None, self.color, (TEXT if self._hover else TEXT_2), TEXT_3
        self._draw_shape(w, h, fill, px(12), self._m, glow, sheen=self.active)
        x = self._m + px(14)
        self.create_text(x + px(8), h / 2, text=self.icon, fill=ic, font=(FONT, 12))
        self.create_text(x + px(28), h / 2, text=self.title, fill=fg, font=self._font, anchor="w")
        self.create_text(w - self._m - px(12), h / 2, text=self.number, fill=num,
                         font=(FONT_MONO, 8), anchor="e")


class SegmentedProgress(tk.Canvas):
    """Glowing pill progress bar with a violet -> blue gradient.

    (The name is kept from the old segmented look.)
    """

    def __init__(self, parent, variable, maximum=100):
        self._m = px(4)                     # room for the glow
        super().__init__(parent, height=px(8) + 2 * self._m, bg=parent.cget("bg"),
                         highlightthickness=0, bd=0)
        self.variable = variable
        self.maximum = maximum
        self._imgs = []
        variable.trace_add("write", lambda *_: self._draw())
        self.bind("<Configure>", lambda _e: self._draw(), add="+")

    def _draw(self):
        try:
            value = float(self.variable.get())
        except (tk.TclError, ValueError):
            value = 0.0
        w, h = self.winfo_width(), self.winfo_height()
        if w <= 2:
            return
        self.delete("all")
        m, bg = self._m, self.cget("bg")
        bar_h = h - 2 * m
        track = cut_image(w, h, SURFACE_3 if IS_DARK else SURFACE_2, bg, bar_h // 2, m)
        self._imgs = [track]
        self.create_image(0, 0, anchor="nw", image=track)
        frac = max(0.0, min(value, self.maximum)) / self.maximum
        fw = int((w - 2 * m) * frac)
        if fw >= bar_h:
            # the gradient spans the full bar, so it grows from violet to blue
            stops = (GRADIENT[0], gradient_color(GRADIENT, frac))
            fill = cut_image(fw + 2 * m, h, stops, None, bar_h // 2, m, glow=ACCENT, sheen=True)
            self._imgs.append(fill)
            self.create_image(0, 0, anchor="nw", image=fill)


# ---------------------------------------------------------------------------
# Layout helpers
# ---------------------------------------------------------------------------
class GlassCard(tk.Frame):
    """Rounded glass panel. Use it like a tk.Frame: put children inside it,
    and pack / grid / place it as usual.

    Tk frames are always rectangular, so the card is two widgets: an outer
    frame showing the rounded glass image, and this inner frame (inset a little
    so the round corners and the rim stay visible). Geometry calls and
    width / height are passed on to the outer frame.
    """

    _GEOMETRY = ("pack", "pack_configure", "pack_forget", "pack_info", "pack_propagate",
                 "grid", "grid_configure", "grid_forget", "grid_remove", "grid_info",
                 "grid_propagate", "place", "place_configure", "place_forget", "place_info")

    def __init__(self, parent, padx=16, pady=14, bg=SURFACE, radius=16):
        self._outer = tk.Frame(parent, bg=parent.cget("bg"), highlightthickness=0, bd=0)
        self._radius = px(radius)
        self._fill = bg
        self._job = None
        self._bg_label = tk.Label(self._outer, bd=0, highlightthickness=0,
                                  bg=self._outer.cget("bg"))
        self._bg_label.place(x=0, y=0, relwidth=1, relheight=1)
        inset = max(px(2), int(self._radius * 0.32))
        super().__init__(self._outer, bg=bg, highlightthickness=0, bd=0,
                         padx=max(0, padx - inset), pady=max(0, pady - inset))
        tk.Frame.pack(self, fill="both", expand=True, padx=inset, pady=inset)
        self._outer.bind("<Configure>", lambda _e: self._schedule(), add="+")
        for name in self._GEOMETRY:
            setattr(self, name, getattr(self._outer, name))

    def _schedule(self):
        if self._job is None:
            self._job = self.after(15, self._paint)

    def _paint(self):
        self._job = None
        try:
            w, h = self._outer.winfo_width(), self._outer.winfo_height()
        except tk.TclError:
            return
        if w <= 4 or h <= 4:
            return
        self._img = glass_panel_image(w, h, self._fill, self._outer.cget("bg"), self._radius)
        self._bg_label.configure(image=self._img)

    def configure(self, cnf=None, **kw):
        if cnf:
            kw.update(cnf)
        outer = {k: kw.pop(k) for k in ("width", "height") if k in kw}
        if outer:
            self._outer.configure(**outer)
        if kw:
            return tk.Frame.configure(self, **kw)
        return None

    config = configure

    def destroy(self):
        outer, self._outer = getattr(self, "_outer", None), None
        tk.Frame.destroy(self)
        if outer is not None:
            try:
                outer.destroy()
            except tk.TclError:
                pass


def card(parent, padx=16, pady=14, bg=SURFACE):
    """A rounded glass panel. With bg=BG you get a plain frame (no panel)."""
    if bg == BG:
        return tk.Frame(parent, bg=bg, padx=padx, pady=pady, highlightthickness=0)
    return GlassCard(parent, padx=padx, pady=pady, bg=bg)


def label(parent, text="", size=10, color=TEXT, weight="normal", mono=False, **kw):
    family = FONT_MONO if mono else (FONT_SEMI if weight == "semibold" else FONT)
    if weight == "bold":
        font_weight = "bold"
    elif weight == "semibold" and not mono:
        font_weight = SEMI_WEIGHT
    else:
        font_weight = "normal"
    return tk.Label(parent, text=text, bg=parent.cget("bg"), fg=color,
                    font=(family, size, font_weight), **kw)


def section(parent, text):
    """Small uppercase caption used above groups of controls."""
    return tk.Label(parent, text=text.upper(), bg=parent.cget("bg"), fg=TEXT_3,
                    font=(FONT_SEMI, 8, SEMI_WEIGHT))


def divider(parent, pady=10):
    line = tk.Frame(parent, bg=BORDER, height=1)
    line.pack(fill="x", pady=pady)
    return line


def page_header(parent, title, subtitle="", icon="", tag=""):
    """Grid-lit header: cyan "// MODULE" tag, gradient UPPERCASE title, subtitle.

    Returns the header canvas; callers may place() their buttons on it.
    """
    height = px(100 if subtitle else 84)
    head = tk.Canvas(parent, height=height, bg=BG, highlightthickness=0, bd=0)
    head.pack(fill="x", pady=(0, 6))
    title_img = text_image(title.upper(), 21, glow=ACCENT if IS_DARK else None)
    state = {"job": None}

    def draw():
        state["job"] = None
        w = head.winfo_width()
        if w <= 2:
            return
        head._bg = grid_background(w, height, fade=True, header=True)
        head.delete("all")
        head.create_image(0, 0, anchor="nw", image=head._bg)
        x, y = 28, px(16)
        if tag:
            head.create_text(x, y, anchor="nw", text=tag, fill=CYAN, font=(FONT_MONO, 9, "bold"))
            y += px(18)
        if title_img:
            img, pad = title_img
            head._title = img
            head.create_image(x - pad, y - pad, anchor="nw", image=img)
            y += img.height() - 2 * pad
        else:
            head.create_text(x, y, anchor="nw", text=title.upper(), fill=ACCENT,
                             font=(FONT_SEMI, 21, SEMI_WEIGHT))
            y += px(32)
        if subtitle:
            head.create_text(x, y, anchor="nw", text=subtitle, fill=TEXT_2, font=(FONT, 9))

    def schedule(_e=None):
        if state["job"] is None:
            state["job"] = head.after(60, draw)

    head.bind("<Configure>", schedule, add="+")
    return head


def entry(parent, variable=None, width=20, **kw):
    e = tk.Entry(parent, textvariable=variable, width=width, bg=INPUT_BG, fg=TEXT,
                 insertbackground=ACCENT, relief="flat", bd=0,
                 highlightthickness=1, highlightbackground=BORDER_STRONG,
                 highlightcolor=ACCENT, font=(FONT, 10),
                 disabledbackground=INPUT_BG, readonlybackground=INPUT_BG, **kw)
    return e


def listbox(parent, **kw):
    options = dict(bg=INPUT_BG, fg=TEXT, selectbackground=ACCENT_SOFT,
                   selectforeground=TEXT, font=(FONT, 10), relief="flat", bd=0,
                   highlightthickness=0, activestyle="none")
    options.update(kw)
    return tk.Listbox(parent, **options)


def checkbox(parent, text, variable, command=None):
    return tk.Checkbutton(parent, text=text, variable=variable, command=command,
                          bg=parent.cget("bg"), fg=TEXT_2, selectcolor=INPUT_BG,
                          activebackground=parent.cget("bg"), activeforeground=TEXT,
                          font=(FONT, 9), bd=0, highlightthickness=0, cursor="hand2")


class StatTile(GlassCard):
    """Small glass card: glowing colour dot, big coloured value, caption."""

    def __init__(self, parent, title, variable, color=TEXT):
        super().__init__(parent, padx=16, pady=12, radius=14)
        bg = self.cget("bg")
        dot = tk.Canvas(self, width=px(22), height=px(22), bg=bg, highlightthickness=0, bd=0)
        s = px(22)
        self._dot = cut_image(s, s, mix(color, bg, 0.9), bg, s, px(6), glow=color)
        dot.create_image(0, 0, anchor="nw", image=self._dot)
        dot.pack(side="left", anchor="n", padx=(0, 10), pady=(px(6), 0))
        body = tk.Frame(self, bg=bg)
        body.pack(side="left", fill="both", expand=True)
        tk.Label(body, textvariable=variable, bg=bg, fg=color,
                 font=(FONT_SEMI, 17, SEMI_WEIGHT)).pack(anchor="w")
        tk.Label(body, text=title.upper(), bg=bg, fg=TEXT_3,
                 font=(FONT_SEMI, 8, SEMI_WEIGHT)).pack(anchor="w")


class Segmented(tk.Frame):
    """A row (or grid) of cut-corner chips acting like radio buttons."""

    def __init__(self, parent, variable, options, command=None, columns=None):
        super().__init__(parent, bg=parent.cget("bg"))
        self.variable = variable
        self.command = command
        self.buttons = {}
        columns = columns or len(options)
        for i, opt in enumerate(options):
            value, text = opt if isinstance(opt, tuple) else (opt, opt)
            b = Chip(self, text, command=lambda v=value: self.select(v), style="cyan", padx=6)
            b.grid(row=i // columns, column=i % columns, padx=(0, 2), pady=(0, 2), sticky="ew")
            self.buttons[value] = b
        for c in range(columns):
            self.grid_columnconfigure(c, weight=1)
        variable.trace_add("write", lambda *_: self._paint())
        self._paint()

    def select(self, value):
        self.variable.set(value)
        if self.command:
            self.command(value)

    def _paint(self):
        current = self.variable.get()
        for value, b in self.buttons.items():
            b.set_selected(value == current)


# ---------------------------------------------------------------------------
# Scrolling
# ---------------------------------------------------------------------------
_wheel_targets = {}
_wheel_installed = False


def bind_mousewheel(widget, target):
    """Scroll `target` with the wheel only while the pointer is over `widget`.

    One global handler finds the registered area under the mouse pointer, so
    each page scrolls only its own content (the old bind_all made every page
    scroll the PDF canvas).
    """
    global _wheel_installed
    _wheel_targets[str(widget)] = target

    if not _wheel_installed:
        _wheel_installed = True

        def on_wheel(event):
            try:
                w = widget.winfo_toplevel().winfo_containing(event.x_root, event.y_root)
            except (KeyError, tk.TclError):
                return None
            while w is not None:
                # Lists and text boxes already scroll themselves.
                if isinstance(w, (tk.Listbox, tk.Text)):
                    return None
                tgt = _wheel_targets.get(str(w))
                if tgt is not None:
                    try:
                        if tgt.winfo_ismapped():
                            step = -1 if event.delta > 0 else 1
                            tgt.yview_scroll(step * max(1, abs(event.delta) // 120), "units")
                    except tk.TclError:
                        pass
                    return "break"
                w = w.master
            return None

        widget.bind_all("<MouseWheel>", on_wheel, add="+")

    widget.bind("<Destroy>", lambda _e: _wheel_targets.pop(str(widget), None), add="+")


class ScrollArea(tk.Frame):
    """Vertically scrollable frame. Put children inside `.inner`."""

    def __init__(self, parent, bg=BG):
        super().__init__(parent, bg=bg)
        self.canvas = tk.Canvas(self, bg=bg, highlightthickness=0, bd=0)
        self.scrollbar = ttk.Scrollbar(self, orient="vertical", command=self.canvas.yview,
                                       style="Makfast.Vertical.TScrollbar")
        self.canvas.configure(yscrollcommand=self.scrollbar.set)
        self.scrollbar.pack(side="right", fill="y")
        self.canvas.pack(side="left", fill="both", expand=True)
        self.inner = tk.Frame(self.canvas, bg=bg)
        self._window = self.canvas.create_window((0, 0), window=self.inner, anchor="nw")
        self.inner.bind("<Configure>", lambda _e: self.canvas.configure(
            scrollregion=self.canvas.bbox("all")))
        self.canvas.bind("<Configure>", lambda e: self.canvas.itemconfigure(
            self._window, width=e.width), add="+")
        bind_mousewheel(self, self.canvas)


# ---------------------------------------------------------------------------
# ttk styling (scrollbars, progress bars) + DPI
# ---------------------------------------------------------------------------
def enable_acrylic(window):
    """Give a Tk window the Windows 11 blurred "acrylic" backdrop (dark title bar).

    Only does something when theme.ACRYLIC is on. Returns True on success.
    """
    if not theme.ACRYLIC:
        return False
    try:
        import ctypes
        from ctypes import wintypes

        class _Margins(ctypes.Structure):
            _fields_ = [("l", ctypes.c_int), ("r", ctypes.c_int),
                        ("t", ctypes.c_int), ("b", ctypes.c_int)]

        window.update_idletasks()
        hwnd = wintypes.HWND(ctypes.windll.user32.GetParent(window.winfo_id()))
        dwm = ctypes.windll.dwmapi
        on = ctypes.c_int(1)
        dwm.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(on), 4)      # dark title bar
        margins = _Margins(-1, -1, -1, -1)
        dwm.DwmExtendFrameIntoClientArea(hwnd, ctypes.byref(margins))
        backdrop = ctypes.c_int(3)                                    # 3 = acrylic
        return dwm.DwmSetWindowAttribute(hwnd, 38, ctypes.byref(backdrop), 4) == 0
    except Exception:
        return False


def setup_styles(root):
    global _dpi, _scale
    try:
        _dpi = float(root.winfo_fpixels("1i"))
    except tk.TclError:
        _dpi = 96.0
    _scale = _dpi / 96.0

    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except tk.TclError:
        pass
    for orient in ("Vertical", "Horizontal"):
        style.configure(f"Makfast.{orient}.TScrollbar", background=SURFACE_2,
                        troughcolor=BG, bordercolor=BG, arrowcolor=TEXT_3,
                        lightcolor=SURFACE_2, darkcolor=SURFACE_2, gripcount=0,
                        relief="flat", arrowsize=12)
        style.map(f"Makfast.{orient}.TScrollbar",
                  background=[("active", BORDER_STRONG), ("pressed", ACCENT)])
    # make plain ttk.Scrollbar use the same look
    style.configure("Vertical.TScrollbar", background=SURFACE_2, troughcolor=BG,
                    bordercolor=BG, arrowcolor=TEXT_3, lightcolor=SURFACE_2,
                    darkcolor=SURFACE_2, gripcount=0)
    style.configure("Makfast.Horizontal.TProgressbar", troughcolor=SURFACE_2,
                    background=ACCENT, bordercolor=SURFACE_2, lightcolor=ACCENT_HOVER,
                    darkcolor=ACCENT, thickness=8)


def scrollbar(parent, command):
    return ttk.Scrollbar(parent, orient="vertical", command=command,
                         style="Makfast.Vertical.TScrollbar")


# ---------------------------------------------------------------------------
# Drag and drop
# ---------------------------------------------------------------------------
def register_drop(widget, callback):
    """Call `callback(list_of_paths)` when files/folders are dropped on `widget`.

    Silently does nothing if tkinterdnd2 is not installed.
    """
    if not DND_AVAILABLE:
        return False
    try:
        widget.drop_target_register(DND_FILES)
    except Exception:
        return False

    def on_drop(event):
        try:
            paths = list(widget.tk.splitlist(event.data))
        except tk.TclError:
            paths = [event.data]
        if paths:
            widget.after(10, lambda: callback(paths))
        return event.action

    widget.dnd_bind("<<Drop>>", on_drop)
    return True


def focus_is_text_input(widget):
    """True when the keyboard focus is in a text field (so shortcuts should not fire)."""
    try:
        focused = widget.focus_get()
    except (KeyError, tk.TclError):
        return False
    return isinstance(focused, (tk.Entry, tk.Text, ttk.Entry))


__all__ = [
    "Button", "Chip", "NavItem", "SegmentedProgress", "card", "label", "section", "divider",
    "page_header", "entry", "listbox", "checkbox", "StatTile", "Segmented", "bind_mousewheel",
    "ScrollArea", "setup_styles", "scrollbar", "register_drop", "DND_AVAILABLE",
    "focus_is_text_input", "cut_image", "text_image", "grid_background", "gradient_color", "px",
    "GlassCard", "glass_panel_image", "background_pil", "frosted_tile",
    "SUCCESS", "DANGER",
]
