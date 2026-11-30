"""MAKFAST PDF Tools: merge, rotate, reorder, delete and split PDF pages."""
import io
import itertools
import math
import os
import zipfile
import tkinter as tk
from tkinter import filedialog, messagebox

try:
    import pymupdf as fitz
except ImportError:  # older PyMuPDF
    import fitz
from PIL import Image, ImageTk
from pypdf import PdfReader, PdfWriter

import settings
import ui
from theme import (
    BG, SURFACE, SURFACE_2, INPUT_BG, BORDER, BORDER_STRONG, ACCENT, ACCENT_SOFT,
    TEXT, TEXT_2, TEXT_3, SUCCESS, WARNING, DANGER, INFO, FONT, FONT_SEMI, SEMI_WEIGHT,
    SOURCE_COLORS,
)

THUMB_W, THUMB_H = 128, 166
TILE_W = THUMB_W + 22
_uid = itertools.count(1)


class Page:
    __slots__ = ("uid", "src", "index", "rot")

    def __init__(self, src, index, rot=0):
        self.uid = next(_uid)
        self.src = src        # index into PDFTools.sources
        self.index = index    # page number inside that source (0-based)
        self.rot = rot        # extra clockwise rotation: 0 / 90 / 180 / 270


class PDFTools:
    def __init__(self, parent):
        self.root = parent
        self.window = parent.winfo_toplevel()
        self.sources = []        # dicts: path, name, reader, doc
        self.pages = []          # current page order
        self.registry = {}       # uid -> Page (kept so undo can bring pages back)
        self.selected = set()    # uids
        self.tiles = {}          # uid -> tile widgets
        self.base_thumbs = {}    # (src, index) -> PIL image
        self.undo_stack = []
        self.pending = []        # uids waiting for a tile/thumbnail
        self._render_job = None
        self._last_click = None
        self._columns = 0

        self.split_var = tk.StringVar(value=str(settings.get("pdf", "pages_per_file", 2)))
        self.split_target = tk.StringVar(value=settings.get("pdf", "split_target", "zip"))
        self.split_var.trace_add("write", lambda *_: self._save_settings())
        self.split_target.trace_add("write", lambda *_: self._save_settings())
        self.info_var = tk.StringVar(value="No PDF open")
        self._build_ui()

    def _save_settings(self):
        try:
            n = max(1, int(self.split_var.get()))
        except ValueError:
            n = 2
        settings.set_many("pdf", pages_per_file=n, split_target=self.split_target.get())

    def shortcuts(self):
        def guard(fn):
            def run(_e):
                if not ui.focus_is_text_input(self.root):
                    fn()
                    return "break"
            return run
        return [
            ("<Control-o>", lambda _e: self.open_pdfs()),
            ("<Control-O>", lambda _e: self.open_pdfs()),
            ("<Control-a>", guard(self.select_all)),
            ("<Control-A>", guard(self.select_all)),
            ("<Control-z>", guard(self.undo)),
            ("<Control-Z>", guard(self.undo)),
            ("<Delete>", guard(self.delete_selected)),
            ("<Control-s>", lambda _e: self.save_single()),
            ("<Control-S>", lambda _e: self.save_single()),
            ("<Escape>", guard(self.select_none)),
        ]

    # ------------------------------------------------------------------
    # UI
    # ------------------------------------------------------------------
    def _build_ui(self):
        head = ui.page_header(self.root, "PDF Tools",
                              "Merge, rotate, reorder, delete and split pages", "📄",
                              tag="// MODULE 02")
        bar = tk.Frame(head, bg=BG)
        bar.place(relx=1.0, x=-28, rely=0.55, anchor="e")
        ui.Button(bar, "📂  Open PDF", self.open_pdfs, kind="primary").pack(side="left", padx=(0, 6))
        ui.Button(bar, "＋  Add PDF (merge)", self.add_pdfs).pack(side="left", padx=(0, 6))
        ui.Button(bar, "✕  Clear", self.clear_button, kind="danger").pack(side="left")

        body = tk.Frame(self.root, bg=BG)
        body.pack(fill="both", expand=True, padx=28, pady=(0, 22))

        # ---------------- right: actions ----------------
        side = ui.card(body, padx=16, pady=14)
        side.pack(side="right", fill="y", padx=(14, 0))
        side.configure(width=290)
        side.pack_propagate(False)

        ui.label(side, "", 10, TEXT_2, textvariable=self.info_var, justify="left",
                 wraplength=250).pack(anchor="w")
        self.files_box = tk.Frame(side, bg=SURFACE)
        self.files_box.pack(fill="x", pady=(6, 0))

        ui.divider(side, pady=10)
        ui.section(side, "Selected pages").pack(anchor="w", pady=(0, 6))
        grid = tk.Frame(side, bg=SURFACE)
        grid.pack(fill="x")
        actions = [
            ("Rotate left 90°", lambda: self.rotate(-90)),
            ("Rotate right 90°", lambda: self.rotate(90)),
            ("←  Move earlier", lambda: self.move(-1)),
            ("Move later  →", lambda: self.move(1)),
            ("«  To start", lambda: self.move_to_edge(True)),
            ("To end  »", lambda: self.move_to_edge(False)),
        ]
        for i, (text, cmd) in enumerate(actions):
            ui.Button(grid, text, cmd, small=True).grid(row=i // 2, column=i % 2, sticky="ew",
                                                         padx=(0 if i % 2 == 0 else 3, 0), pady=2)
        grid.grid_columnconfigure(0, weight=1, uniform="a")
        grid.grid_columnconfigure(1, weight=1, uniform="a")
        ui.Button(side, "🗑  Delete selected", self.delete_selected, kind="danger",
                  small=True).pack(fill="x", pady=(4, 0))

        row = tk.Frame(side, bg=SURFACE)
        row.pack(fill="x", pady=(8, 0))
        for text, cmd in (("Select all", self.select_all), ("None", self.select_none),
                          ("Reverse", self.reverse), ("Undo", self.undo)):
            ui.Button(row, text, cmd, kind="ghost", small=True).pack(side="left", expand=True, fill="x")
        ui.label(side, "Click: select  ·  Shift+click: range\n"
                       "Double-click: preview  ·  Del: delete\n"
                       "Ctrl+Z: undo  ·  Ctrl+A: select all",
                 8, TEXT_3, justify="left").pack(anchor="w", pady=(6, 0))

        ui.divider(side, pady=10)
        ui.section(side, "Save as one PDF").pack(anchor="w", pady=(0, 6))
        ui.Button(side, "💾  Save PDF", self.save_single, kind="primary").pack(fill="x")

        ui.section(side, "Split into parts").pack(anchor="w", pady=(14, 6))
        srow = tk.Frame(side, bg=SURFACE)
        srow.pack(fill="x")
        ui.label(srow, "Pages per file", 9, TEXT_2).pack(side="left")
        ui.entry(srow, self.split_var, width=6, justify="center").pack(side="right", ipady=4)
        ui.Segmented(side, self.split_target, [("zip", "One ZIP file"), ("folder", "Folder")]).pack(
            fill="x", pady=(8, 6))
        ui.Button(side, "✂  Split PDF", self.split).pack(fill="x")

        self.status = ui.label(side, "", 9, TEXT_2, wraplength=250, justify="left")
        self.status.pack(side="bottom", anchor="w")

        # ---------------- left: page grid ----------------
        main = ui.card(body, padx=0, pady=0, bg=BG)
        main.pack(side="left", fill="both", expand=True)
        self.area = ui.ScrollArea(main, bg=BG)
        self.area.pack(fill="both", expand=True)
        self.grid = self.area.inner
        self.area.canvas.bind("<Configure>", self._on_resize, add="+")
        self.area.canvas.bind("<Button-1>", lambda _e: self.select_none(), add="+")

        self.empty = tk.Frame(main, bg=BG)
        tk.Label(self.empty, text="📄", bg=BG, fg=ACCENT, font=(FONT, 34)).pack()
        tk.Label(self.empty, text="Open a PDF to get started", bg=BG, fg=TEXT,
                 font=(FONT_SEMI, 13, SEMI_WEIGHT)).pack(pady=(4, 2))
        tk.Label(self.empty,
                 text=("Drop PDF files here, or use Open PDF.\n" if ui.DND_AVAILABLE else "") +
                 "Open several files at once to merge them.",
                 bg=BG, fg=TEXT_3, font=(FONT, 9), justify="center").pack()
        ui.Button(self.empty, "📂  Open PDF", self.open_pdfs, kind="primary").pack(pady=(14, 0))
        self.empty.place(relx=0.5, rely=0.45, anchor="center")

        for w in (self.root, main, self.area.canvas, self.empty):
            ui.register_drop(w, self.on_drop)

    def set_status(self, text, color=TEXT_2):
        self.status.config(text=text, fg=color)

    # ------------------------------------------------------------------
    # Loading
    # ------------------------------------------------------------------
    def on_drop(self, paths):
        pdfs = [p for p in paths if p.lower().endswith(".pdf") and os.path.isfile(p)]
        if not pdfs:
            self.set_status("Only PDF files can be dropped here.", WARNING)
            return
        self._load(pdfs, replace=not self.pages)

    def _ask_pdfs(self):
        start = settings.get("pdf", "last_dir", "")
        return filedialog.askopenfilenames(parent=self.window, title="Choose PDF files",
                                           initialdir=start if os.path.isdir(start) else None,
                                           filetypes=[("PDF files", "*.pdf")])

    def open_pdfs(self):
        paths = self._ask_pdfs()
        if paths:
            self._load(paths, replace=True)

    def add_pdfs(self):
        paths = self._ask_pdfs()
        if paths:
            self._load(paths, replace=not self.pages)

    def _load(self, paths, replace):
        opened = []
        for path in paths:
            try:
                doc = fitz.open(path)
                if doc.needs_pass:
                    doc.close()
                    messagebox.showerror("Password protected",
                                         f"{os.path.basename(path)} needs a password and was skipped.",
                                         parent=self.window)
                    continue
                if len(doc) == 0:
                    doc.close()
                    continue
                reader = PdfReader(path)
                opened.append({"path": os.path.abspath(path), "name": os.path.basename(path),
                               "reader": reader, "doc": doc})
            except Exception as exc:
                messagebox.showerror("Could not open PDF", f"{os.path.basename(path)}\n\n{exc}",
                                     parent=self.window)
        if not opened:
            return
        if replace:
            self.clear_all(quiet=True)
        else:
            self._push_undo()
        settings.set_many("pdf", last_dir=os.path.dirname(opened[0]["path"]))
        for src in opened:
            si = len(self.sources)
            self.sources.append(src)
            for i in range(len(src["doc"])):
                page = Page(si, i)
                self.registry[page.uid] = page
                self.pages.append(page)
                self.pending.append(page.uid)
        self.empty.place_forget()
        self._refresh_files()
        self._update_info()
        self.set_status(f"Loaded {sum(len(s['doc']) for s in opened)} pages.", SUCCESS)
        self._schedule_render()

    def _refresh_files(self):
        for child in self.files_box.winfo_children():
            child.destroy()
        for i, src in enumerate(self.sources):
            row = tk.Frame(self.files_box, bg=SURFACE)
            row.pack(fill="x", pady=1)
            tk.Frame(row, bg=SOURCE_COLORS[i % len(SOURCE_COLORS)], width=8, height=8).pack(
                side="left", padx=(0, 8))
            name = src["name"] if len(src["name"]) <= 30 else src["name"][:27] + "…"
            tk.Label(row, text=f"{name}  ({len(src['doc'])})", bg=SURFACE, fg=TEXT_2,
                     font=(FONT, 9)).pack(side="left")

    def _update_info(self):
        if not self.sources:
            self.info_var.set("No PDF open")
            return
        files = len(self.sources)
        self.info_var.set(f"{len(self.pages)} pages  ·  {len(self.selected)} selected  ·  "
                          f"{files} file{'s' if files != 1 else ''}")

    # ------------------------------------------------------------------
    # Thumbnails (built in small batches so the window never freezes)
    # ------------------------------------------------------------------
    def _schedule_render(self):
        if self._render_job is None and self.pending:
            self._render_job = self.root.after(1, self._render_batch)

    def _render_batch(self):
        self._render_job = None
        batch, self.pending = self.pending[:8], self.pending[8:]
        for uid in batch:
            page = self.registry.get(uid)
            if page is not None and uid not in self.tiles:
                self._make_tile(page)
        self._layout()
        if self.pending:
            done = len(self.tiles)
            self.set_status(f"Loading pages… {done}/{done + len(self.pending)}", TEXT_2)
            self._render_job = self.root.after(1, self._render_batch)
        else:
            self.set_status(f"{len(self.pages)} pages ready.", SUCCESS)

    def _base_thumb(self, page):
        key = (page.src, page.index)
        img = self.base_thumbs.get(key)
        if img is None:
            p = self.sources[page.src]["doc"][page.index]
            zoom = min(THUMB_W / max(p.rect.width, 1), THUMB_H / max(p.rect.height, 1)) * 1.5
            pix = p.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
            self.base_thumbs[key] = img
        return img

    def _thumb_photo(self, page):
        img = self._base_thumb(page)
        if page.rot:
            img = img.rotate(-page.rot, expand=True)
        img = img.copy()
        img.thumbnail((THUMB_W, THUMB_H), Image.Resampling.LANCZOS)
        return ImageTk.PhotoImage(img)

    def _make_tile(self, page):
        tile = tk.Frame(self.grid, bg=SURFACE, padx=6, pady=6, cursor="hand2",
                        highlightthickness=2, highlightbackground=SURFACE)
        holder = tk.Frame(tile, bg=INPUT_BG, width=THUMB_W, height=THUMB_H)
        holder.pack()
        holder.pack_propagate(False)
        try:
            photo = self._thumb_photo(page)
        except Exception:
            photo = None
        img = tk.Label(holder, image=photo, bg=INPUT_BG, text="" if photo else "?", fg=TEXT_3)
        img.pack(expand=True)
        foot = tk.Frame(tile, bg=SURFACE)
        foot.pack(fill="x", pady=(5, 0))
        num = tk.Label(foot, text="", bg=SURFACE, fg=TEXT, font=(FONT_SEMI, 9, SEMI_WEIGHT))
        num.pack(side="left")
        tag = tk.Label(foot, text="", bg=SURFACE, fg=TEXT_3, font=(FONT, 8))
        tag.pack(side="right")
        dot = tk.Frame(foot, bg=SOURCE_COLORS[page.src % len(SOURCE_COLORS)], width=6, height=6)
        dot.pack(side="right", padx=(0, 5))
        self.tiles[page.uid] = {"tile": tile, "img": img, "photo": photo, "num": num,
                                "tag": tag, "foot": foot}
        for w in (tile, holder, img, foot, num, tag, dot):
            w.bind("<Button-1>", lambda e, u=page.uid: self._on_click(u, e))
            w.bind("<Double-Button-1>", lambda _e, u=page.uid: self.preview(u))
        ui.bind_mousewheel(tile, self.area.canvas)

    def _refresh_tile(self, page, number):
        t = self.tiles.get(page.uid)
        if not t:
            return
        selected = page.uid in self.selected
        t["tile"].configure(highlightbackground=ACCENT if selected else SURFACE,
                            bg=ACCENT_SOFT if selected else SURFACE)
        for key in ("foot", "num", "tag"):
            t[key].configure(bg=ACCENT_SOFT if selected else SURFACE)
        t["num"].configure(text=f"{number}", fg=ACCENT if selected else TEXT)
        extra = f"  ↻{page.rot}°" if page.rot else ""
        t["tag"].configure(text=f"p{page.index + 1}{extra}")

    def _update_photo(self, page):
        t = self.tiles.get(page.uid)
        if t:
            t["photo"] = self._thumb_photo(page)
            t["img"].configure(image=t["photo"])

    def _on_resize(self, event):
        cols = max(1, (event.width - 8) // (TILE_W + 10))
        if cols != self._columns:
            self._columns = cols
            self._layout()

    def _layout(self):
        cols = self._columns or max(1, (self.area.canvas.winfo_width() - 8) // (TILE_W + 10))
        shown = set()
        n = 0
        for page in self.pages:
            t = self.tiles.get(page.uid)
            if t is None:
                continue
            t["tile"].grid(row=n // cols, column=n % cols, padx=5, pady=5, sticky="n")
            shown.add(page.uid)
            n += 1
        for number, page in enumerate(self.pages, start=1):
            self._refresh_tile(page, number)
        for uid, t in self.tiles.items():
            if uid not in shown:
                t["tile"].grid_remove()

    # ------------------------------------------------------------------
    # Selection
    # ------------------------------------------------------------------
    def _on_click(self, uid, event):
        order = [p.uid for p in self.pages]
        if uid not in order:
            return
        shift = bool(event.state & 0x0001)
        if shift and self._last_click in order:
            a, b = sorted((order.index(self._last_click), order.index(uid)))
            self.selected.update(order[a:b + 1])
        elif uid in self.selected:
            self.selected.discard(uid)
        else:
            self.selected.add(uid)
        self._last_click = uid
        self._repaint()

    def _repaint(self):
        for number, page in enumerate(self.pages, start=1):
            self._refresh_tile(page, number)
        self._update_info()

    def select_all(self):
        self.selected = {p.uid for p in self.pages}
        self._repaint()

    def select_none(self):
        if self.selected:
            self.selected.clear()
            self._repaint()

    def _need_selection(self):
        if not self.pages:
            self.set_status("Open a PDF first.", WARNING)
            return False
        if not self.selected:
            self.set_status("Select one or more pages first (click a page).", WARNING)
            return False
        return True

    # ------------------------------------------------------------------
    # Editing
    # ------------------------------------------------------------------
    def _push_undo(self):
        self.undo_stack.append([(p.uid, p.rot) for p in self.pages])
        del self.undo_stack[:-60]

    def undo(self):
        if not self.undo_stack:
            self.set_status("Nothing to undo.", TEXT_3)
            return
        snapshot = self.undo_stack.pop()
        new_pages = []
        for uid, rot in snapshot:
            page = self.registry.get(uid)
            if page is None:
                continue
            if page.rot != rot:
                page.rot = rot
                self._update_photo(page)
            new_pages.append(page)
        self.pages = new_pages
        live = {p.uid for p in self.pages}
        self.selected &= live
        self._layout()
        self._update_info()
        self.set_status("Undone.", INFO)

    def rotate(self, degrees):
        if not self._need_selection():
            return
        self._push_undo()
        for page in self.pages:
            if page.uid in self.selected:
                page.rot = (page.rot + degrees) % 360
                self._update_photo(page)
        self._repaint()
        self.set_status(f"Rotated {len(self.selected)} page(s).", SUCCESS)

    def move(self, step):
        if not self._need_selection():
            return
        self._push_undo()
        pages = self.pages
        sel = self.selected
        rng = range(1, len(pages)) if step < 0 else range(len(pages) - 2, -1, -1)
        for i in rng:
            j = i + step
            if pages[i].uid in sel and pages[j].uid not in sel:
                pages[i], pages[j] = pages[j], pages[i]
        self._layout()
        self._scroll_to_selection()

    def move_to_edge(self, to_start):
        if not self._need_selection():
            return
        self._push_undo()
        chosen = [p for p in self.pages if p.uid in self.selected]
        others = [p for p in self.pages if p.uid not in self.selected]
        self.pages = chosen + others if to_start else others + chosen
        self._layout()
        self._scroll_to_selection()

    def reverse(self):
        if not self.pages:
            return
        self._push_undo()
        self.pages.reverse()
        self._layout()
        self.set_status("Page order reversed.", SUCCESS)

    def delete_selected(self):
        if not self._need_selection():
            return
        if len(self.selected) >= len(self.pages):
            self.set_status("At least one page must remain.", WARNING)
            return
        self._push_undo()
        count = len(self.selected)
        self.pages = [p for p in self.pages if p.uid not in self.selected]
        self.selected.clear()
        self._layout()
        self._update_info()
        self.set_status(f"Deleted {count} page(s). Ctrl+Z to undo.", SUCCESS)

    def _scroll_to_selection(self):
        self.root.update_idletasks()
        for page in self.pages:
            if page.uid in self.selected:
                t = self.tiles.get(page.uid)
                if not t:
                    return
                total = max(self.grid.winfo_height(), 1)
                y = t["tile"].winfo_y()
                view_h = self.area.canvas.winfo_height()
                top, bottom = self.area.canvas.yview()
                if not (top * total <= y <= bottom * total - THUMB_H):
                    self.area.canvas.yview_moveto(max(0, (y - view_h / 3) / total))
                return

    def clear_button(self):
        """CLEAR: close every open PDF and reset the page (asks first)."""
        if self.pages and not messagebox.askyesno(
                "Clear", "Close all open PDFs?\n\nChanges that are not saved will be lost.",
                parent=self.window):
            return
        self.clear_all(quiet=True)
        self.set_status("Cleared.", TEXT_2)

    def clear_all(self, quiet=False):
        if self._render_job:
            self.root.after_cancel(self._render_job)
            self._render_job = None
        for t in self.tiles.values():
            t["tile"].destroy()
        for src in self.sources:
            try:
                src["doc"].close()
            except Exception:
                pass
        self.sources, self.pages, self.pending, self.undo_stack = [], [], [], []
        self.registry.clear()
        self.selected.clear()
        self.tiles.clear()
        self.base_thumbs.clear()
        self._refresh_files()
        self._update_info()
        self.area.canvas.yview_moveto(0)
        self.empty.place(relx=0.5, rely=0.45, anchor="center")
        if not quiet:
            self.set_status("All PDFs closed.", TEXT_2)

    # ------------------------------------------------------------------
    # Preview
    # ------------------------------------------------------------------
    def preview(self, uid):
        page = self.registry.get(uid)
        if page is None:
            return
        try:
            p = self.sources[page.src]["doc"][page.index]
            screen_h = self.window.winfo_screenheight()
            zoom = min(2.5, (screen_h * 0.8) / max(p.rect.height, p.rect.width, 1))
            pix = p.get_pixmap(matrix=fitz.Matrix(zoom, zoom).prerotate(page.rot), alpha=False)
            img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
        except Exception as exc:
            messagebox.showerror("Preview", str(exc), parent=self.window)
            return
        number = next((i for i, pg in enumerate(self.pages, 1) if pg.uid == uid), "?")
        win = tk.Toplevel(self.root)
        win.title(f"Page {number}  ·  {self.sources[page.src]['name']} p{page.index + 1}")
        win.configure(bg=BG)
        win.transient(self.window)
        photo = ImageTk.PhotoImage(img)
        lbl = tk.Label(win, image=photo, bg=BG)
        lbl.image = photo
        lbl.pack(padx=12, pady=12)
        win.bind("<Escape>", lambda _e: win.destroy())
        win.focus_set()

    # ------------------------------------------------------------------
    # Output
    # ------------------------------------------------------------------
    def _build_writer(self, pages):
        writer = PdfWriter()
        for page in pages:
            reader = self.sources[page.src]["reader"]
            added = writer.add_page(reader.pages[page.index])
            if page.rot:
                added.rotate(page.rot)
        return writer

    def _to_bytes(self, pages):
        stream = io.BytesIO()
        self._build_writer(pages).write(stream)
        return stream.getvalue()

    def _check_ready(self):
        if not self.pages:
            messagebox.showwarning("No PDF", "Open a PDF first.", parent=self.window)
            return False
        if self.pending:
            messagebox.showinfo("Please wait", "Pages are still loading. Try again in a moment.",
                                parent=self.window)
            return False
        return True

    def _base_name(self):
        name = os.path.splitext(self.sources[0]["name"])[0]
        return f"{name}_merged" if len(self.sources) > 1 else f"{name}_edited"

    def _is_source(self, path):
        target = os.path.normcase(os.path.abspath(path))
        return any(os.path.normcase(s["path"]) == target for s in self.sources)

    def save_single(self):
        if not self._check_ready():
            return
        out = filedialog.asksaveasfilename(
            parent=self.window, title="Save PDF", defaultextension=".pdf",
            initialdir=os.path.dirname(self.sources[0]["path"]),
            initialfile=self._base_name() + ".pdf", filetypes=[("PDF files", "*.pdf")])
        if not out:
            return
        if self._is_source(out):
            messagebox.showerror("Choose another name",
                                 "You can't save over a PDF that is open here. Pick a new file name.",
                                 parent=self.window)
            return
        try:
            self.set_status("Saving…")
            self.root.update_idletasks()
            data = self._to_bytes(self.pages)
            with open(out, "wb") as fh:
                fh.write(data)
        except Exception as exc:
            messagebox.showerror("Save failed", str(exc), parent=self.window)
            self.set_status("Save failed.", DANGER)
            return
        self.set_status(f"Saved {len(self.pages)} pages → {os.path.basename(out)}", SUCCESS)
        if messagebox.askyesno("PDF saved", f"Saved {len(self.pages)} pages to:\n{out}\n\n"
                               "Open the folder?", parent=self.window):
            self._open_folder(os.path.dirname(out))

    def split(self):
        if not self._check_ready():
            return
        try:
            per = int(self.split_var.get().strip())
            if per < 1:
                raise ValueError
        except ValueError:
            messagebox.showerror("Pages per file", "Enter a positive whole number.",
                                 parent=self.window)
            return
        base = self._base_name()
        count = math.ceil(len(self.pages) / per)
        to_zip = self.split_target.get() == "zip"
        if to_zip:
            out = filedialog.asksaveasfilename(
                parent=self.window, title="Save ZIP", defaultextension=".zip",
                initialdir=os.path.dirname(self.sources[0]["path"]),
                initialfile=f"{base}_split.zip", filetypes=[("ZIP files", "*.zip")])
        else:
            out = filedialog.askdirectory(parent=self.window, title="Choose a folder for the parts",
                                          initialdir=os.path.dirname(self.sources[0]["path"]))
        if not out:
            return
        names = [f"{base}_part_{i + 1:03d}.pdf" for i in range(count)]
        if not to_zip:
            existing = [n for n in names if os.path.exists(os.path.join(out, n))]
            if existing and not messagebox.askyesno(
                    "Replace files?", f"{len(existing)} file(s) already exist in this folder.\n"
                                      "Replace them?", parent=self.window):
                return
        try:
            archive = zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) if to_zip else None
            try:
                for i, name in enumerate(names):
                    data = self._to_bytes(self.pages[i * per:(i + 1) * per])
                    if archive:
                        archive.writestr(name, data)
                    else:
                        with open(os.path.join(out, name), "wb") as fh:
                            fh.write(data)
                    self.set_status(f"Writing part {i + 1} of {count}…")
                    self.root.update_idletasks()
            finally:
                if archive:
                    archive.close()
        except Exception as exc:
            messagebox.showerror("Split failed", str(exc), parent=self.window)
            self.set_status("Split failed.", DANGER)
            return
        where = out if not to_zip else os.path.dirname(out)
        self.set_status(f"Created {count} PDF files ({per} pages each).", SUCCESS)
        if messagebox.askyesno("Split complete",
                               f"{count} PDF files created ({per} pages each).\n\nSaved to:\n{out}\n\n"
                               "Open the folder?", parent=self.window):
            self._open_folder(where)

    @staticmethod
    def _open_folder(path):
        try:
            os.startfile(path)
        except Exception:
            pass
