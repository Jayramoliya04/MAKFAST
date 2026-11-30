"""MAKFAST Image Compressor: batch-compress images to a target size."""
import io
import multiprocessing
import os
import queue
import threading
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

from PIL import Image, ImageOps, ImageTk

import settings
import ui
from theme import (
    BG, SURFACE, SURFACE_2, INPUT_BG, BORDER, ACCENT, ACCENT_2, ACCENT_SOFT,
    TEXT, TEXT_2, TEXT_3, SUCCESS, WARNING, DANGER, INFO, FONT, FONT_SEMI, SEMI_WEIGHT, FONT_MONO,
)

try:
    import winsound
except ImportError:
    winsound = None

# Formats the installed Pillow can open.
Image.init()
SUPPORTED = tuple(sorted(ext.lower() for ext, fmt in Image.registered_extensions().items()
                         if fmt in Image.OPEN))
FORMATS = ["JPG", "PNG", "WEBP", "BMP", "TIFF"]
EXT_MAP = {"JPG": ".jpg", "PNG": ".png", "WEBP": ".webp", "BMP": ".bmp", "TIFF": ".tiff"}
SIZE_PRESETS = (100, 200, 500, 1000)


def is_supported_image(path):
    return os.path.basename(path).lower().endswith(SUPPORTED) and os.path.isfile(path)


# ======================================================================
# Compression engine
# ======================================================================
def _encode(img, fmt, **options):
    buffer = io.BytesIO()
    img.save(buffer, format=fmt, **options)
    return buffer.getvalue()


def _write(destination, data):
    os.makedirs(os.path.dirname(destination) or ".", exist_ok=True)
    with open(destination, "wb") as fh:
        fh.write(data)
    return True, len(data)


def _shrink(img, factor=0.85):
    w, h = img.size
    return img.resize((max(1, int(w * factor)), max(1, int(h * factor))), Image.Resampling.LANCZOS)


def _quantize(img, colors):
    method = Image.Quantize.FASTOCTREE if img.mode == "RGBA" else Image.Quantize.MEDIANCUT
    return img.quantize(colors=colors, method=method)


def compress_image(source, destination, target_kb, save_format):
    """Return (True, new_size_bytes) or (False, error_message)."""
    try:
        with Image.open(source) as original:
            img = ImageOps.exif_transpose(original)
            img.load()
        target = target_kb * 1024
        has_alpha = img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info

        if save_format in ("JPG", "BMP"):
            if has_alpha:
                rgba = img.convert("RGBA")
                flat = Image.new("RGB", rgba.size, "white")
                flat.paste(rgba, mask=rgba.getchannel("A"))
                img = flat
            else:
                img = img.convert("RGB")
        elif img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGBA" if has_alpha else "RGB")

        # --- JPG / WEBP: binary-search the best quality, shrink only if needed ---
        if save_format in ("JPG", "WEBP"):
            fmt = "JPEG" if save_format == "JPG" else "WEBP"
            while True:
                best, low, high = None, 10, 95
                while low <= high:
                    q = (low + high) // 2
                    opts = {"quality": q, "optimize": True}
                    if fmt == "JPEG":
                        opts["progressive"] = True
                    else:
                        opts["method"] = 4
                    data = _encode(img, fmt, **opts)
                    if len(data) <= target:
                        best, low = data, q + 1
                    else:
                        high = q - 1
                if best:
                    return _write(destination, best)
                if min(img.size) <= 64:
                    return False, "Target size too small for this image"
                img = _shrink(img)

        # --- PNG: lossless first, then reduce colours (same resolution), then shrink ---
        if save_format == "PNG":
            data = _encode(img, "PNG", optimize=True)
            if len(data) <= target:
                return _write(destination, data)
            for colors in (256, 128, 64):
                data = _encode(_quantize(img, colors), "PNG", optimize=True)
                if len(data) <= target:
                    return _write(destination, data)
            while min(img.size) > 64:
                img = _shrink(img)
                data = _encode(_quantize(img, 256), "PNG", optimize=True)
                if len(data) <= target:
                    return _write(destination, data)
            return False, "Target size too small for this image"

        # --- BMP / TIFF: uncompressed formats, only resizing helps ---
        fmt = "TIFF" if save_format == "TIFF" else "BMP"
        opts = {"compression": "tiff_lzw"} if fmt == "TIFF" else {}
        data = _encode(img, fmt, **opts)
        while len(data) > target and min(img.size) > 64:
            img = _shrink(img)
            data = _encode(img, fmt, **opts)
        if len(data) > target:
            return False, "Target size too small for this image"
        return _write(destination, data)

    except Exception as error:  # report every failure in the log, never crash
        return False, str(error)


def format_size(num_bytes):
    if abs(num_bytes) >= 1024 * 1024:
        return f"{num_bytes / (1024 * 1024):.1f} MB"
    return f"{num_bytes / 1024:.0f} KB"


def format_duration(seconds):
    mins, secs = divmod(int(seconds), 60)
    return f"{mins}m {secs:02d}s" if mins else f"{secs}s"


# ======================================================================
# User interface
# ======================================================================
class CompressorApp:
    STATUS_MARK = {"queued": "•", "done": "✓", "failed": "✕", "skipped": "↷"}
    STATUS_COLOR = {"queued": TEXT_2, "done": SUCCESS, "failed": DANGER, "skipped": WARNING}

    def __init__(self, root):
        self.root = root
        self.window = root.winfo_toplevel()
        self.files = []            # list of (absolute_path, relative_path)
        self.item_state = []       # status per file, parallel to self.files
        self.completed = {}        # index -> (source, destination)
        self.source_mode = "folder"
        self.scanned_folder = None
        self.events = queue.Queue()
        self.task_queue = queue.Queue()
        self.lock = threading.Lock()
        self.running = self.is_paused = self.is_stopped = False
        self._clear_after_stop = False   # CLEAR pressed while a job was running
        self.start_time = 0.0
        self.cpu_cores = multiprocessing.cpu_count()

        self.input_var = tk.StringVar(value=settings.get("compressor", "input", ""))
        self.output_var = tk.StringVar(value=settings.get("compressor", "output", ""))
        self.target_var = tk.StringVar(value=str(settings.get("compressor", "target_kb", 500)))
        fmt = settings.get("compressor", "format", "JPG")
        self.format_var = tk.StringVar(value=fmt if fmt in FORMATS else "JPG")
        self.overwrite_var = tk.BooleanVar(value=settings.get("compressor", "overwrite", False))
        self.sound_var = tk.BooleanVar(value=settings.get("compressor", "sound", True))

        self.total_var = tk.StringVar(value="0")
        self.done_var = tk.StringVar(value="0")
        self.failed_var = tk.StringVar(value="0")
        self.saved_var = tk.StringVar(value="0 KB")
        self.progress_var = tk.DoubleVar(value=0)

        self._build_ui()
        for var in (self.output_var, self.target_var, self.format_var,
                    self.overwrite_var, self.sound_var):
            var.trace_add("write", lambda *_: self._save_settings())
        self.root.after(100, self._process_events)

        last = self.input_var.get().strip()
        if last and os.path.isdir(last):
            self.root.after(200, lambda: self.scan_folder(last, quiet=True))

    # ------------------------------------------------------------------
    def shortcuts(self):
        return [("<Control-o>", lambda _e: self.browse_folder()),
                ("<Control-O>", lambda _e: self.browse_folder())]

    def _save_settings(self):
        try:
            target = int(self.target_var.get())
        except ValueError:
            target = 500
        settings.set_many(
            "compressor",
            input=self.scanned_folder or "",
            output=self.output_var.get().strip(),
            target_kb=target, format=self.format_var.get(),
            overwrite=bool(self.overwrite_var.get()), sound=bool(self.sound_var.get()),
        )

    def _beep(self, kind):
        if winsound is None or not self.sound_var.get():
            return
        sounds = {"start": winsound.MB_OK, "finish": winsound.MB_ICONASTERISK,
                  "error": winsound.MB_ICONHAND}
        threading.Thread(target=lambda: winsound.MessageBeep(sounds[kind]), daemon=True).start()

    # ------------------------------------------------------------------
    def _build_ui(self):
        head = ui.page_header(self.root, "Image Compressor",
                              f"Compress many images to a target size  ·  {self.cpu_cores} CPU threads",
                              "🖼", tag="// MODULE 01")
        bar = tk.Frame(head, bg=BG)
        bar.place(relx=1.0, x=-28, rely=0.55, anchor="e")
        self.clear_btn = ui.Button(bar, "✕  Clear", self.clear_selection, kind="danger")
        self.clear_btn.pack(side="left")

        stats = tk.Frame(self.root, bg=BG)
        stats.pack(fill="x", padx=28, pady=(0, 12))
        for i, (title, var, color) in enumerate((
                ("Total images", self.total_var, INFO),
                ("Completed", self.done_var, SUCCESS),
                ("Failed / skipped", self.failed_var, DANGER),
                ("Space saved", self.saved_var, ACCENT_2))):
            tile = ui.StatTile(stats, title, var, color)
            tile.grid(row=0, column=i, sticky="ew", padx=(0 if i == 0 else 10, 0))
            stats.grid_columnconfigure(i, weight=1, uniform="stats")

        body = tk.Frame(self.root, bg=BG)
        body.pack(fill="both", expand=True, padx=28, pady=(0, 22))

        # ---------------- left: settings ----------------
        left = ui.card(body, padx=18, pady=16)
        left.pack(side="left", fill="y", padx=(0, 14))
        left.configure(width=370)
        left.pack_propagate(False)

        ui.section(left, "Source").pack(anchor="w")
        row = tk.Frame(left, bg=SURFACE)
        row.pack(fill="x", pady=(6, 6))
        ui.Button(row, "＋ Files", self.browse_files).pack(side="left", fill="x", expand=True, padx=(0, 4))
        ui.Button(row, "📂 Folder", self.browse_folder).pack(side="left", fill="x", expand=True, padx=(4, 0))
        src = ui.entry(left, self.input_var, width=34)
        src.pack(fill="x", ipady=5)
        src.bind("<Return>", lambda _e: self.scan_folder(self.input_var.get()))
        hint = "Paste a folder path + Enter, or drag files here" if ui.DND_AVAILABLE \
            else "Paste a folder path and press Enter"
        ui.label(left, hint, 8, TEXT_3).pack(anchor="w", pady=(3, 0))

        ui.divider(left, pady=12)
        ui.section(left, "Save to").pack(anchor="w")
        out_row = tk.Frame(left, bg=SURFACE)
        out_row.pack(fill="x", pady=(6, 0))
        ui.entry(out_row, self.output_var, width=24).pack(side="left", fill="x", expand=True, ipady=5)
        ui.Button(out_row, "Browse", self.browse_output, small=True).pack(side="left", padx=(6, 0), ipady=2)

        ui.divider(left, pady=12)
        ui.section(left, "Maximum size per image").pack(anchor="w")
        size_row = tk.Frame(left, bg=SURFACE)
        size_row.pack(fill="x", pady=(6, 4))
        ui.entry(size_row, self.target_var, width=8, justify="center").pack(side="left", ipady=5)
        ui.label(size_row, "KB", 10, TEXT_2).pack(side="left", padx=(6, 10))
        chips = {}
        for kb in SIZE_PRESETS:
            chip = ui.Chip(size_row, str(kb), command=lambda v=kb: self.target_var.set(str(v)), padx=6)
            chip.pack(side="left")
            chips[str(kb)] = chip

        def mark_size(*_):
            current = self.target_var.get().strip()
            for value, c in chips.items():
                c.set_selected(value == current)

        self.target_var.trace_add("write", mark_size)
        mark_size()

        ui.section(left, "Output format").pack(anchor="w", pady=(10, 6))
        ui.Segmented(left, self.format_var, FORMATS).pack(fill="x")
        ui.label(left, "File names stay the same; only the extension changes.",
                 8, TEXT_3).pack(anchor="w", pady=(2, 0))

        opts = tk.Frame(left, bg=SURFACE)
        opts.pack(fill="x", pady=(10, 0))
        ui.checkbox(opts, "Overwrite existing output files", self.overwrite_var).pack(anchor="w")
        ui.checkbox(opts, "Play a sound when finished", self.sound_var).pack(anchor="w")

        actions = tk.Frame(left, bg=SURFACE)
        actions.pack(side="bottom", fill="x")
        self.start_btn = ui.Button(actions, "🚀  Start compressing", self.start_compression,
                                   kind="primary")
        self.start_btn.pack(fill="x", ipady=3)
        self.run_row = tk.Frame(actions, bg=SURFACE)
        self.pause_btn = ui.Button(self.run_row, "Pause", self.toggle_pause)
        self.pause_btn.pack(side="left", fill="x", expand=True, padx=(0, 4), ipady=3)
        self.stop_btn = ui.Button(self.run_row, "Stop", self.stop_compression, kind="danger")
        self.stop_btn.pack(side="left", fill="x", expand=True, padx=(4, 0), ipady=3)

        # ---------------- right: queue ----------------
        right = ui.card(body, padx=18, pady=16)
        right.pack(side="left", fill="both", expand=True)

        top = tk.Frame(right, bg=SURFACE)
        top.pack(fill="x")
        ui.label(top, "Queue", 12, TEXT, "semibold").pack(side="left")
        self.count_label = ui.label(top, "0 images", 9, TEXT_3)
        self.count_label.pack(side="left", padx=(8, 0), pady=(3, 0))
        self.eta_label = ui.label(top, "", 9, TEXT_2, mono=True)
        self.eta_label.pack(side="right")

        list_wrap = tk.Frame(right, bg=SURFACE)
        list_wrap.pack(fill="both", expand=True, pady=(10, 8))
        self.file_list = ui.listbox(list_wrap, font=(FONT, 10))
        self.file_list.pack(side="left", fill="both", expand=True)
        sb = ui.scrollbar(list_wrap, self.file_list.yview)
        sb.pack(side="right", fill="y")
        self.file_list.configure(yscrollcommand=sb.set)
        self.file_list.bind("<Double-1>", self.open_preview)

        # Empty-state overlay shown on top of the list
        self.empty = tk.Frame(list_wrap, bg=INPUT_BG)
        tk.Label(self.empty, text="⇣", bg=INPUT_BG, fg=ACCENT, font=(FONT, 30)).pack()
        tk.Label(self.empty, text="Drop images or a folder here" if ui.DND_AVAILABLE
                 else "Select files or a folder to begin",
                 bg=INPUT_BG, fg=TEXT, font=(FONT_SEMI, 12, SEMI_WEIGHT)).pack()
        tk.Label(self.empty, text="Double-click a finished image to compare before / after",
                 bg=INPUT_BG, fg=TEXT_3, font=(FONT, 9)).pack(pady=(4, 0))
        self.empty.place(relx=0.5, rely=0.5, anchor="center")

        self.progress = ui.SegmentedProgress(right, self.progress_var, maximum=100)
        self.progress.pack(fill="x", pady=(4, 8))
        self.status = ui.label(right, "Ready. Choose images to compress.", 9, TEXT_2)
        self.status.pack(anchor="w")

        ui.section(right, "Activity log").pack(anchor="w", pady=(10, 4))
        self.log = tk.Text(right, height=6, bg=INPUT_BG, fg=TEXT_2, relief="flat", bd=0,
                           font=(FONT_MONO, 9), wrap="none", padx=8, pady=6,
                           highlightthickness=1, highlightbackground=BORDER)
        self.log.pack(fill="x")
        for tag, color in (("ok", SUCCESS), ("err", DANGER), ("warn", WARNING), ("info", INFO)):
            self.log.tag_configure(tag, foreground=color)
        self.log.configure(state="disabled")

        for widget in (self.root, self.file_list, self.empty, right):
            ui.register_drop(widget, self.on_drop)

    # ------------------------------------------------------------------
    # Selecting files
    # ------------------------------------------------------------------
    def on_drop(self, paths):
        if self.running:
            return
        paths = [os.path.abspath(p) for p in paths]
        if len(paths) == 1 and os.path.isdir(paths[0]):
            self.scan_folder(paths[0])
            return
        files = []
        for p in paths:
            if os.path.isdir(p):
                for cur, dirs, names in os.walk(p):
                    dirs.sort(key=str.casefold)
                    files += [os.path.join(cur, n) for n in sorted(names, key=str.casefold)]
            else:
                files.append(p)
        self._set_files_from_paths(files)

    def browse_files(self):
        if self.running:
            return
        pattern = " ".join("*" + ext for ext in SUPPORTED)
        selected = filedialog.askopenfilenames(
            parent=self.window, title="Select images",
            filetypes=[("Images", pattern), ("All files", "*.*")])
        if selected:
            self._set_files_from_paths(selected)

    def _set_files_from_paths(self, paths):
        selected = [os.path.abspath(p) for p in paths if is_supported_image(p)]
        if not selected:
            messagebox.showwarning("No images", "No supported image files were found.",
                                   parent=self.window)
            return
        try:
            common = os.path.commonpath([os.path.dirname(p) for p in selected])
            self.files = [(p, os.path.relpath(p, common)) for p in selected]
        except ValueError:  # different drives
            self.files = []
            for p in selected:
                drive = os.path.splitdrive(p)[0].replace(":", "") or "drive"
                self.files.append((p, os.path.join(drive, os.path.basename(os.path.dirname(p)),
                                                   os.path.basename(p))))
        self.source_mode = "files"
        self.scanned_folder = None
        self.input_var.set(f"{len(self.files)} files selected")
        self._refresh_list()

    def browse_folder(self):
        if self.running:
            return
        folder = filedialog.askdirectory(parent=self.window, title="Select a folder of images",
                                         mustexist=True)
        if folder:
            self.scan_folder(folder)

    def scan_folder(self, folder, quiet=False):
        if self.running:
            return
        folder = os.path.abspath(os.path.expanduser(os.path.expandvars(folder.strip().strip('"'))))
        if not os.path.isdir(folder):
            if not quiet:
                messagebox.showerror("Folder not found", folder, parent=self.window)
            return
        out = self.output_var.get().strip()
        out = os.path.normcase(os.path.abspath(out)) if out else None
        if out == os.path.normcase(folder):
            out = None
        self.files = []
        for cur, dirs, names in os.walk(folder):
            dirs.sort(key=str.casefold)
            # never re-compress files inside the output folder
            if out:
                cur_n = os.path.normcase(os.path.abspath(cur))
                try:
                    inside = os.path.commonpath([cur_n, out]) == out
                except ValueError:
                    inside = False
                if inside:
                    dirs[:] = []
                    continue
            for name in sorted(names, key=str.casefold):
                full = os.path.join(cur, name)
                if is_supported_image(full):
                    self.files.append((full, os.path.relpath(full, folder)))
        self.source_mode = "folder"
        self.scanned_folder = folder
        self.input_var.set(folder)
        self._save_settings()
        self._refresh_list()
        if not self.files and not quiet:
            messagebox.showwarning("No images", "No supported images were found in this folder.",
                                   parent=self.window)

    def browse_output(self):
        if self.running:
            return
        folder = filedialog.askdirectory(parent=self.window, title="Choose where to save")
        if folder:
            self.output_var.set(folder)

    def _refresh_list(self):
        self.completed.clear()
        self.item_state = ["queued"] * len(self.files)
        self.file_list.delete(0, tk.END)
        for _path, rel in self.files:
            self.file_list.insert(tk.END, f"  •  {rel}")
            self.file_list.itemconfigure(tk.END, foreground=TEXT_2)
        count = len(self.files)
        self.total_var.set(str(count))
        self.done_var.set("0")
        self.failed_var.set("0")
        self.saved_var.set("0 KB")
        self.progress_var.set(0)
        self.count_label.config(text=f"{count} image{'s' if count != 1 else ''}")
        self.eta_label.config(text="")
        self.status.config(text=f"{count} images ready." if count else "Ready. Choose images to compress.",
                           fg=TEXT_2)
        if count:
            self.empty.place_forget()
            self._log(f"Loaded {count} images.", "info")
        else:
            self.empty.place(relx=0.5, rely=0.5, anchor="center")

    def _set_item(self, index, state):
        if not 0 <= index < len(self.files):
            return
        self.item_state[index] = state
        rel = self.files[index][1]
        self.file_list.delete(index)
        self.file_list.insert(index, f"  {self.STATUS_MARK[state]}  {rel}")
        self.file_list.itemconfigure(index, foreground=self.STATUS_COLOR[state])

    def clear_selection(self):
        """CLEAR: stop any running job, then empty the list, stats and log."""
        if self.running:
            if self._clear_after_stop:
                return
            if not messagebox.askyesno(
                    "Clear", "Compression is still running.\n\n"
                    "Stop it and clear everything?\n(Images already saved are kept.)",
                    parent=self.window):
                return
            self._clear_after_stop = True
            self.stop_compression()
            self.status.config(text="Stopping, then clearing…", fg=WARNING)
            return
        self._reset_all()

    def _reset_all(self):
        self.files = []
        self.scanned_folder = None
        self.source_mode = "folder"
        self.input_var.set("")
        self._refresh_list()
        self.log.configure(state="normal")
        self.log.delete("1.0", tk.END)
        self.log.configure(state="disabled")
        self._save_settings()

    def _log(self, text, tag=None):
        self.log.configure(state="normal")
        stamp = time.strftime("%H:%M:%S")
        self.log.insert(tk.END, f"{stamp}  {text}\n", tag)
        self.log.see(tk.END)
        self.log.configure(state="disabled")

    # ------------------------------------------------------------------
    # Running
    # ------------------------------------------------------------------
    def start_compression(self):
        if self.running:
            return
        if self.source_mode == "folder":
            entered = self.input_var.get().strip().strip('"')
            if entered and (entered != self.scanned_folder or not self.files):
                self.scan_folder(entered)
        if not self.files:
            messagebox.showwarning("Nothing to do", "Select images or a folder first.",
                                   parent=self.window)
            return
        try:
            target = int(self.target_var.get())
            if target <= 0:
                raise ValueError
        except ValueError:
            messagebox.showerror("Invalid size", "Enter the maximum size as a whole number of KB.",
                                 parent=self.window)
            return
        output = self.output_var.get().strip()
        if not output:
            messagebox.showerror("No output folder", "Choose where to save the compressed images.",
                                 parent=self.window)
            return
        try:
            os.makedirs(output, exist_ok=True)
        except OSError as exc:
            messagebox.showerror("Output folder", str(exc), parent=self.window)
            return

        self._save_settings()
        self._beep("start")
        self.running, self.is_paused, self.is_stopped = True, False, False
        self.start_time = time.time()
        self.start_btn.pack_forget()
        self.run_row.pack(fill="x")
        self.pause_btn.configure(text="Pause")
        self.pause_btn.set_enabled(True)
        self.stop_btn.configure(text="Stop")
        self.stop_btn.set_enabled(True)

        for i in range(len(self.files)):
            if self.item_state[i] != "queued":
                self._set_item(i, "queued")
        self.completed.clear()
        self.progress_var.set(0)
        self.done_var.set("0")
        self.failed_var.set("0")
        self.saved_var.set("0 KB")
        self.stats = {"success": 0, "failed": 0, "skipped": 0, "before": 0, "after": 0,
                      "processed": 0}
        while not self.task_queue.empty():
            self.task_queue.get_nowait()
        for idx, item in enumerate(self.files):
            self.task_queue.put((idx, item))
        self._log(f"Started: {len(self.files)} images → {self.format_var.get()}, max {target} KB", "info")
        threading.Thread(target=self._manager,
                         args=(target, output, self.format_var.get(), bool(self.overwrite_var.get()),
                               len(self.files)),
                         daemon=True).start()

    def _manager(self, target, output, fmt, overwrite, total):
        workers = [threading.Thread(target=self._worker, args=(target, output, fmt, overwrite, total),
                                    daemon=True)
                   for _ in range(max(1, min(self.cpu_cores, 8)))]
        for t in workers:
            t.start()
        for t in workers:
            t.join()
        self.events.put(("finished", dict(self.stats), output))

    def _worker(self, target, output, fmt, overwrite, total):
        ext = EXT_MAP[fmt]
        while not self.is_stopped:
            while self.is_paused and not self.is_stopped:
                time.sleep(0.15)
            if self.is_stopped:
                break
            try:
                idx, (source, relative) = self.task_queue.get_nowait()
            except queue.Empty:
                break
            state, message = "failed", ""
            try:
                destination = os.path.abspath(os.path.join(output, os.path.splitext(relative)[0] + ext))
                if os.path.normcase(os.path.abspath(source)) == os.path.normcase(destination):
                    raise ValueError("output would overwrite the original file")
                if os.path.exists(destination) and not overwrite:
                    state, message = "skipped", "already exists"
                else:
                    old_size = os.path.getsize(source)
                    ok, result = compress_image(source, destination, target, fmt)
                    if ok:
                        state = "done"
                        message = f"{format_size(old_size)} → {format_size(result)}"
                        with self.lock:
                            self.stats["before"] += old_size
                            self.stats["after"] += result
                        self.events.put(("completed", idx, source, destination))
                    else:
                        message = result
            except Exception as exc:
                message = str(exc)
            with self.lock:
                self.stats["processed"] += 1
                key = {"done": "success", "failed": "failed", "skipped": "skipped"}[state]
                self.stats[key] += 1
                snapshot = dict(self.stats)
            self.events.put(("item", idx, state, relative, message))
            self.events.put(("progress", snapshot, total))

    def toggle_pause(self):
        if not self.running or self.is_stopped:
            return
        self.is_paused = not self.is_paused
        self.pause_btn.configure(text="Resume" if self.is_paused else "Pause")
        self.status.config(text="Paused." if self.is_paused else "Resumed…",
                           fg=WARNING if self.is_paused else TEXT_2)
        self._log("Paused." if self.is_paused else "Resumed.", "warn")

    def stop_compression(self):
        if not self.running:
            return
        self.is_stopped, self.is_paused = True, False
        self.stop_btn.configure(text="Stopping…")
        self.stop_btn.set_enabled(False)
        self.pause_btn.set_enabled(False)
        self.status.config(text="Stopping after the current images finish…", fg=WARNING)
        self._log("Stop requested.", "warn")

    def _process_events(self):
        try:
            while True:
                event = self.events.get_nowait()
                kind = event[0]
                if kind == "completed":
                    _, idx, src, dst = event
                    self.completed[idx] = (src, dst)
                elif kind == "item":
                    _, idx, state, rel, message = event
                    self._set_item(idx, state)
                    tag = {"done": "ok", "failed": "err", "skipped": "warn"}[state]
                    mark = self.STATUS_MARK[state]
                    self._log(f"{mark} {rel}  {message}", tag)
                elif kind == "progress":
                    stats, total = event[1], event[2]
                    self.progress_var.set(stats["processed"] / total * 100)
                    self.done_var.set(str(stats["success"]))
                    self.failed_var.set(f"{stats['failed']} / {stats['skipped']}")
                    self.saved_var.set(format_size(max(0, stats["before"] - stats["after"])))
                    elapsed = time.time() - self.start_time
                    speed = stats["processed"] / elapsed if elapsed > 0 else 0
                    left = (total - stats["processed"]) / speed if speed > 0 else 0
                    self.eta_label.config(text=f"{speed:.1f} img/s  ·  {format_duration(left)} left")
                    if not self.is_paused and not self.is_stopped:
                        self.status.config(text=f"Compressing {stats['processed']} of {total}…", fg=TEXT_2)
                elif kind == "finished":
                    self._finish(event[1], event[2])
        except queue.Empty:
            pass
        self.root.after(80, self._process_events)

    def _finish(self, stats, output):
        self.running = False
        self.run_row.pack_forget()
        self.start_btn.pack(fill="x", ipady=3)
        if self._clear_after_stop:
            self._clear_after_stop = False
            self._reset_all()
            self.status.config(text="Stopped and cleared.", fg=TEXT_2)
            return
        took = format_duration(time.time() - self.start_time)
        saved = max(0, stats["before"] - stats["after"])
        if self.is_stopped:
            self.status.config(text=f"Stopped. {stats['success']} images were saved.", fg=WARNING)
            self.eta_label.config(text=f"stopped after {took}")
            self._log("Stopped.", "warn")
            return
        self.eta_label.config(text=f"finished in {took}")
        self.status.config(text=f"Done! {stats['success']} saved, {stats['failed']} failed, "
                                f"{stats['skipped']} skipped.", fg=SUCCESS)
        self._log(f"Finished in {took}. Saved {format_size(saved)}.", "ok")
        self._beep("finish" if not stats["failed"] else "error")
        self._show_summary(stats, saved, took, output)

    def _show_summary(self, stats, saved, took, output):
        win = tk.Toplevel(self.root)
        win.title("Compression complete")
        win.configure(bg=SURFACE)
        win.resizable(False, False)
        win.transient(self.window)
        box = tk.Frame(win, bg=SURFACE, padx=28, pady=24)
        box.pack()
        tk.Label(box, text="✓", bg=ACCENT_SOFT, fg=ACCENT, font=(FONT, 22), width=2).pack()
        tk.Label(box, text="All done!", bg=SURFACE, fg=TEXT, font=(FONT_SEMI, 16, SEMI_WEIGHT)).pack(pady=(10, 2))
        tk.Label(box, text=f"{stats['success']} compressed  ·  {stats['failed']} failed  ·  "
                           f"{stats['skipped']} skipped", bg=SURFACE, fg=TEXT_2, font=(FONT, 10)).pack()
        tk.Label(box, text=f"Saved {format_size(saved)} in {took}", bg=SURFACE, fg=SUCCESS,
                 font=(FONT_SEMI, 11, SEMI_WEIGHT)).pack(pady=(6, 16))
        row = tk.Frame(box, bg=SURFACE)
        row.pack(fill="x")

        def open_folder():
            try:
                os.startfile(output)
            except Exception as exc:
                messagebox.showerror("Open folder", str(exc), parent=win)
            win.destroy()

        ui.Button(row, "📂  Open folder", open_folder, kind="primary").pack(side="left", padx=(0, 6))
        ui.Button(row, "Close", win.destroy).pack(side="left")
        win.update_idletasks()
        x = self.window.winfo_rootx() + (self.window.winfo_width() - win.winfo_width()) // 2
        y = self.window.winfo_rooty() + (self.window.winfo_height() - win.winfo_height()) // 2
        win.geometry(f"+{x}+{y}")
        win.bind("<Escape>", lambda _e: win.destroy())
        win.focus_set()

    # ------------------------------------------------------------------
    # Preview
    # ------------------------------------------------------------------
    @staticmethod
    def _thumb(path, size):
        with Image.open(path) as im:
            img = ImageOps.exif_transpose(im)
            img.thumbnail(size, Image.Resampling.LANCZOS)
            if img.mode not in ("RGB", "RGBA"):
                img = img.convert("RGBA")
            return ImageTk.PhotoImage(img), os.path.getsize(path)

    def open_preview(self, _event=None):
        sel = self.file_list.curselection()
        if not sel:
            return
        idx = sel[0]
        if idx >= len(self.files):
            return
        source = self.files[idx][0]
        pair = self.completed.get(idx)
        win = tk.Toplevel(self.root)
        win.configure(bg=BG)
        win.transient(self.window)
        win.bind("<Escape>", lambda _e: win.destroy())
        try:
            panes = [("Original", source, TEXT)]
            if pair and os.path.isfile(pair[1]):
                panes.append(("Compressed", pair[1], ACCENT))
                win.title("Before / after")
            else:
                win.title(os.path.basename(source))
            size = (560, 560) if len(panes) == 2 else (900, 680)
            win._photos = []
            for title, path, color in panes:
                photo, nbytes = self._thumb(path, size)
                win._photos.append(photo)
                pane = ui.card(win, padx=12, pady=12)
                pane.pack(side="left", fill="both", expand=True, padx=10, pady=10)
                tk.Label(pane, text=f"{title}  ·  {format_size(nbytes)}", bg=SURFACE, fg=color,
                         font=(FONT_SEMI, 11, SEMI_WEIGHT)).pack(anchor="w", pady=(0, 8))
                tk.Label(pane, image=photo, bg=INPUT_BG).pack(expand=True)
        except Exception as exc:
            win.destroy()
            messagebox.showerror("Preview", f"Could not open the image:\n{exc}", parent=self.window)
