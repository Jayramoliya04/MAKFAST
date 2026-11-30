"""MAKFAST — main application launcher.

Run this file:  python main.py
"""
import os
import subprocess
import sys
import tkinter as tk
from tkinter import messagebox

from theme import (
    APP_NAME, APP_VERSION, ICON_PATH,
    BG, SIDEBAR, ACCENT, GRADIENT, CYAN,
    TEXT, TEXT_2, TEXT_3, FONT, FONT_SEMI, SEMI_WEIGHT, FONT_MONO,
    IS_DARK, THEME_MODE, tool_color,
)
import settings
import theme
import ui
from image_compressor import CompressorApp
from pdf_tools import PDFTools
from manual_image_cropper import ManualImageCropper

# Enable Windows high-DPI support before creating the Tk root window.
if sys.platform == "win32":
    try:
        import ctypes
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except Exception:
            ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

try:
    from tkinterdnd2 import TkinterDnD
except Exception:
    TkinterDnD = None


TOOLS = [
    # key,        icon, nav title,          home title,          description
    ("compressor", "🖼", "Image Compressor", "Image Compressor",
     "Shrink a whole folder of images to a target size."),
    ("pdf", "📄", "PDF Tools", "PDF Tools",
     "Merge, rotate, reorder, delete and split pages."),
    ("cropper", "✂", "Image Crop", "Image Crop",
     "Crop a folder of images one by one, fast."),
]

SIDEBAR_W = 232


class HomePage(tk.Canvas):
    """Home screen drawn on one canvas: grid + violet light, gradient title,
    cut-corner tool tiles that glow in their own colour on hover."""

    def __init__(self, parent, on_open):
        super().__init__(parent, bg=BG, highlightthickness=0, bd=0)
        self.on_open = on_open
        self.tiles = []          # (x0, y0, x1, y1, key)
        self.hover = None
        self._job = None
        self._title = ui.text_image("YOUR FILES.\nFASTER.", 30, glow=ACCENT if IS_DARK else None)
        self.bind("<Configure>", lambda _e: self._schedule(), add="+")
        self.bind("<Motion>", self._on_motion, add="+")
        self.bind("<Leave>", lambda _e: self._set_hover(None), add="+")
        self.bind("<Button-1>", self._on_click, add="+")

    def _schedule(self):
        if self._job is None:
            self._job = self.after(60, self._draw)

    def _draw(self):
        self._job = None
        w, h = self.winfo_width(), self.winfo_height()
        if w <= 2 or h <= 2:
            return
        P = ui.px
        self.delete("all")
        self._bg = ui.grid_background(w, h)
        self._bg_pil = ui.background_pil(w, h)
        self.create_image(0, 0, anchor="nw", image=self._bg)

        x0 = P(56)
        cw = min(w - 2 * x0, P(1080))
        title_h = (self._title[0].height() - 2 * self._title[1]) if self._title else P(90)
        tile_h = P(178)
        block = P(22) + title_h + P(34) + P(22) + tile_h + P(30) + P(16)
        y = max(P(28), (h - block) // 2 - P(10))

        self.create_text(x0, y, anchor="nw", text="// SYSTEM READY", fill=CYAN,
                         font=(FONT_MONO, 10, "bold"))
        y += P(22)
        if self._title:
            img, pad = self._title
            self.create_image(x0 - pad, y - pad, anchor="nw", image=img)
        else:
            self.create_text(x0, y, anchor="nw", text="YOUR FILES.\nFASTER.", fill=ACCENT,
                             font=(FONT_SEMI, 30, SEMI_WEIGHT))
        # Big logo on the right of the title, inside the violet light.
        hero_top = y - P(22)
        hero_h = P(22) + title_h + P(34)
        title_w = (self._title[0].width() - 2 * self._title[1]) if self._title else P(300)
        room = cw - title_w - P(40)
        logo = ui.logo_image(min(room, P(520)), hero_h + P(30)) if room > P(160) else None
        if logo:
            self._hero_logo = logo
            self.create_image(x0 + cw + P(6), hero_top + hero_h // 2 + P(4),
                              anchor="e", image=logo)

        y += title_h + P(4)
        self.create_text(x0, y, anchor="nw", fill=TEXT_2, font=(FONT, 11),
                         text="Compress images, fix PDFs and crop photos. All offline, all in one place.")
        y += P(30) + P(22)

        gap = P(14)
        tw = (cw - 2 * gap) // 3
        self.tiles = []
        self._tile_imgs = []
        for i, (key, icon, _nav, title, desc) in enumerate(TOOLS):
            tx = x0 + i * (tw + gap)
            self._draw_tile(tx, y, tw, tile_h, i, key, icon, title, desc)
        y += tile_h + P(30)

        tx = x0
        for text in ("▸ Drag & drop files onto any tool", "▸ Ctrl+1…4 switch tools",
                     "▸ Settings are remembered"):
            item = self.create_text(tx, y, anchor="nw", text=text, fill=TEXT_3, font=(FONT_MONO, 9))
            tx = self.bbox(item)[2] + P(26)

    def _draw_tile(self, x, y, w, h, index, key, icon, title, desc):
        P = ui.px
        color = tool_color(key)
        hot = self.hover == key
        img = ui.frosted_tile(self._bg_pil, x, y, w, h, P(20), color, hot)
        self._tile_imgs.append(img)
        self.create_image(x, y, anchor="nw", image=img)
        pad = P(20)
        # icon inside a glowing round badge in the tool colour
        badge = ui.cut_image(P(56), P(56), ui.mix(color, BG, 0.22), None, P(16), P(6),
                             glow=color if hot else None, outline=ui.mix(color, BG, 0.55))
        self._tile_imgs.append(badge)
        self.create_image(x + pad - P(6), y + pad - P(6), anchor="nw", image=badge)
        self.create_text(x + pad + P(22), y + pad + P(22), text=icon, fill=color, font=(FONT, 18))
        self.create_text(x + w - pad, y + pad + P(8), anchor="ne", text=f"MODULE 0{index + 1}",
                         fill=TEXT_3, font=(FONT_MONO, 8))
        self.create_text(x + pad, y + P(78), anchor="nw", text=title.upper(), fill=TEXT,
                         font=(FONT_SEMI, 13, SEMI_WEIGHT))
        self.create_text(x + pad, y + P(104), anchor="nw", text=desc, fill=TEXT_2,
                         font=(FONT, 10), width=w - 2 * pad)
        self.create_text(x + pad, y + h - pad, anchor="sw", text="OPEN  ▶",
                         fill=color, font=(FONT_SEMI, 9, SEMI_WEIGHT))
        self.tiles.append((x, y, x + w, y + h, key))

    def _tile_at(self, x, y):
        for x0, y0, x1, y1, key in self.tiles:
            if x0 <= x <= x1 and y0 <= y <= y1:
                return key
        return None

    def _set_hover(self, key):
        if key != self.hover:
            self.hover = key
            self.configure(cursor="hand2" if key else "")
            self._draw()

    def _on_motion(self, e):
        self._set_hover(self._tile_at(e.x, e.y))

    def _on_click(self, e):
        key = self._tile_at(e.x, e.y)
        if key:
            self.on_open(key)


class MakfastApp:
    def __init__(self, root):
        self.root = root
        root.title(f"{APP_NAME} — Ultimate File Workspace")
        root.configure(bg=BG)
        try:
            root.iconbitmap(default=ICON_PATH)
        except tk.TclError:
            pass
        ui.setup_styles(root)
        # Real glass: blurred desktop behind the window (Windows 11, dark mode),
        # also for every pop-up window the tools open.
        ui.enable_acrylic(root)
        root.bind_class("Toplevel", "<Map>", lambda e: ui.enable_acrylic(e.widget)
                        if isinstance(e.widget, tk.Toplevel) else None, add="+")
        # The "M" mark of LOGO.png as the window / taskbar icon (all windows).
        icons = [i for i in (ui.logo_image(256, 256, emblem=True),
                             ui.logo_image(48, 48, emblem=True),
                             ui.logo_image(32, 32, emblem=True)) if i]
        if icons:
            try:
                root.iconphoto(True, *icons)
            except tk.TclError:
                pass

        screen_w, screen_h = root.winfo_screenwidth(), root.winfo_screenheight()
        w = min(1480, max(1060, int(screen_w * 0.9)))
        h = min(940, max(680, int(screen_h * 0.86)))
        root.geometry(f"{w}x{h}+{max(0, (screen_w - w) // 2)}+{max(0, (screen_h - h) // 3)}")
        root.minsize(1060, 680)

        self.current = None
        self.nav_items = {}
        self._bound_keys = []
        self._anim_job = None

        self._build_sidebar()
        self.content = tk.Frame(root, bg=BG)
        self.content.pack(side="left", fill="both", expand=True)

        self.pages = {"home": HomePage(self.content, self.show)}
        self.tools = {}
        for key, cls in (("compressor", CompressorApp), ("pdf", PDFTools),
                         ("cropper", ManualImageCropper)):
            frame = tk.Frame(self.content, bg=BG)
            self.pages[key] = frame
            self.tools[key] = cls(frame)

        for i, key in enumerate(("home", "compressor", "pdf", "cropper"), start=1):
            root.bind_all(f"<Control-Key-{i}>", lambda _e, k=key: self.show(k))
        self.show("home", animate=False)

    # ------------------------------------------------------------------
    # Sidebar
    # ------------------------------------------------------------------
    def _build_sidebar(self):
        # A floating glass panel with a small gap to the window edges.
        bar = ui.GlassCard(self.root, padx=0, pady=0, bg=SIDEBAR, radius=20)
        bar.pack(side="left", fill="y", padx=(12, 0), pady=12)
        bar.configure(width=SIDEBAR_W)
        bar.pack_propagate(False)
        inner_w = SIDEBAR_W - 2 * max(ui.px(2), int(ui.px(20) * 0.32))

        brand = tk.Frame(bar, bg=SIDEBAR)
        brand.pack(fill="x", padx=14, pady=(18, 18))
        side_logo = ui.logo_image(inner_w - 28, ui.px(76))
        logo = None if side_logo else ui.text_image(APP_NAME, 17, stops=GRADIENT,
                                                    glow=ACCENT if IS_DARK else None)
        if side_logo:
            self._logo_img = side_logo
            tk.Label(brand, image=side_logo, bg=SIDEBAR, bd=0).pack(anchor="center")
        elif logo:
            self._logo_img, pad = logo
            c = tk.Canvas(brand, bg=SIDEBAR, highlightthickness=0, bd=0,
                          width=self._logo_img.width() - 2 * pad, height=self._logo_img.height() - 2 * pad)
            c.create_image(-pad, -pad, anchor="nw", image=self._logo_img)
            c.pack(anchor="w")
        else:
            tk.Label(brand, text=APP_NAME, bg=SIDEBAR, fg=ACCENT,
                     font=(FONT_SEMI, 17, SEMI_WEIGHT)).pack(anchor="w")
        tk.Label(brand, text="ULTIMATE FILE WORKSPACE", bg=SIDEBAR, fg=TEXT_3,
                 font=(FONT_SEMI, 8, SEMI_WEIGHT)).pack(anchor="center" if side_logo else "w",
                                                        pady=(4, 0))

        tk.Label(bar, text="MENU", bg=SIDEBAR, fg=TEXT_3,
                 font=(FONT_SEMI, 8, SEMI_WEIGHT)).pack(anchor="w", padx=20, pady=(0, 4))
        items = [("home", "⌂", "Home")] + [(k, i, t) for k, i, t, *_r in TOOLS]
        for number, (key, icon, title) in enumerate(items, start=1):
            item = ui.NavItem(bar, icon, title, number, tool_color(key),
                              command=lambda k=key: self.show(k), width=inner_w - 16)
            item.pack(padx=8, pady=0)
            self.nav_items[key] = item

        foot = tk.Frame(bar, bg=SIDEBAR)
        foot.pack(side="bottom", fill="x", padx=14, pady=16)
        other = "Light" if THEME_MODE == "dark" else "Dark"
        icon = "☀" if THEME_MODE == "dark" else "☾"
        if theme.ACRYLIC_SUPPORTED:
            # See-through glass (blurred desktop behind the window) on / off.
            ui.Button(foot, "◐  Glass: " + ("ON" if theme.ACRYLIC else "OFF"),
                      command=self._toggle_glass, kind="secondary").pack(fill="x", pady=(0, 8))
        ui.Button(foot, f"{icon}  {other} mode", command=self._toggle_theme,
                  kind="secondary").pack(fill="x", pady=(0, 10))
        tk.Label(foot, text=f"v{APP_VERSION} · CTRL+1…4", bg=SIDEBAR, fg=TEXT_3,
                 font=(FONT_MONO, 8)).pack(anchor="w", padx=6)

    def _paint_nav(self, key):
        self.nav_items[key].set_active(key == self.current)

    def _toggle_theme(self):
        new_mode = "light" if THEME_MODE == "dark" else "dark"
        if not messagebox.askyesno(
                f"{new_mode.title()} mode",
                f"Switch to {new_mode} mode?\n\nMAKFAST will restart. "
                "Work that is not saved in the open tools will be lost.",
                parent=self.root):
            return
        settings.set_many("app", theme=new_mode)
        self._restart()

    def _toggle_glass(self):
        turn_on = not theme.ACRYLIC
        if not messagebox.askyesno(
                "Glass effect",
                f"Turn the see-through glass effect {'on' if turn_on else 'off'}?\n\n"
                "MAKFAST will restart. Work that is not saved in the open tools will be lost.",
                parent=self.root):
            return
        settings.set_many("app", acrylic=turn_on)
        self._restart()

    def _restart(self):
        if getattr(sys, "frozen", False):
            cmd = [sys.executable] + sys.argv[1:]
        else:
            cmd = [sys.executable, os.path.abspath(sys.argv[0])] + sys.argv[1:]
        try:
            subprocess.Popen(cmd, cwd=os.getcwd())
        except OSError as exc:
            messagebox.showinfo("Restart MAKFAST",
                                f"The theme is saved. Please reopen MAKFAST.\n\n{exc}",
                                parent=self.root)
        self.root.destroy()

    # ------------------------------------------------------------------
    # Navigation
    # ------------------------------------------------------------------
    def show(self, key, animate=True):
        if key == self.current:
            return
        previous = self.current
        self.current = key
        for k in self.nav_items:
            self._paint_nav(k)

        # Page-specific keyboard shortcuts: only active while the page is shown.
        for seq in self._bound_keys:
            self.root.unbind(seq)
        self._bound_keys = []
        tool = self.tools.get(key)
        if tool is not None and hasattr(tool, "shortcuts"):
            for seq, fn in tool.shortcuts():
                self.root.bind(seq, lambda e, f=fn: f(e))
                self._bound_keys.append(seq)
        if tool is not None and hasattr(tool, "on_show"):
            tool.on_show()

        for k, frame in self.pages.items():
            if k != key:
                frame.place_forget()
        page = self.pages[key]
        if self._anim_job:
            self.root.after_cancel(self._anim_job)
            self._anim_job = None
        if not animate or previous is None:
            page.place(x=0, y=0, relwidth=1, relheight=1)
            return

        steps, offset = 9, 48

        def slide(step=0):
            eased = 1 - (1 - step / steps) ** 3
            page.place(x=int(offset * (1 - eased)), y=0, relwidth=1, relheight=1)
            if step < steps:
                self._anim_job = self.root.after(12, lambda: slide(step + 1))
            else:
                self._anim_job = None

        slide()


def main():
    root = None
    if TkinterDnD is not None:
        try:
            root = TkinterDnD.Tk()
        except Exception:
            root = None
    if root is None:
        root = tk.Tk()
        ui.DND_AVAILABLE = False
    MakfastApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
