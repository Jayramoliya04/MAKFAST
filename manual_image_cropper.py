"""MAKFAST Manual Image Cropper.

Crop a folder of images one by one. Originals are never changed; crops are
saved into a "Cropped" folder (or a folder you choose).
"""
import math
import os
import queue
import threading
import tkinter as tk
from tkinter import filedialog, messagebox

from PIL import Image, ImageEnhance, ImageOps, ImageTk

import settings
import ui
from theme import (
    BG, SURFACE, SURFACE_2, INPUT_BG, BORDER, ACCENT, ACCENT_SOFT,
    TEXT, TEXT_2, TEXT_3, SUCCESS, WARNING, DANGER, FONT, FONT_SEMI, SEMI_WEIGHT, FONT_MONO,
    ON_ACCENT,
)

SUPPORTED = (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tif", ".tiff", ".gif")
RATIOS = [("free", "Free"), ("1:1", "1:1"), ("4:3", "4:3"), ("3:4", "3:4"),
          ("16:9", "16:9"), ("9:16", "9:16"), ("3:2", "3:2"), ("original", "Original")]
HANDLE = 5          # half-size of the square resize handles (canvas px)
HIT = 9             # how close the pointer must be to grab a handle/edge
MIN_SIZE = 4        # smallest crop in image pixels
ZOOM_STEP = 1.25    # one wheel notch / one +/- press
MAX_ZOOM = 8.0      # 800 % of the real pixels (or 10x the fit size, if larger)

CURSORS = {
    "nw": "size_nw_se", "se": "size_nw_se", "ne": "size_ne_sw", "sw": "size_ne_sw",
    "n": "size_ns", "s": "size_ns", "e": "size_we", "w": "size_we", "move": "fleur",
}


class ManualImageCropper:
    def __init__(self, root):
        # `root` is the page frame supplied by main.py (it also works with a Tk window).
        self.root = root
        self.window = root.winfo_toplevel()
        self.folder = ""
        self.output_folder = ""
        self.files = []
        self.done = set()
        self.index = -1

        self.original = None       # full-resolution PIL image (EXIF-rotated)
        self.preview = None        # resized PIL image shown on the canvas
        self.photo_bright = None
        self.photo_dark = None
        self.photo_crop = None
        self.source = None         # original converted to a drawable mode
        self.scale = 1.0           # canvas px per image px
        self.fit = 1.0             # scale that fits the whole image in the canvas
        self.fit_mode = True       # follow the window size while not zoomed
        self.view = None           # image point shown at the canvas centre
        self.pv = (0, 0)           # canvas position of the visible preview part
        self.pan = None
        self._zoom_job = None
        self.batch = None          # running "Save all" job (dict), or None
        self.ox = self.oy = 0
        self.crop = None           # (x1, y1, x2, y2) in ORIGINAL image pixels
        self.drag = None           # current mouse operation
        self._resize_job = None
        self._dark_source = None

        self.ratio_var = tk.StringVar(value=settings.get("cropper", "ratio", "free"))
        if self.ratio_var.get() not in dict(RATIOS):
            self.ratio_var.set("free")
        self._build_ui()

    # ------------------------------------------------------------------
    def shortcuts(self):
        return [
            ("<Left>", lambda _e: self.previous_image()),
            ("<Right>", lambda _e: self.next_image()),
            ("<Control-s>", lambda _e: self.save_crop()),
            ("<Control-S>", lambda _e: self.save_crop()),
            ("<Return>", lambda _e: self.save_and_next()),
            ("<Escape>", lambda _e: self.clear_crop()),
            ("<Control-o>", lambda _e: self.select_folder()),
            ("<Control-O>", lambda _e: self.select_folder()),
            ("<plus>", lambda _e: self.zoom_in()),
            ("<equal>", lambda _e: self.zoom_in()),
            ("<KP_Add>", lambda _e: self.zoom_in()),
            ("<minus>", lambda _e: self.zoom_out()),
            ("<KP_Subtract>", lambda _e: self.zoom_out()),
            ("<Control-Key-0>", lambda _e: self.zoom_fit()),
        ]

    # ------------------------------------------------------------------
    # UI
    # ------------------------------------------------------------------
    def _build_ui(self):
        head = ui.page_header(self.root, "Manual Image Crop",
                              "Drag to select · drag the box to move · scroll to zoom · "
                              "right-drag to pan", "✂",
                              tag="// MODULE 03")
        bar = tk.Frame(head, bg=BG)
        bar.place(relx=1.0, x=-28, rely=0.55, anchor="e")
        ui.Button(bar, "📂  Open folder", self.select_folder, kind="primary").pack(side="left", padx=(0, 6))
        ui.Button(bar, "📁  Output folder", self.select_output).pack(side="left", padx=(0, 6))
        ui.Button(bar, "✕  Clear", self.clear_all, kind="danger").pack(side="left")

        body = tk.Frame(self.root, bg=BG)
        body.pack(fill="both", expand=True, padx=28, pady=(0, 22))

        # ---------------- left: list + ratio ----------------
        left = ui.card(body, padx=14, pady=14)
        left.pack(side="left", fill="y", padx=(0, 14))
        left.configure(width=280)
        left.pack_propagate(False)

        ui.section(left, "Aspect ratio").pack(anchor="w", pady=(0, 6))
        ui.Segmented(left, self.ratio_var, RATIOS, command=self._on_ratio, columns=4).pack(fill="x")

        ui.divider(left, pady=10)
        top = tk.Frame(left, bg=SURFACE)
        top.pack(fill="x")
        ui.section(top, "Images").pack(side="left")
        self.count_label = ui.label(top, "", 8, TEXT_3)
        self.count_label.pack(side="right")

        nav = tk.Frame(left, bg=SURFACE)
        nav.pack(side="bottom", fill="x", pady=(8, 0))
        ui.Button(nav, "←  Prev", self.previous_image, small=True).pack(side="left", fill="x", expand=True, padx=(0, 3))
        ui.Button(nav, "Next  →", self.next_image, small=True).pack(side="left", fill="x", expand=True, padx=(3, 0))
        self.output_label = ui.label(left, "Output: —", 8, TEXT_3, wraplength=250, justify="left")
        self.output_label.pack(side="bottom", anchor="w", pady=(8, 0))

        wrap = tk.Frame(left, bg=SURFACE)
        wrap.pack(fill="both", expand=True, pady=(6, 0))
        self.listbox = ui.listbox(wrap, font=(FONT, 9))
        self.listbox.pack(side="left", fill="both", expand=True)
        sb = ui.scrollbar(wrap, self.listbox.yview)
        sb.pack(side="right", fill="y")
        self.listbox.configure(yscrollcommand=sb.set)
        self.listbox.bind("<<ListboxSelect>>", self._on_select)

        # ---------------- right: canvas ----------------
        right = ui.card(body, padx=0, pady=0, bg=INPUT_BG)
        right.pack(side="left", fill="both", expand=True)

        footer = tk.Frame(right, bg=SURFACE, padx=14, pady=10)
        footer.pack(side="bottom", fill="x")
        ui.Button(footer, "Save & next  ↵", self.save_and_next, kind="primary").pack(side="right")
        self.save_all_btn = ui.Button(footer, "💾  Save all", self.save_all)
        self.save_all_btn.pack(side="right", padx=6)
        ui.Button(footer, "Reset box", self.clear_crop, kind="ghost").pack(side="right")

        # zoom controls live in a slim bar above the image
        toolbar = tk.Frame(right, bg=SURFACE, padx=14, pady=6)
        toolbar.pack(side="top", fill="x")
        ui.section(toolbar, "Zoom").pack(side="left")
        tk.Label(toolbar, text="scroll to zoom · right-drag to pan", bg=SURFACE, fg=TEXT_3,
                 font=(FONT, 8)).pack(side="left", padx=(10, 0))
        zoom = tk.Frame(toolbar, bg=SURFACE)
        zoom.pack(side="right")
        ui.Button(zoom, "100%", self.zoom_actual, kind="ghost", small=True).pack(side="right")
        ui.Button(zoom, "Fit", self.zoom_fit, kind="ghost", small=True).pack(side="right")
        ui.Button(zoom, "＋", self.zoom_in, small=True).pack(side="right")
        self.zoom_label = tk.Label(zoom, text="—", width=5, bg=SURFACE, fg=TEXT,
                                   font=(FONT_MONO, 9, "bold"))
        self.zoom_label.pack(side="right", padx=2)
        ui.Button(zoom, "－", self.zoom_out, small=True).pack(side="right")
        # packed after the buttons so a long text is clipped instead of pushing them away
        self.info = ui.label(footer, "Open a folder of images to begin.", 9, TEXT_2, anchor="w")
        self.info.pack(side="left", fill="x", expand=True)

        self.canvas = tk.Canvas(right, bg=INPUT_BG, highlightthickness=0, cursor="crosshair")
        self.canvas.pack(fill="both", expand=True)
        self.canvas.bind("<Configure>", self._on_canvas_resize)
        self.canvas.bind("<ButtonPress-1>", self._press)
        self.canvas.bind("<B1-Motion>", self._motion)
        self.canvas.bind("<ButtonRelease-1>", self._release)
        self.canvas.bind("<Motion>", self._hover)
        self.canvas.bind("<MouseWheel>", self._on_wheel)
        for b in ("2", "3"):            # middle or right button drags the view
            self.canvas.bind(f"<ButtonPress-{b}>", self._pan_start)
            self.canvas.bind(f"<B{b}-Motion>", self._pan_move)
            self.canvas.bind(f"<ButtonRelease-{b}>", self._pan_end)

        self._draw_empty()
        for w in (self.root, self.canvas, self.listbox):
            ui.register_drop(w, self.on_drop)

    def _draw_empty(self):
        self.canvas.delete("all")
        w = max(self.canvas.winfo_width(), 400)
        h = max(self.canvas.winfo_height(), 300)
        self.canvas.create_text(w / 2, h / 2 - 26, text="✂", fill=ACCENT, font=(FONT, 34))
        self.canvas.create_text(w / 2, h / 2 + 18, text="Open a folder of images",
                                fill=TEXT, font=(FONT_SEMI, 13, SEMI_WEIGHT))
        hint = "or drop a folder / image here" if ui.DND_AVAILABLE else "Use “Open folder” above"
        self.canvas.create_text(w / 2, h / 2 + 42, text=hint, fill=TEXT_3, font=(FONT, 9))
        self.canvas.create_text(w / 2, h / 2 + 76,
                                text="← →  previous / next     Enter  save & next     "
                                     "Ctrl+S  save this one     Esc  reset box",
                                fill=TEXT_3, font=(FONT, 8))
        self.canvas.create_text(w / 2, h / 2 + 94,
                                text="Scroll  zoom     Right-drag  pan     + / −  zoom     Ctrl+0  fit",
                                fill=TEXT_3, font=(FONT, 8))
        if hasattr(self, "zoom_label"):
            self.zoom_label.config(text="—")

    # ------------------------------------------------------------------
    # Files
    # ------------------------------------------------------------------
    def on_drop(self, paths):
        path = os.path.abspath(paths[0])
        if os.path.isdir(path):
            self._load_folder(path)
        elif path.lower().endswith(SUPPORTED) and os.path.isfile(path):
            self._load_folder(os.path.dirname(path), select=path)

    def select_folder(self):
        start = settings.get("cropper", "last_folder", "")
        folder = filedialog.askdirectory(parent=self.window, title="Select image folder",
                                         initialdir=start if os.path.isdir(start) else None)
        if folder:
            self._load_folder(folder)

    def _load_folder(self, folder, select=None):
        self._cancel_batch()
        folder = os.path.abspath(folder)
        self.folder = folder
        self.output_folder = os.path.join(folder, "Cropped")
        out_n = os.path.normcase(self.output_folder)
        self.files = []
        self.done = set()
        for current, dirs, names in os.walk(folder):
            dirs.sort(key=str.casefold)
            if os.path.normcase(os.path.abspath(current)).startswith(out_n + os.sep) or \
                    os.path.normcase(os.path.abspath(current)) == out_n:
                dirs[:] = []
                continue
            for name in sorted(names, key=str.casefold):
                if name.lower().endswith(SUPPORTED):
                    self.files.append(os.path.join(current, name))
        settings.set_many("cropper", last_folder=folder)
        self._update_output_label()
        self.listbox.delete(0, tk.END)
        for i, path in enumerate(self.files):
            self.listbox.insert(tk.END, "  " + os.path.relpath(path, folder))
            if os.path.exists(self._destination(path)):
                self.done.add(i)
                self._paint_item(i)
        self._update_count()
        if not self.files:
            self.index = -1
            self.original = None
            self._draw_empty()
            self.info.config(text="No supported images in this folder.", fg=WARNING)
            return
        self.index = self.files.index(select) if select in self.files else 0
        self._select_current()

    def select_output(self):
        folder = filedialog.askdirectory(parent=self.window, title="Choose where crops are saved")
        if folder:
            self.output_folder = folder
            self._update_output_label()

    def _update_output_label(self):
        out = self.output_folder or "—"
        if len(out) > 60:
            out = "…" + out[-58:]
        self.output_label.config(text=f"Output: {out}")

    def _update_count(self):
        total = len(self.files)
        self.count_label.config(text=f"{len(self.done)}/{total} cropped" if total else "")

    def _paint_item(self, i):
        name = os.path.relpath(self.files[i], self.folder)
        self.listbox.delete(i)
        self.listbox.insert(i, ("✓ " if i in self.done else "  ") + name)
        self.listbox.itemconfigure(i, foreground=SUCCESS if i in self.done else TEXT)

    def _on_select(self, _event=None):
        sel = self.listbox.curselection()
        if sel and sel[0] != self.index:
            self.index = sel[0]
            self._show_current()

    def previous_image(self):
        if self.files and self.index > 0:
            self.index -= 1
            self._select_current()

    def next_image(self):
        if self.files and self.index < len(self.files) - 1:
            self.index += 1
            self._select_current()

    def _select_current(self):
        self.listbox.selection_clear(0, tk.END)
        self.listbox.selection_set(self.index)
        self.listbox.activate(self.index)
        self.listbox.see(self.index)
        self._show_current()

    def _show_current(self):
        if not (0 <= self.index < len(self.files)):
            return
        path = self.files[self.index]
        try:
            with Image.open(path) as im:
                img = ImageOps.exif_transpose(im)
                img.load()
            self.original = img
            self.source = img if img.mode in ("RGB", "RGBA", "L") else img.convert("RGBA")
        except Exception as exc:
            self.original = None
            self._draw_empty()
            self.info.config(text=f"Could not open {os.path.basename(path)}: {exc}", fg=DANGER)
            return
        self.crop = None
        self._render(reset=True)

    # ------------------------------------------------------------------
    # Drawing
    # ------------------------------------------------------------------
    def _on_canvas_resize(self, _event=None):
        if self._resize_job:
            self.root.after_cancel(self._resize_job)
        self._resize_job = self.root.after(60, lambda: self._render(reset=False))

    def _render(self, reset=False):
        self._resize_job = None
        if self.original is None:
            self._draw_empty()
            return
        cw = max(self.canvas.winfo_width(), 100)
        ch = max(self.canvas.winfo_height(), 100)
        iw, ih = self.original.size
        # "Fit" fills the canvas, so small images are shown big too.
        self.fit = min((cw - 32) / iw, (ch - 32) / ih)
        if reset or self.view is None:
            self.fit_mode = True
            self.view = (iw / 2, ih / 2)
        if self.fit_mode:
            self.scale = self.fit
            self.view = (iw / 2, ih / 2)
        s = self.scale
        self._clamp_view(cw, ch)
        vx, vy = self.view
        self.ox, self.oy = cw / 2 - vx * s, ch / 2 - vy * s

        # Only the part of the image that is on screen is resized and drawn,
        # so zooming stays fast even on very large photos.
        bx0 = max(0, int(math.floor(-self.ox / s)))
        by0 = max(0, int(math.floor(-self.oy / s)))
        bx1 = min(iw, int(math.ceil((cw - self.ox) / s)))
        by1 = min(ih, int(math.ceil((ch - self.oy) / s)))
        if bx1 <= bx0 or by1 <= by0:
            bx0, by0, bx1, by1 = 0, 0, iw, ih
        pw = max(1, int(round((bx1 - bx0) * s)))
        ph = max(1, int(round((by1 - by0) * s)))
        if s >= 2:
            resample = Image.Resampling.NEAREST      # crisp pixels for exact cropping
        elif s < 1:
            resample = Image.Resampling.BILINEAR
        else:
            resample = Image.Resampling.LANCZOS
        region = self.source.crop((bx0, by0, bx1, by1))
        self.preview = region.resize((pw, ph), resample, reducing_gap=2.0 if s < 1 else None)
        self.pv = (int(round(self.ox + bx0 * s)), int(round(self.oy + by0 * s)))
        self.photo_bright = ImageTk.PhotoImage(self.preview)
        self.photo_dark = ImageTk.PhotoImage(
            ImageEnhance.Brightness(self.preview.convert("RGB")).enhance(0.32))
        self.canvas.delete("all")
        self.canvas.create_image(*self.pv, anchor="nw", image=self.photo_bright, tags="base")
        self.zoom_label.config(text=f"{round(s * 100)}%")
        if reset and self.ratio_var.get() != "free":
            self._default_box()
        self._draw_crop()

    # ------------------------------------------------------------------
    # Zoom & pan
    # ------------------------------------------------------------------
    def _clamp_view(self, cw, ch):
        """Keep the image on screen: centred when smaller than the canvas,
        otherwise no empty gap beyond its edges."""
        iw, ih = self.original.size
        s = self.scale
        vx, vy = self.view
        half_w, half_h = cw / 2 / s, ch / 2 / s
        vx = iw / 2 if iw * s <= cw else min(max(vx, half_w), iw - half_w)
        vy = ih / 2 if ih * s <= ch else min(max(vy, half_h), ih - half_h)
        self.view = (vx, vy)

    def _zoom_limits(self):
        low = min(self.fit, 1.0)
        return low, max(MAX_ZOOM, self.fit * 10)

    def zoom_to(self, scale, anchor=None):
        """Zoom to `scale` (canvas px per image px), keeping the image point
        under `anchor` (canvas x, y) in place."""
        if self.original is None:
            return
        low, high = self._zoom_limits()
        scale = min(max(scale, low), high)
        cw = max(self.canvas.winfo_width(), 100)
        ch = max(self.canvas.winfo_height(), 100)
        if anchor is not None:
            ax, ay = anchor
            ix, iy = (ax - self.ox) / self.scale, (ay - self.oy) / self.scale
            self.view = (ix + (cw / 2 - ax) / scale, iy + (ch / 2 - ay) / scale)
        self.scale = scale
        self.fit_mode = abs(scale - self.fit) < 1e-9
        if self.view is None:
            iw, ih = self.original.size
            self.view = (iw / 2, ih / 2)
        # Update the mapping now, so fast wheel turns before the next redraw
        # still zoom around the right point.
        self._clamp_view(cw, ch)
        self.ox, self.oy = cw / 2 - self.view[0] * scale, ch / 2 - self.view[1] * scale
        self._schedule_render()

    def _schedule_render(self):
        if self._zoom_job is None:
            self._zoom_job = self.root.after_idle(self._zoom_render)

    def _zoom_render(self):
        self._zoom_job = None
        self._render(reset=False)

    def zoom_in(self, anchor=None):
        self.zoom_to(self.scale * ZOOM_STEP, anchor)

    def zoom_out(self, anchor=None):
        self.zoom_to(self.scale / ZOOM_STEP, anchor)

    def zoom_fit(self):
        if self.original is not None:
            self.fit_mode = True
            self._render(reset=False)

    def zoom_actual(self):
        self.zoom_to(1.0)

    def _on_wheel(self, event):
        if self.original is None:
            return "break"
        anchor = (event.x, event.y)
        if event.delta > 0:
            self.zoom_in(anchor)
        elif event.delta < 0:
            self.zoom_out(anchor)
        return "break"

    def _pan_start(self, event):
        if self.original is None:
            return
        self.pan = (event.x, event.y, self.view)
        self.canvas.configure(cursor="fleur")

    def _pan_move(self, event):
        if not self.pan or self.original is None:
            return
        x0, y0, (vx, vy) = self.pan
        self.view = (vx - (event.x - x0) / self.scale, vy - (event.y - y0) / self.scale)
        self.fit_mode = False
        self._schedule_render()

    def _pan_end(self, _event):
        self.pan = None
        self.canvas.configure(cursor="crosshair")

    def _ratio(self):
        value = self.ratio_var.get()
        if value == "free" or self.original is None:
            return None
        if value == "original":
            return self.original.width / self.original.height
        a, b = value.split(":")
        return int(a) / int(b)

    def _default_box(self):
        """A centred box that fills 80% of the image at the chosen ratio."""
        iw, ih = self.original.size
        r = self._ratio()
        w, h = iw * 0.8, ih * 0.8
        if r:
            if w / h > r:
                w = h * r
            else:
                h = w / r
        x1, y1 = (iw - w) / 2, (ih - h) / 2
        self.crop = (x1, y1, x1 + w, y1 + h)

    def _to_canvas(self, x, y):
        return self.ox + x * self.scale, self.oy + y * self.scale

    def _to_image(self, cx, cy):
        iw, ih = self.original.size
        x = (cx - self.ox) / self.scale
        y = (cy - self.oy) / self.scale
        return min(max(x, 0), iw), min(max(y, 0), ih)

    def _draw_crop(self):
        self.canvas.delete("crop")
        if self.original is None:
            return
        name = os.path.basename(self.files[self.index]) if self.files else ""
        iw, ih = self.original.size
        if not self.crop:
            self.canvas.itemconfigure("base", image=self.photo_bright)
            self.info.config(text=f"{self.index + 1}/{len(self.files)}   {name}   {iw}×{ih}"
                                  "   ·   drag to select", fg=TEXT_2)
            return
        self.canvas.itemconfigure("base", image=self.photo_dark)
        x1, y1, x2, y2 = self.crop
        cx1, cy1 = self._to_canvas(x1, y1)
        cx2, cy2 = self._to_canvas(x2, y2)
        # bright, un-dimmed region inside the box (only the part that is on screen)
        pvx, pvy = self.pv
        pw, ph = self.preview.size
        px1 = max(int(round(cx1 - pvx)), 0)
        py1 = max(int(round(cy1 - pvy)), 0)
        px2 = min(int(round(cx2 - pvx)), pw)
        py2 = min(int(round(cy2 - pvy)), ph)
        if px2 > px1 and py2 > py1:
            self.photo_crop = ImageTk.PhotoImage(self.preview.crop((px1, py1, px2, py2)))
            self.canvas.create_image(pvx + px1, pvy + py1, anchor="nw",
                                     image=self.photo_crop, tags="crop")
        # rule-of-thirds guides
        for k in (1, 2):
            gx = cx1 + (cx2 - cx1) * k / 3
            gy = cy1 + (cy2 - cy1) * k / 3
            self.canvas.create_line(gx, cy1, gx, cy2, fill="#FFFFFF", stipple="gray50", tags="crop")
            self.canvas.create_line(cx1, gy, cx2, gy, fill="#FFFFFF", stipple="gray50", tags="crop")
        self.canvas.create_rectangle(cx1, cy1, cx2, cy2, outline=ACCENT, width=2, tags="crop")
        for hx, hy in self._handle_points(cx1, cy1, cx2, cy2).values():
            self.canvas.create_rectangle(hx - HANDLE, hy - HANDLE, hx + HANDLE, hy + HANDLE,
                                         fill="#FFFFFF", outline=ACCENT, width=1, tags="crop")
        w, h = int(round(x2 - x1)), int(round(y2 - y1))
        label = f" {w} × {h} "
        ty = cy1 - 12 if cy1 > 22 else max(cy1, 0) + 14
        self.canvas.create_rectangle(cx1, ty - 9, cx1 + len(label) * 7 + 4, ty + 9,
                                     fill=ACCENT, outline="", tags="crop")
        self.canvas.create_text(cx1 + 4, ty, anchor="w", text=label, fill=ON_ACCENT,
                                font=(FONT_MONO, 9, "bold"), tags="crop")
        self.info.config(text=f"{self.index + 1}/{len(self.files)}   {name}   ·   crop {w}×{h}",
                         fg=TEXT)

    @staticmethod
    def _handle_points(x1, y1, x2, y2):
        mx, my = (x1 + x2) / 2, (y1 + y2) / 2
        return {"nw": (x1, y1), "n": (mx, y1), "ne": (x2, y1), "e": (x2, my),
                "se": (x2, y2), "s": (mx, y2), "sw": (x1, y2), "w": (x1, my)}

    def _hit_test(self, cx, cy):
        if not self.crop:
            return None
        x1, y1 = self._to_canvas(*self.crop[:2])
        x2, y2 = self._to_canvas(*self.crop[2:])
        for name, (hx, hy) in self._handle_points(x1, y1, x2, y2).items():
            if abs(cx - hx) <= HIT and abs(cy - hy) <= HIT:
                return name
        near_x1, near_x2 = abs(cx - x1) <= HIT / 2, abs(cx - x2) <= HIT / 2
        near_y1, near_y2 = abs(cy - y1) <= HIT / 2, abs(cy - y2) <= HIT / 2
        inside_x, inside_y = x1 < cx < x2, y1 < cy < y2
        if near_y1 and inside_x:
            return "n"
        if near_y2 and inside_x:
            return "s"
        if near_x1 and inside_y:
            return "w"
        if near_x2 and inside_y:
            return "e"
        if inside_x and inside_y:
            return "move"
        return None

    # ------------------------------------------------------------------
    # Mouse
    # ------------------------------------------------------------------
    def _hover(self, event):
        if self.original is None or self.drag:
            return
        part = self._hit_test(event.x, event.y)
        cursor = CURSORS.get(part, "crosshair")
        try:
            self.canvas.configure(cursor=cursor)
        except tk.TclError:
            self.canvas.configure(cursor="crosshair")

    def _press(self, event):
        if self.original is None:
            return
        part = self._hit_test(event.x, event.y)
        x, y = self._to_image(event.x, event.y)
        if part:
            self.drag = {"mode": part, "start": (x, y), "box": self.crop}
        else:
            iw, ih = self.original.size
            if not (self.ox <= event.x <= self.ox + iw * self.scale and
                    self.oy <= event.y <= self.oy + ih * self.scale):
                return
            self.drag = {"mode": "new", "start": (x, y), "box": None}
            self.crop = None
            self._draw_crop()

    def _motion(self, event):
        if not self.drag or self.original is None:
            return
        x, y = self._to_image(event.x, event.y)
        mode = self.drag["mode"]
        if mode == "new":
            ax, ay = self.drag["start"]
            self.crop = self._ratio_box(ax, ay, x, y)
        elif mode == "move":
            self.crop = self._moved(x, y)
        else:
            self.crop = self._resized(mode, x, y)
        self._draw_crop()

    def _release(self, _event):
        if not self.drag:
            return
        self.drag = None
        if self.crop:
            x1, y1, x2, y2 = self.crop
            if x2 - x1 < MIN_SIZE or y2 - y1 < MIN_SIZE:
                self.crop = None
        self._draw_crop()

    # ------------------------------------------------------------------
    # Geometry
    # ------------------------------------------------------------------
    def _ratio_box(self, ax, ay, px, py):
        """Box anchored at (ax, ay) towards (px, py), respecting the ratio and image bounds."""
        iw, ih = self.original.size
        r = self._ratio()
        dx, dy = px - ax, py - ay
        sx, sy = (1 if dx >= 0 else -1), (1 if dy >= 0 else -1)
        w, h = abs(dx), abs(dy)
        if r:
            if h == 0 or w / max(h, 1e-6) > r:
                h = w / r
            else:
                w = h * r
            max_w = (iw - ax) if sx > 0 else ax
            max_h = (ih - ay) if sy > 0 else ay
            if w > max_w:
                w, h = max_w, max_w / r
            if h > max_h:
                h, w = max_h, max_h * r
        x2, y2 = ax + sx * w, ay + sy * h
        return (min(ax, x2), min(ay, y2), max(ax, x2), max(ay, y2))

    def _moved(self, x, y):
        iw, ih = self.original.size
        sx, sy = self.drag["start"]
        x1, y1, x2, y2 = self.drag["box"]
        w, h = x2 - x1, y2 - y1
        nx = min(max(x1 + x - sx, 0), iw - w)
        ny = min(max(y1 + y - sy, 0), ih - h)
        return (nx, ny, nx + w, ny + h)

    def _resized(self, handle, x, y):
        x1, y1, x2, y2 = self.drag["box"]
        r = self._ratio()
        if r is None:
            if "w" in handle:
                x1 = x
            if "e" in handle:
                x2 = x
            if "n" in handle:
                y1 = y
            if "s" in handle:
                y2 = y
            return (min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
        # Fixed ratio: keep the opposite corner still.
        ax = x2 if "w" in handle else x1
        ay = y2 if "n" in handle else y1
        if handle in ("n", "s"):
            x = ax + abs(y - ay) * r
        elif handle in ("e", "w"):
            y = ay + abs(x - ax) / r
        return self._ratio_box(ax, ay, x, y)

    def _on_ratio(self, value):
        settings.set_many("cropper", ratio=value)
        if self.original is None:
            return
        r = self._ratio()
        if r is None:
            return
        if not self.crop:
            self._default_box()
        else:
            iw, ih = self.original.size
            x1, y1, x2, y2 = self.crop
            cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
            w, h = x2 - x1, y2 - y1
            if w / h > r:
                w = h * r
            else:
                h = w / r
            nx = min(max(cx - w / 2, 0), iw - w)
            ny = min(max(cy - h / 2, 0), ih - h)
            self.crop = (nx, ny, nx + w, ny + h)
        self._draw_crop()

    def clear_all(self):
        """CLEAR: stop "Save all", forget the folder, the list, the image and the crop box."""
        self._cancel_batch()
        if self._resize_job:
            self.root.after_cancel(self._resize_job)
            self._resize_job = None
        if self._zoom_job:
            self.root.after_cancel(self._zoom_job)
            self._zoom_job = None
        self.folder = self.output_folder = ""
        self.files, self.done, self.index = [], set(), -1
        self.original = self.source = self.preview = None
        self.crop = self.drag = self.pan = self.view = None
        self.fit_mode = True
        self.listbox.delete(0, tk.END)
        self._update_count()
        self._update_output_label()
        self._draw_empty()
        self.canvas.configure(cursor="crosshair")
        self.info.config(text="Cleared. Open a folder of images to begin.", fg=TEXT_2)

    def clear_crop(self):
        self.crop = None
        self.drag = None
        self._draw_crop()

    # ------------------------------------------------------------------
    # Saving
    # ------------------------------------------------------------------
    def _destination(self, source):
        relative = os.path.relpath(source, self.folder)
        return os.path.join(self.output_folder or os.path.join(self.folder, "Cropped"), relative)

    def save_crop(self, quiet_success=False):
        if self.original is None or not self.files:
            self.info.config(text="Open a folder of images first.", fg=WARNING)
            return False
        if not self.crop:
            self.info.config(text="Drag on the image to choose the crop area first.", fg=WARNING)
            return False
        source = self.files[self.index]
        destination = self._destination(source)
        if os.path.exists(destination) and self.index not in self.done:
            if not messagebox.askyesno("Replace file?",
                                       f"{destination}\n\nalready exists. Replace it?",
                                       parent=self.window):
                return False
        try:
            box = tuple(int(round(v)) for v in self.crop)
            _write_crop(self.original, box, destination)
        except Exception as exc:
            messagebox.showerror("Save failed", f"Could not save the crop:\n{exc}", parent=self.window)
            return False
        self.done.add(self.index)
        self._paint_item(self.index)
        self.listbox.selection_set(self.index)
        self._update_count()
        self.info.config(text=f"✓ Saved {os.path.basename(destination)}  "
                              f"({box[2] - box[0]}×{box[3] - box[1]})", fg=SUCCESS)
        return True

    def save_and_next(self):
        if self.save_crop():
            if self.index < len(self.files) - 1:
                keep = self.crop if self.ratio_var.get() != "free" else None
                self.root.after(350, lambda: self._advance(keep))
            else:
                self.info.config(text="✓ Saved. That was the last image in the folder.", fg=SUCCESS)

    def _advance(self, _keep):
        self.next_image()

    # ------------------------------------------------------------------
    # Save all: apply the current crop box to every image
    # ------------------------------------------------------------------
    def save_all(self):
        if self.batch:                      # the button reads "Stop" while saving
            self.batch["stop"] = True
            self.info.config(text="Stopping…", fg=WARNING)
            return
        if self.original is None or not self.files:
            self.info.config(text="Open a folder of images first.", fg=WARNING)
            return
        if not self.crop:
            self.info.config(text="Draw the crop box first. Save all uses it on every image.",
                             fg=WARNING)
            return
        total = len(self.files)
        targets = list(range(total))
        already = [i for i in targets if i in self.done]
        if already:
            answer = messagebox.askyesnocancel(
                "Save all",
                f"Apply this crop to all {total} images?\n\n"
                f"{len(already)} of them are already cropped.\n"
                "Yes = crop those again too\nNo = skip them",
                parent=self.window)
            if answer is None:
                return
            if answer is False:
                targets = [i for i in targets if i not in self.done]
        elif not messagebox.askyesno("Save all", f"Apply this crop to all {total} images?",
                                     parent=self.window):
            return
        if not targets:
            self.info.config(text="All images are already cropped.", fg=SUCCESS)
            return

        # The box is stored relative to the image size, so it lands on the same
        # area of photos that have a different resolution.
        iw, ih = self.original.size
        x1, y1, x2, y2 = self.crop
        rel = (x1 / iw, y1 / ih, x2 / iw, y2 / ih)
        ratio_key = self.ratio_var.get()
        jobs = [(i, self.files[i], self._destination(self.files[i])) for i in targets]
        self.batch = {"stop": False, "events": queue.Queue(), "total": len(jobs),
                      "saved": 0, "failed": []}
        self.save_all_btn.configure(text="■  Stop")
        self.info.config(text=f"Saving all… 0/{len(jobs)}", fg=TEXT_2)
        threading.Thread(target=self._batch_worker, args=(self.batch, jobs, rel, ratio_key),
                         daemon=True).start()
        self._poll_batch(self.batch)

    @staticmethod
    def _batch_worker(batch, jobs, rel, ratio_key):
        for i, source, destination in jobs:
            if batch["stop"]:
                break
            try:
                with Image.open(source) as im:
                    img = ImageOps.exif_transpose(im)
                    img.load()
                box = _relative_box(img.size, rel, ratio_key)
                _write_crop(img, box, destination)
                batch["events"].put(("ok", i))
            except Exception as exc:
                batch["events"].put(("err", i, f"{os.path.basename(source)}: {exc}"))
        batch["events"].put(("end",))

    def _poll_batch(self, batch):
        if batch is not self.batch:         # cancelled by CLEAR / another folder
            return
        finished = False
        try:
            while True:
                event = batch["events"].get_nowait()
                if event[0] == "ok":
                    batch["saved"] += 1
                    self.done.add(event[1])
                    self._paint_item(event[1])
                    if event[1] == self.index:
                        self.listbox.selection_set(self.index)
                elif event[0] == "err":
                    batch["failed"].append(event[2])
                else:
                    finished = True
        except queue.Empty:
            pass
        processed = batch["saved"] + len(batch["failed"])
        if not finished:
            if not batch["stop"]:
                self.info.config(text=f"Saving all… {processed}/{batch['total']}", fg=TEXT_2)
            self.root.after(80, lambda: self._poll_batch(batch))
            return
        self.batch = None
        self.save_all_btn.configure(text="💾  Save all")
        if 0 <= self.index < len(self.files):
            self.listbox.selection_set(self.index)
        self._update_count()
        if batch["stop"]:
            self.info.config(text=f"Stopped. {batch['saved']} images were saved.", fg=WARNING)
        elif batch["failed"]:
            self.info.config(text=f"Saved {batch['saved']} images, {len(batch['failed'])} failed.",
                             fg=WARNING)
            messagebox.showwarning("Save all", "These images could not be saved:\n\n" +
                                   "\n".join(batch["failed"][:15]) +
                                   ("\n…" if len(batch["failed"]) > 15 else ""), parent=self.window)
        else:
            self.info.config(text=f"✓ Saved all {batch['saved']} images.", fg=SUCCESS)

    def _cancel_batch(self):
        if self.batch:
            self.batch["stop"] = True
            self.batch = None
            self.save_all_btn.configure(text="💾  Save all")


def _relative_box(size, rel, ratio_key):
    """Crop box for an image of `size`, from a box given as fractions of the
    width/height. A fixed aspect ratio is kept (centred on the same spot)."""
    iw, ih = size
    x1, y1, x2, y2 = rel[0] * iw, rel[1] * ih, rel[2] * iw, rel[3] * ih
    if ratio_key != "free":
        if ratio_key == "original":
            r = iw / ih
        else:
            a, b = ratio_key.split(":")
            r = int(a) / int(b)
        cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
        w, h = x2 - x1, y2 - y1
        if w / max(h, 1e-6) > r:
            w = h * r
        else:
            h = w / r
        if w > iw:
            w, h = iw, iw / r
        if h > ih:
            h, w = ih, ih * r
        x1 = min(max(cx - w / 2, 0), iw - w)
        y1 = min(max(cy - h / 2, 0), ih - h)
        x2, y2 = x1 + w, y1 + h
    box = (int(round(max(0, x1))), int(round(max(0, y1))),
           int(round(min(iw, x2))), int(round(min(ih, y2))))
    if box[2] - box[0] < 1 or box[3] - box[1] < 1:
        raise ValueError("crop area is empty for this image")
    return box


def _write_crop(image, box, destination):
    """Crop `image` to `box` and save it at `destination` in good quality."""
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    cropped = image.crop(box)
    ext = os.path.splitext(destination)[1].lower()
    options = {}
    if ext in (".jpg", ".jpeg"):
        if cropped.mode not in ("RGB", "L"):
            cropped = cropped.convert("RGB")
        options = {"quality": 95, "subsampling": 0, "optimize": True}
    elif ext == ".webp":
        options = {"quality": 95}
    elif ext == ".png" and cropped.mode == "P":
        cropped = cropped.convert("RGBA")
    cropped.save(destination, **options)


if __name__ == "__main__":
    root = tk.Tk()
    root.title("MAKFAST - Manual Image Cropper")
    root.geometry("1180x760")
    root.configure(bg=BG)
    ui.setup_styles(root)
    frame = tk.Frame(root, bg=BG)
    frame.pack(fill="both", expand=True)
    tool = ManualImageCropper(frame)
    for seq, fn in tool.shortcuts():
        root.bind(seq, fn)
    root.mainloop()
