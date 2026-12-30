/* MAKFAST web: shared helpers, navigation and theme.
   Every tool registers itself with MF.tool(id, {...}); the router shows one
   page at a time and only routes key presses to the visible tool. */
(function () {
  "use strict";

  const MF = (window.MF = {});
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  MF.$ = $;
  MF.$$ = $$;

  /** Create an element: el("div", {class: "x", onclick: fn}, [children]) */
  MF.el = function (tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "style" && typeof v === "object") {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith("--")) node.style.setProperty(sk, sv);
          else node.style[sk] = sv;
        }
      }
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of [].concat(children || [])) {
      if (c == null) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  };

  MF.formatSize = function (bytes) {
    if (!isFinite(bytes)) return "—";
    const neg = bytes < 0;
    let n = Math.abs(bytes);
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    const s = (i === 0 ? n.toFixed(0) : n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0)) + " " + units[i];
    return neg ? "-" + s : s;
  };

  MF.formatTime = function (sec) {
    if (!isFinite(sec) || sec < 0) return "";
    sec = Math.round(sec);
    if (sec < 60) return sec + "s";
    return Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s";
  };

  /* -------------------------------------------------------------- storage */
  MF.store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("mf-" + key); return v == null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem("mf-" + key, JSON.stringify(value)); } catch (e) { /* private mode */ }
    },
  };

  /* -------------------------------------------------------------- shared Pause / Resume / Stop job bar */
  MF.createJob = function (opts) {
    const o = opts || {};
    const anchorEl = typeof o.anchor === "string" ? $(o.anchor) : o.anchor;
    const hideEl = o.hideTarget ? (typeof o.hideTarget === "string" ? $(o.hideTarget) : o.hideTarget) : anchorEl;
    const allowPause = o.allowPause !== false;
    const bar = MF.el("div", { class: "row mf-job-bar", hidden: true });
    let pauseBtn = null;
    if (allowPause) {
      pauseBtn = MF.el("button", { class: "btn grow", type: "button" }, "Pause");
      bar.appendChild(pauseBtn);
    }
    const stopBtn = MF.el("button", { class: "btn danger grow", type: "button" }, "Stop");
    bar.appendChild(stopBtn);
    if (hideEl && hideEl.parentNode) {
      hideEl.parentNode.insertBefore(bar, hideEl.nextSibling);
    }

    let running = false, paused = false, stopped = false;
    let resumeWaiters = [];
    const wakeWaiters = () => {
      const list = resumeWaiters.splice(0);
      for (const fn of list) fn();
    };
    const setStatus = (msg) => {
      if (typeof o.onStatus === "function") o.onStatus(msg);
      else if (o.status) { const n = $(o.status); if (n) n.textContent = msg; }
    };

    if (pauseBtn) {
      pauseBtn.addEventListener("click", () => {
        if (!running || stopped) return;
        paused = !paused;
        pauseBtn.textContent = paused ? "Resume" : "Pause";
        pauseBtn.classList.toggle("primary", paused);
        if (paused) setStatus("Paused — click Resume to continue or Stop to cancel.");
        else {
          setStatus("Resuming…");
          wakeWaiters();
        }
      });
    }
    stopBtn.addEventListener("click", () => {
      if (!running) return;
      stopped = true;
      paused = false;
      stopBtn.disabled = true;
      if (pauseBtn) pauseBtn.disabled = true;
      setStatus("Stopping…");
      wakeWaiters();
      if (typeof o.onStop === "function") o.onStop();
    });

    return {
      start() {
        running = true; paused = false; stopped = false;
        if (pauseBtn) {
          pauseBtn.textContent = "Pause";
          pauseBtn.classList.remove("primary");
          pauseBtn.disabled = false;
        }
        stopBtn.disabled = false;
        if (hideEl) hideEl.hidden = true;
        bar.hidden = false;
      },
      finish() {
        running = false; paused = false;
        if (pauseBtn) {
          pauseBtn.textContent = "Pause";
          pauseBtn.classList.remove("primary");
        }
        stopBtn.disabled = false;
        bar.hidden = true;
        if (hideEl) hideEl.hidden = false;
        wakeWaiters();
      },
      stop() {
        stopped = true; paused = false;
        wakeWaiters();
        if (typeof o.onStop === "function") o.onStop();
      },
      async checkpoint() {
        if (stopped) return false;
        while (paused && !stopped) {
          await new Promise((res) => resumeWaiters.push(res));
        }
        return !stopped;
      },
      isRunning: () => running,
      isPaused: () => paused,
      isStopped: () => stopped,
    };
  };

  /* -------------------------------------------------------------- toasts */
  MF.toast = function (message, kind) {
    const box = $("#toasts");
    const t = MF.el("div", { class: "toast glass " + (kind || "info"), role: "status" }, message);
    box.append(t);
    setTimeout(() => { t.style.transition = "opacity .3s"; t.style.opacity = "0"; }, 4200);
    setTimeout(() => t.remove(), 4600);
  };

  /* -------------------------------------------------------------- modal */
  MF.modal = function (title, content, onClose) {
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      wrap.remove();
      document.removeEventListener("keydown", onKey, true);
      if (typeof onClose === "function") onClose();
    };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    const box = MF.el("div", { class: "box glass" }, [
      MF.el("div", { class: "row", style: { marginBottom: "10px" } }, [
        MF.el("h3", { class: "grow", style: { margin: 0 } }, title),
        MF.el("button", { class: "icon-btn", type: "button", "aria-label": "Close", onclick: close }, "✕"),
      ]),
      content,
    ]);
    const wrap = MF.el("div", { class: "modal", role: "dialog", "aria-modal": "true" }, box);
    wrap.addEventListener("click", (e) => { if (e.target === wrap) close(); });
    document.addEventListener("keydown", onKey, true);
    document.body.append(wrap);
    return close;
  };

  /* -------------------------------------------------------------- files */
  MF.download = function (blob, name) {
    const url = URL.createObjectURL(blob);
    const a = MF.el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };

  /* -------------------------------------------------------------- streaming & chunked ZIP export */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32Update(c, bytes) {
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return c >>> 0;
  }
  MF.crc32Update = crc32Update;

  function dedupeZipEntries(items) {
    const used = new Set();
    return items.map((it, idx) => {
      const raw = (it.name || `file_${idx + 1}`).replace(/^[\\/]+/, "");
      let name = raw;
      let n = 1;
      const dot = raw.lastIndexOf(".");
      const stem = dot > 0 ? raw.slice(0, dot) : raw;
      const ext = dot > 0 ? raw.slice(dot) : "";
      while (used.has(name.toLowerCase())) name = `${stem} (${n++})${ext}`;
      used.add(name.toLowerCase());
      return { name, blob: it.blob };
    });
  }

  /** Stream a standard PKZIP (with ZIP64 fallback when >4GB / >65535 files) directly to writeChunk(Uint8Array). */
  MF._streamZipToSink = async function (rawItems, writeChunk, onProgress) {
    const list = dedupeZipEntries(rawItems);
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    const SLICE_BYTES = 8 * 1024 * 1024;

    let offset = 0;
    const entries = [];

    for (let i = 0; i < list.length; i++) {
      const { name, blob } = list[i];
      if (onProgress) onProgress(i + 1, list.length, name);
      const size = blob.size || 0;
      const nameBytes = enc.encode(name);

      let crcState = 0xffffffff;
      let singleChunk = null;
      if (size <= SLICE_BYTES) {
        singleChunk = new Uint8Array(await blob.arrayBuffer());
        crcState = crc32Update(crcState, singleChunk);
      } else {
        for (let pos = 0; pos < size; pos += SLICE_BYTES) {
          const sliceBytes = new Uint8Array(await blob.slice(pos, Math.min(size, pos + SLICE_BYTES)).arrayBuffer());
          crcState = crc32Update(crcState, sliceBytes);
        }
      }
      const crc = (crcState ^ 0xffffffff) >>> 0;

      // In PKZIP Local File Header, ZIP64 extra field (tag 0x0001 + 2-byte len + two 8-byte sizes = 20 bytes)
      // is only needed when uncompressed/compressed size >= 4 GiB - 1 (offsets live in Central Directory).
      const needLfhZip64 = size >= 0xffffffff;
      const extraLen = needLfhZip64 ? 20 : 0;

      const lfh = new Uint8Array(30 + nameBytes.length + extraLen);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, needLfhZip64 ? 45 : 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 filename
      lv.setUint16(8, 0, true);      // STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size >= 0xffffffff ? 0xffffffff : size, true);
      lv.setUint32(22, size >= 0xffffffff ? 0xffffffff : size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, extraLen, true);
      lfh.set(nameBytes, 30);
      if (needLfhZip64) {
        const ep = 30 + nameBytes.length;
        lv.setUint16(ep, 0x0001, true);
        lv.setUint16(ep + 2, 16, true);
        lv.setBigUint64(ep + 4, BigInt(size), true);
        lv.setBigUint64(ep + 12, BigInt(size), true);
      }

      await writeChunk(lfh);
      if (singleChunk) {
        await writeChunk(singleChunk);
        singleChunk = null;
      } else {
        for (let pos = 0; pos < size; pos += SLICE_BYTES) {
          const sliceBytes = new Uint8Array(await blob.slice(pos, Math.min(size, pos + SLICE_BYTES)).arrayBuffer());
          await writeChunk(sliceBytes);
        }
      }
      entries.push({ nameBytes, crc, size, offset });
      offset += lfh.length + size;
      if ((i & 31) === 31) await new Promise((r) => setTimeout(r, 0));
    }

    const cdStart = offset;
    let cdSize = 0;
    for (const e of entries) {
      const bigSize = e.size >= 0xffffffff;
      const bigOff = e.offset >= 0xffffffff;
      const fieldsLen = (bigSize ? 16 : 0) + (bigOff ? 8 : 0);
      const extraLen = fieldsLen ? 4 + fieldsLen : 0;
      const cdh = new Uint8Array(46 + e.nameBytes.length + extraLen);
      const cv = new DataView(cdh.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, extraLen ? 45 : 20, true);
      cv.setUint16(6, extraLen ? 45 : 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, e.crc, true);
      cv.setUint32(20, bigSize ? 0xffffffff : e.size, true);
      cv.setUint32(24, bigSize ? 0xffffffff : e.size, true);
      cv.setUint16(28, e.nameBytes.length, true);
      cv.setUint16(30, extraLen, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, bigOff ? 0xffffffff : e.offset, true);
      cdh.set(e.nameBytes, 46);
      if (extraLen) {
        let ep = 46 + e.nameBytes.length;
        cv.setUint16(ep, 0x0001, true);
        cv.setUint16(ep + 2, fieldsLen, true);
        ep += 4;
        if (bigSize) {
          cv.setBigUint64(ep, BigInt(e.size), true);
          cv.setBigUint64(ep + 8, BigInt(e.size), true);
          ep += 16;
        }
        if (bigOff) cv.setBigUint64(ep, BigInt(e.offset), true);
      }
      await writeChunk(cdh);
      cdSize += cdh.length;
    }

    const needZip64End = entries.length >= 0xffff || cdStart >= 0xffffffff || cdSize >= 0xffffffff;
    if (needZip64End) {
      const z64 = new Uint8Array(56 + 20);
      const zv = new DataView(z64.buffer);
      zv.setUint32(0, 0x06064b50, true);
      zv.setBigUint64(4, 44n, true);
      zv.setUint16(12, 45, true);
      zv.setUint16(14, 45, true);
      zv.setUint32(16, 0, true);
      zv.setUint32(20, 0, true);
      zv.setBigUint64(24, BigInt(entries.length), true);
      zv.setBigUint64(32, BigInt(entries.length), true);
      zv.setBigUint64(40, BigInt(cdSize), true);
      zv.setBigUint64(48, BigInt(cdStart), true);
      // ZIP64 EOCD Locator
      zv.setUint32(56, 0x07064b50, true);
      zv.setUint32(60, 0, true);
      zv.setBigUint64(64, BigInt(cdStart + cdSize), true);
      zv.setUint32(72, 1, true);
      await writeChunk(z64);
    }

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, Math.min(0xffff, entries.length), true);
    ev.setUint16(10, Math.min(0xffff, entries.length), true);
    ev.setUint32(12, Math.min(0xffffffff, cdSize), true);
    ev.setUint32(16, Math.min(0xffffffff, cdStart), true);
    ev.setUint16(20, 0, true);
    await writeChunk(eocd);

    return { count: entries.length, bytes: cdStart + cdSize + (needZip64End ? 76 : 0) + 22 };
  };

  MF.splitZipBatches = function (items, maxPartBytes = 250 * 1024 * 1024) {
    const deduped = dedupeZipEntries(items);
    const parts = [];
    let cur = [];
    let curBytes = 0;
    for (const it of deduped) {
      const sz = it.blob?.size || 0;
      if (cur.length && curBytes + sz > maxPartBytes) {
        parts.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(it);
      curBytes += sz;
    }
    if (cur.length) parts.push(cur);
    return parts;
  };

  /** Safe ZIP exporter: 1-click JSZip for <=250MB batches, Streaming Disk ZIP or Auto-Split Parts for >250MB batches. */
  MF.exportZip = async function ({ items, zipName = "archive.zip", onStatus, partMaxBytes = 250 * 1024 * 1024 }) {
    const valid = (items || []).filter((x) => x && x.blob);
    if (!valid.length) return { mode: "empty", count: 0 };
    const totalBytes = valid.reduce((s, x) => s + (x.blob.size || 0), 0);
    const setStat = (m) => { if (onStatus) onStatus(m); };

    const packBlobZip = async (chunk, outName) => {
      const zip = new JSZip();
      for (const it of dedupeZipEntries(chunk)) {
        zip.file(it.name, new Uint8Array(await it.blob.arrayBuffer()));
      }
      const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
      MF.download(blob, outName);
      return blob.size;
    };

    if (totalBytes <= partMaxBytes) {
      setStat("Packing ZIP…");
      const size = await packBlobZip(valid, zipName);
      return { mode: "single", count: valid.length, parts: 1, size };
    }

    const parts = MF.splitZipBatches(valid, partMaxBytes);
    const canStream = typeof window.showSaveFilePicker === "function";

    const choice = await new Promise((resolve) => {
      let settled = false;
      let close = null;
      const settle = (c) => {
        if (settled) return;
        settled = true;
        resolve(c);
      };
      const pick = (c) => {
        settle(c);
        if (close) close();
      };
      const body = MF.el("div", {}, [
        MF.el("p", { style: { margin: "0 0 10px", color: "var(--text-2)" } },
          `You have ${valid.length} files (${MF.formatSize(totalBytes)} total). Browsers crash if a single ~2 GB ZIP Blob is built in RAM, so choose a safe export mode:`),
        MF.el("div", { class: "row wrap", style: { marginTop: "14px", justifyContent: "flex-end" } }, [
          elBtnCancel(),
          MF.el("button", { class: canStream ? "btn" : "btn primary", type: "button", onclick: () => pick("parts") },
            `Download ${parts.length} ZIP Parts (~${MF.formatSize(partMaxBytes)} each)`),
          canStream ? MF.el("button", { class: "btn primary", type: "button", onclick: () => pick("stream") },
            "Save 1 Single ZIP to Disk (Unlimited GB)") : null,
        ]),
      ]);
      function elBtnCancel() {
        return MF.el("button", { class: "btn ghost", type: "button", onclick: () => pick("cancel") }, "Cancel");
      }
      close = MF.modal("Large Batch ZIP Export", body, () => settle("cancel"));
    });

    if (choice === "cancel") {
      setStat("ZIP export cancelled.");
      return { mode: "cancelled", count: 0 };
    }

    if (choice === "stream") {
      let handle;
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: zipName,
          types: [{ description: "ZIP Archive", accept: { "application/zip": [".zip"] } }],
        });
      } catch (err) {
        if (err && err.name === "AbortError") {
          setStat("ZIP save cancelled.");
          return { mode: "cancelled", count: 0 };
        }
        throw err;
      }
      const writable = await handle.createWritable();
      // Buffer small headers/files up to 4 MB per write call to prevent FileSystem IPC overload on >4 GB exports
      const WRITE_BUF_LIMIT = 4 * 1024 * 1024;
      let bufParts = [];
      let bufLen = 0;
      const flushWrites = async () => {
        if (!bufLen) return;
        if (bufParts.length === 1) {
          await writable.write(bufParts[0]);
        } else {
          const merged = new Uint8Array(bufLen);
          let off = 0;
          for (const p of bufParts) { merged.set(p, off); off += p.length; }
          await writable.write(merged);
        }
        bufParts = [];
        bufLen = 0;
      };
      const writeBuffered = async (chunk) => {
        if (!chunk || !chunk.length) return;
        if (chunk.length >= WRITE_BUF_LIMIT) {
          await flushWrites();
          await writable.write(chunk);
          return;
        }
        bufParts.push(chunk);
        bufLen += chunk.length;
        if (bufLen >= WRITE_BUF_LIMIT) await flushWrites();
      };
      try {
        const res = await MF._streamZipToSink(valid, writeBuffered, (i, n) => {
          if (i === 1 || i === n || i % 10 === 0) setStat(`Streaming ZIP to disk… (${i}/${n})`);
        });
        await flushWrites();
        await writable.close();
        return { mode: "stream", count: res.count, parts: 1, size: res.bytes };
      } catch (err) {
        try { await writable.abort(); } catch (e) {}
        throw err;
      }
    }

    // Multi-part safe chunked ZIP downloads
    const base = MF.stem(zipName);
    let totalZipBytes = 0;
    for (let p = 0; p < parts.length; p++) {
      setStat(`Packing ZIP part ${p + 1} of ${parts.length} (${parts[p].length} files)…`);
      totalZipBytes += await packBlobZip(parts[p], `${base}_part${p + 1}.zip`);
      if (p < parts.length - 1) await new Promise((r) => setTimeout(r, 450));
    }
    return { mode: "parts", count: valid.length, parts: parts.length, size: totalZipBytes };
  };

  /** Open the browser's file picker. Resolves with a list of File objects. */
  MF.pickFiles = function ({ accept, multiple = true, directory = false } = {}) {
    return new Promise((resolve) => {
      const input = MF.el("input", { type: "file", accept: accept || null, multiple: multiple || null });
      if (directory) { input.webkitdirectory = true; input.removeAttribute("accept"); }
      input.style.display = "none";
      input.addEventListener("change", () => { resolve(Array.from(input.files || [])); input.remove(); });
      input.addEventListener("cancel", () => { resolve([]); input.remove(); });
      document.body.append(input);
      input.click();
    });
  };

  /** Read every file from a drop event, walking into dropped folders. */
  async function filesFromDrop(dt) {
    const entries = Array.from(dt.items || [])
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (!entries.length) return Array.from(dt.files || []);
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
        if (file) { try { Object.defineProperty(file, "relPath", { value: path + file.name }); } catch (e) {} out.push(file); }
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res) => reader.readEntries(res, () => res([])));
          for (const child of batch) await walk(child, path + entry.name + "/");
        } while (batch.length);
      }
    };
    for (const e of entries) await walk(e, "");
    return out;
  }

  /** Make `zone` accept dropped files and folders: onFiles(fileList). */
  MF.dropZone = function (zone, onFiles) {
    let depth = 0;
    zone.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; zone.classList.add("over"); });
    zone.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) zone.classList.remove("over"); });
    zone.addEventListener("drop", async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth = 0;
      zone.classList.remove("over");
      hideGlobalDropOverlay();
      const files = await filesFromDrop(e.dataTransfer);
      if (files.length) onFiles(files);
    });
  };
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

  /* -------------------------------------------------------------- global drop + clipboard paste */
  let globalDragDepth = 0;
  function showGlobalDropOverlay() {
    const ov = $("#global-drop-overlay");
    if (!ov) return;
    const rec = receivers[current];
    const meta = TOOL_META[current];
    const label = rec && meta ? `Drop anywhere to load into ${meta.name}` : "Drop anywhere to open in a MAKFAST tool";
    const sub = $("#global-drop-label");
    if (sub) sub.textContent = label;
    ov.hidden = false;
  }
  function hideGlobalDropOverlay() {
    globalDragDepth = 0;
    const ov = $("#global-drop-overlay");
    if (ov) ov.hidden = true;
  }

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    globalDragDepth++;
    showGlobalDropOverlay();
  });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e) && !globalDragDepth) return;
    globalDragDepth = Math.max(0, globalDragDepth - 1);
    if (!globalDragDepth) hideGlobalDropOverlay();
  });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hideGlobalDropOverlay();
    const files = await filesFromDrop(e.dataTransfer);
    if (files.length) routeIncomingFiles(files, "Dropped");
  });

  document.addEventListener("paste", (e) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = Array.from(dt.files || []).filter((f) => MF.isImage(f) || MF.isPdf(f));
    if (!files.length) return;
    e.preventDefault();
    // Normalize pasted image filenames like "image.png" to unique timestamps
    const named = files.map((f, idx) => {
      if (f.name && f.name !== "image.png") return f;
      const ext = (f.type && f.type.split("/")[1]) || "png";
      return new File([f], `pasted_${Date.now()}_${idx + 1}.${ext.replace("jpeg", "jpg")}`, { type: f.type || "image/png" });
    });
    routeIncomingFiles(named, "Pasted");
  });

  MF.isImage = (f) => /^image\/(jpeg|png|webp|gif|bmp|avif|x-ms-bmp)$/i.test(f.type) ||
    /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);
  MF.isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name);

  MF.stem = (name) => name.replace(/\.[^.]+$/, "");

  /** A short "done" chime. */
  MF.beep = function () {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      [660, 880].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, now + i * 0.14);
        g.gain.exponentialRampToValueAtTime(0.15, now + i * 0.14 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.25);
        o.connect(g).connect(ctx.destination);
        o.start(now + i * 0.14);
        o.stop(now + i * 0.14 + 0.3);
      });
      setTimeout(() => ctx.close(), 1000);
    } catch (e) { /* no audio */ }
  };

  /** True when the keyboard focus is in a text field (so shortcuts should not fire). */
  MF.typing = () => {
    const a = document.activeElement;
    return a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable) && a.type !== "checkbox";
  };

  /* -------------------------------------------------------------- theme & motion */
  function savedThemeChoice() {
    try {
      const t = localStorage.getItem("mf-theme");
      return t === "dark" || t === "light" ? t : "auto";
    } catch (e) { return "auto"; }
  }
  function effectiveTheme() {
    const choice = savedThemeChoice();
    if (choice === "dark" || choice === "light") return choice;
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  function applyThemeChoice(choice) {
    if (choice === "dark" || choice === "light") {
      document.documentElement.dataset.theme = choice;
      try { localStorage.setItem("mf-theme", choice); } catch (e) {}
    } else {
      delete document.documentElement.dataset.theme;
      try { localStorage.removeItem("mf-theme"); } catch (e) {}
    }
    paintThemeUI();
    paintAccentUI();
  }
  function paintThemeUI() {
    const choice = savedThemeChoice();
    const dark = effectiveTheme() === "dark";
    $('meta[name="theme-color"]').setAttribute("content", dark ? "#070818" : "#ECEEFA");
    for (const c of $$("#st-themes [data-theme-choice]")) {
      c.classList.toggle("on", c.dataset.themeChoice === choice);
    }
    const note = $("#st-theme-note");
    if (note) {
      note.textContent = choice === "auto"
        ? `Following system theme (currently ${dark ? "Dark" : "Light"}).`
        : `${choice === "dark" ? "Dark" : "Light"} mode active.`;
    }
  }
  for (const c of $$("#st-themes [data-theme-choice]")) {
    c.addEventListener("click", () => {
      applyThemeChoice(c.dataset.themeChoice);
      MF.toast(`Theme set to ${c.textContent}.`, "ok");
    });
  }

  /* -------------------------------------------------------------- Liquid Glass accent customizer */
  const ACCENT_PRESETS = [
    { id: "nebula", label: "Cyan Nebula", dark: ["#38BDF8", "#A855F7"], light: ["#0284C7", "#4F46E5"] },
    { id: "rose", label: "Rose Neon", dark: ["#FB7185", "#EC4899"], light: ["#E11D48", "#DB2777"] },
    { id: "emerald", label: "Emerald", dark: ["#34D399", "#06B6D4"], light: ["#059669", "#0891B2"] },
    { id: "amber", label: "Solar Gold", dark: ["#FBBF24", "#F97316"], light: ["#D97706", "#EA580C"] },
    { id: "violet", label: "Royal Violet", dark: ["#A78BFA", "#38BDF8"], light: ["#7C3AED", "#2563EB"] },
    { id: "mint", label: "Mint Cyber", dark: ["#22D3EE", "#34D399"], light: ["#0891B2", "#059669"] },
  ];

  function hexLuminance(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
    if (!m) return 0.5;
    const n = parseInt(m[1], 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function loadAccentChoice() {
    try {
      const raw = localStorage.getItem("mf-accent");
      if (!raw) return { id: "nebula" };
      const parsed = JSON.parse(raw);
      if (parsed && parsed.id === "custom" && /^#[0-9a-f]{6}$/i.test(parsed.c1)) {
        return { id: "custom", c1: parsed.c1.toUpperCase(), c2: /^#[0-9a-f]{6}$/i.test(parsed.c2) ? parsed.c2.toUpperCase() : "#A855F7" };
      }
      if (parsed && ACCENT_PRESETS.some((p) => p.id === parsed.id)) return { id: parsed.id };
    } catch (e) {}
    return { id: "nebula" };
  }

  function resolveAccentPair(choice) {
    if (choice.id === "custom") return [choice.c1, choice.c2 || "#A855F7"];
    const p = ACCENT_PRESETS.find((x) => x.id === choice.id) || ACCENT_PRESETS[0];
    return effectiveTheme() === "light" ? p.light : p.dark;
  }

  function paintAccentUI() {
    const choice = loadAccentChoice();
    const [c1, c2] = resolveAccentPair(choice);
    const root = document.documentElement.style;
    if (choice.id === "nebula") {
      root.removeProperty("--accent");
      root.removeProperty("--accent-2");
      root.removeProperty("--cyan");
      root.removeProperty("--info");
      root.removeProperty("--on-cyan");
    } else {
      root.setProperty("--accent", c1);
      root.setProperty("--accent-2", c2);
      root.setProperty("--cyan", c1);
      root.setProperty("--info", c1);
      root.setProperty("--on-cyan", hexLuminance(c1) > 0.36 ? "#04131E" : "#FFFFFF");
    }
    const light = effectiveTheme() === "light";
    for (const btn of $$("#st-accents .accent-pill")) {
      const p = ACCENT_PRESETS.find((x) => x.id === btn.dataset.accentId);
      if (p) {
        const pair = light ? p.light : p.dark;
        btn.style.setProperty("--sw-1", pair[0]);
        btn.style.setProperty("--sw-2", pair[1]);
      }
      const isOn = btn.dataset.accentId === choice.id;
      btn.classList.toggle("on", isOn);
      btn.setAttribute("aria-pressed", String(isOn));
    }
    const customRow = $(".accent-custom-row");
    if (customRow) customRow.classList.toggle("on", choice.id === "custom");
    const p1 = $("#st-accent-c1"), p2 = $("#st-accent-c2"), hexLbl = $("#st-accent-hex");
    if (p1) p1.value = c1;
    if (p2) p2.value = c2;
    if (hexLbl) hexLbl.textContent = `${c1} · ${c2}`;
    window.dispatchEvent(new CustomEvent("mf-accent-change", { detail: { id: choice.id, c1, c2 } }));
  }

  function applyAccentChoice(choice) {
    try {
      if (!choice || choice.id === "nebula") localStorage.removeItem("mf-accent");
      else localStorage.setItem("mf-accent", JSON.stringify(choice));
    } catch (e) {}
    paintAccentUI();
  }

  MF.getAccentColors = () => resolveAccentPair(loadAccentChoice());

  paintThemeUI();
  paintAccentUI();

  function initMotionPref() {
    const toggle = $("#st-anim-toggle");
    if (!toggle) return;
    let enabled = true;
    try { enabled = localStorage.getItem("mf-motion") !== "false"; } catch (e) {}
    toggle.checked = enabled;
    toggle.addEventListener("change", () => {
      const on = toggle.checked;
      if (on) delete document.documentElement.dataset.motion;
      else document.documentElement.dataset.motion = "off";
      try { localStorage.setItem("mf-motion", on ? "true" : "false"); } catch (e) {}
      window.dispatchEvent(new Event("mf-motion-change"));
      MF.toast(on ? "Smooth animations enabled." : "Animations turned off.", "info");
    });
  }

  /* -------------------------------------------------------------- tool order customizer */
  const TOOL_META = {
    compressor: { name: "Image Compressor", desc: "Shrink images to a target KB size", icon: "#i-image", color: "var(--c-compressor)", kind: "image" },
    "image-resizer": { name: "Image Resizer", desc: "SSC, UPSC, Bank, PAN, Passport & custom KB forms", icon: "#i-resize", color: "var(--c-resizer)", kind: "image" },
    "passport-sheet": { name: "Passport A4 Sheet", desc: "Print 6–30 passport photos on A4 / 4×6 PDF or PNG", icon: "#i-grid", color: "var(--c-passportsheet)", kind: "image" },
    "id-card-sheet": { name: "ID Card A4 Sheet", desc: "Print Aadhaar / PAN Front + Back at exact card size on A4", icon: "#i-idcard", color: "var(--c-idcard)", kind: "image", kinds: ["image", "pdf"] },
    "bg-remover": { name: "AI BG Remover", desc: "Remove backgrounds with AI or solid key, swap colors", icon: "#i-bgremove", color: "var(--c-bgremove)", kind: "image" },
    pdf: { name: "PDF Tools", desc: "Merge, rotate, reorder, delete and split PDFs", icon: "#i-pdf", color: "var(--c-pdf)", kind: "pdf" },
    "pdf-to-image": { name: "PDF to Image", desc: "Convert PDF pages to JPG or PNG", icon: "#i-pdf2img", color: "var(--c-pdf2img)", kind: "pdf" },
    "extract-images": { name: "Extract Images", desc: "Pull embedded photos & graphics out of PDFs", icon: "#i-extract", color: "var(--c-extract)", kind: "pdf" },
    "img-to-pdf": { name: "Images to PDF", desc: "Combine JPG, PNG & WEBP images into one PDF", icon: "#i-img2pdf", color: "var(--c-img2pdf)", kind: "image" },
    "compress-pdf": { name: "Compress PDF", desc: "Reduce PDF file size locally", icon: "#i-compress-pdf", color: "var(--c-pdfcompress)", kind: "pdf" },
    "sign-pdf": { name: "Sign & Stamp PDF", desc: "Draw, type, or upload signatures & stamps", icon: "#i-sign", color: "var(--c-signpdf)", kind: "pdf" },
    "pdf-watermark": { name: "PDF Page # & Stamp", desc: "Add Page Numbers & diagonal text watermarks to PDFs", icon: "#i-stamp-pdf", color: "var(--c-pdfstamp)", kind: "pdf" },
    "pdf-security": { name: "PDF Password Lock", desc: "AES-256 protect PDFs or unlock password PDFs", icon: "#i-lock", color: "var(--c-pdfsec)", kind: "pdf" },
    "pdf-text": { name: "PDF Text & OCR", desc: "Extract digital text or OCR scanned PDFs (Eng/Hin)", icon: "#i-text", color: "var(--c-pdftext)", kind: "pdf" },
    "privacy-cleaner": { name: "Privacy Cleaner", desc: "Strip EXIF, GPS location, camera & PDF metadata", icon: "#i-shield", color: "var(--c-privacy)", kind: "image", kinds: ["image", "pdf"] },
    "pdf-redact": { name: "PDF Redact / Hide", desc: "Permanently black-out or blur sensitive details in PDFs", icon: "#i-redact", color: "var(--c-redact)", kind: "pdf" },
    "image-converter": { name: "Image Converter", desc: "Convert HEIC, JPG, PNG, WEBP, BMP, SVG & ICO", icon: "#i-convert", color: "var(--c-imgconvert)", kind: "image" },
    "video-studio": { name: "Reels Video Studio", desc: "Compress MP4, 9:16 Reels crop, Video → GIF / MP3", icon: "#i-video", color: "var(--c-videostudio)", kind: "video" },
    "audio-studio": { name: "Audio Cutter & MP3", desc: "Trim audio waveforms, boost volume & compress MP3/WAV offline", icon: "#i-audio", color: "var(--c-audiostudio)", kind: "audio" },
    "zip-compressor": { name: "ZIP Compressor (25GB)", desc: "Shrink ZIP files up to 25 GB via streaming DEFLATE, photo shrink or split", icon: "#i-zip", color: "var(--c-zipcompress)", kind: "archive" },
    "qr-generator": { name: "QR Code Studio", desc: "UPI payment, Link, WiFi & WhatsApp QRs with custom logo", icon: "#i-qr", color: "var(--c-qr)", kind: "image" },
    "file-renamer": { name: "Bulk File Renamer", desc: "Batch rename files/folders with prefix, numbering & ZIP", icon: "#i-rename", color: "var(--c-renamer)", kind: "archive", kinds: ["image", "pdf", "archive"] },
    watermark: { name: "Watermark Studio", desc: "Text/logo watermarks, scan filters & corners", icon: "#i-studio", color: "var(--c-studio)", kind: "image" },
    crop: { name: "Image Crop", desc: "Crop images one by one with preset ratios", icon: "#i-crop", color: "var(--c-cropper)", kind: "image" },
  };

  /* -------------------------------------------------------------- saved custom presets */
  const presetListeners = new Set();
  function readAllPresets() {
    const raw = MF.store.get("presets", {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }
  function notifyPresetListeners() {
    for (const fn of presetListeners) { try { fn(); } catch (e) {} }
    updateSettingsPresetsSummary();
  }
  function updateSettingsPresetsSummary() {
    const elSum = $("#st-presets-summary");
    if (!elSum) return;
    const all = readAllPresets();
    const scopes = Object.keys(all).filter((k) => Array.isArray(all[k]) && all[k].length);
    const total = scopes.reduce((s, k) => s + all[k].length, 0);
    elSum.textContent = total
      ? `${total} saved custom preset${total === 1 ? "" : "s"} across ${scopes.length} tool${scopes.length === 1 ? "" : "s"}.`
      : "No saved custom presets yet. Save presets directly inside any tool!";
  }

  MF.presets = {
    list(scope) {
      const all = readAllPresets();
      return Array.isArray(all[scope]) ? all[scope] : [];
    },
    save(scope, name, data) {
      const cleanName = String(name || "").trim().slice(0, 32);
      if (!cleanName) return null;
      const all = readAllPresets();
      const arr = Array.isArray(all[scope]) ? all[scope].slice() : [];
      const existing = arr.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
      const item = { id: existing ? existing.id : ("p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)), name: cleanName, data, ts: Date.now() };
      if (existing) arr[arr.indexOf(existing)] = item;
      else arr.unshift(item);
      all[scope] = arr.slice(0, 20);
      MF.store.set("presets", all);
      notifyPresetListeners();
      return item;
    },
    remove(scope, id) {
      const all = readAllPresets();
      if (!Array.isArray(all[scope])) return;
      all[scope] = all[scope].filter((p) => p.id !== id);
      MF.store.set("presets", all);
      notifyPresetListeners();
    },
    exportAll() {
      return JSON.stringify({ app: "MAKFAST", version: 1, presets: readAllPresets() }, null, 2);
    },
    importJson(rawText) {
      const parsed = JSON.parse(rawText);
      const src = parsed && parsed.presets && typeof parsed.presets === "object" ? parsed.presets : parsed;
      if (!src || typeof src !== "object" || Array.isArray(src)) throw new Error("Invalid preset JSON file.");
      const all = readAllPresets();
      let count = 0;
      for (const [scope, list] of Object.entries(src)) {
        if (!Array.isArray(list)) continue;
        const cur = Array.isArray(all[scope]) ? all[scope].slice() : [];
        for (const item of list) {
          if (!item || !item.name || !item.data) continue;
          const cleanName = String(item.name).trim().slice(0, 32);
          if (!cleanName) continue;
          const idx = cur.findIndex((p) => p.name.toLowerCase() === cleanName.toLowerCase());
          const entry = { id: item.id || ("p_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)), name: cleanName, data: item.data, ts: Date.now() };
          if (idx >= 0) cur[idx] = entry;
          else cur.push(entry);
          count++;
        }
        all[scope] = cur.slice(0, 20);
      }
      if (!count) throw new Error("No valid presets found in that JSON file.");
      MF.store.set("presets", all);
      notifyPresetListeners();
      return count;
    },
    clearAll() {
      MF.store.set("presets", {});
      notifyPresetListeners();
    },
  };

  /** Renders a compact Saved Presets bar inside a tool's left control panel. */
  MF.renderPresetBar = function (host, { scope, getData, applyData, title = "Saved Presets" }) {
    if (!host) return { refresh() {} };
    let activeId = null;

    const openSaveModal = () => {
      const input = MF.el("input", { class: "field", type: "text", maxlength: "32", placeholder: "e.g. Exam Form 50KB or Office Watermark" });
      let close = null;
      const submit = () => {
        const name = input.value.trim();
        if (!name) { MF.toast("Enter a preset name first.", "err"); input.focus(); return; }
        const saved = MF.presets.save(scope, name, getData());
        if (saved) activeId = saved.id;
        if (close) close();
        paint();
        MF.toast(`Preset "${name}" saved.`, "ok");
      };
      const wrap = MF.el("div", {}, [
        MF.el("p", { class: "hint", style: { margin: "0 0 10px" } }, "Save the current tool settings as a 1-click preset on this device."),
        input,
        MF.el("div", { class: "row", style: { justifyContent: "flex-end", marginTop: "12px" } }, [
          MF.el("button", { class: "btn ghost", type: "button", onclick: () => close && close() }, "Cancel"),
          MF.el("button", { class: "btn primary", type: "button", onclick: submit }, "Save Preset"),
        ]),
      ]);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
      close = MF.modal(`Save ${title}`, wrap);
      setTimeout(() => input.focus(), 20);
    };

    const paint = () => {
      const list = MF.presets.list(scope);
      const chips = list.length
        ? list.map((p) => MF.el("div", {
            class: "preset-chip" + (p.id === activeId ? " on" : ""),
            role: "button",
            tabindex: "0",
            title: `Apply preset: ${p.name}`,
            onclick: () => {
              activeId = p.id;
              applyData(Object.assign({}, p.data));
              paint();
              MF.toast(`Applied preset "${p.name}".`, "ok");
            },
            onkeydown: (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                activeId = p.id;
                applyData(Object.assign({}, p.data));
                paint();
                MF.toast(`Applied preset "${p.name}".`, "ok");
              }
            },
          }, [
            MF.el("span", {}, p.name),
            MF.el("button", {
              class: "preset-del",
              type: "button",
              title: `Delete ${p.name}`,
              "aria-label": `Delete preset ${p.name}`,
              onclick: (e) => {
                e.stopPropagation();
                if (activeId === p.id) activeId = null;
                MF.presets.remove(scope, p.id);
                MF.toast(`Removed preset "${p.name}".`, "info");
              },
            }, "×"),
          ]))
        : [MF.el("span", { class: "hint", style: { margin: "0" } }, "No saved presets yet. Click + Save to store your current setup.")];

      host.className = "preset-bar";
      host.replaceChildren(
        MF.el("div", { class: "preset-head" }, [
          MF.el("span", { class: "label" }, title),
          MF.el("button", { class: "btn small", type: "button", style: { minHeight: "26px", padding: "3px 10px", fontSize: "11px" }, onclick: openSaveModal }, "+ Save"),
        ]),
        MF.el("div", { class: "preset-chips" }, chips),
      );
    };

    presetListeners.add(paint);
    paint();
    return { refresh: paint };
  };

  /* -------------------------------------------------------------- stats, handoff & split compare */
  function renderLocalStats() {
    const elText = $("#home-stats-text");
    if (!elText) return;
    const s = MF.stats.get();
    if (!s.files) {
      elText.textContent = "Ready · 100% local on-device processing (0 uploads)";
      return;
    }
    const saved = s.savedBytes > 0 ? ` · ${MF.formatSize(s.savedBytes)} saved` : "";
    elText.textContent = `${s.files} file${s.files === 1 ? "" : "s"} processed locally${saved}`;
  }

  MF.stats = {
    get() {
      const s = MF.store.get("stats", { files: 0, savedBytes: 0 });
      return { files: Number(s.files) || 0, savedBytes: Math.max(0, Number(s.savedBytes) || 0) };
    },
    record(files = 0, savedBytes = 0) {
      const cur = this.get();
      MF.store.set("stats", {
        files: cur.files + Math.max(0, Number(files) || 0),
        savedBytes: cur.savedBytes + Math.max(0, Number(savedBytes) || 0),
      });
      renderLocalStats();
    },
    reset() {
      MF.store.set("stats", { files: 0, savedBytes: 0 });
      renderLocalStats();
    },
  };

  const receivers = {};
  MF.registerReceiver = function (toolId, acceptKind, fn) {
    receivers[toolId] = { accept: acceptKind, receive: fn };
  };

  function toFileList(items) {
    return (items || []).map((it, idx) => {
      if (it instanceof File) return it;
      const blob = it && (it.blob || it.outBlob || it.out || it.result);
      const name = (it && (it.name || it.filename || it.outName)) || `makfast_${idx + 1}`;
      const type = (blob && blob.type) || "application/octet-stream";
      return new File([blob], name, { type });
    });
  }

  MF.sendTo = function (targetId, items, verb = "Loaded") {
    const files = toFileList(items);
    if (!files.length) { MF.toast("No output files to send.", "info"); return; }
    location.hash = "#/" + targetId;
    setTimeout(() => {
      const rec = receivers[targetId];
      if (!rec) return;
      if (rec.receive(files) === false) return;
      const name = TOOL_META[targetId]?.name || targetId;
      MF.toast(`${verb} ${files.length} file${files.length === 1 ? "" : "s"} into ${name}.`, "ok");
    }, 50);
  };

  MF.pickSendTarget = function (kind, items, verb = "Sent") {
    const files = toFileList(items);
    if (!files.length) { MF.toast("No ready files yet — process or convert first.", "info"); return; }
    const targets = toolOrder.filter((id) => {
      if (id === current || !receivers[id]) return false;
      const meta = TOOL_META[id];
      return meta && (meta.kinds ? meta.kinds.includes(kind) : meta.kind === kind);
    });
    let close = null;
    const grid = MF.el("div", { class: "send-grid" }, targets.map((id) => {
      const meta = TOOL_META[id];
      const ico = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      ico.setAttribute("width", "18");
      ico.setAttribute("height", "18");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", meta.icon);
      ico.appendChild(use);
      return MF.el("button", {
        class: "send-card",
        type: "button",
        style: { "--tool": meta.color },
        onclick: () => { if (close) close(); MF.sendTo(id, files, verb); },
      }, [
        MF.el("div", { class: "st-ico" }, ico),
        MF.el("div", { class: "st-meta" }, [
          MF.el("b", {}, meta.name),
          MF.el("span", {}, meta.desc),
        ]),
      ]);
    }));
    const wrap = MF.el("div", {}, [
      MF.el("p", { class: "hint", style: { margin: "0 0 12px" } },
        `Send ${files.length} ${kind === "pdf" ? "PDF" : "image"} file${files.length === 1 ? "" : "s"} directly to another tool (no download needed):`),
      grid,
    ]);
    close = MF.modal(`Send to Tool (${files.length})`, wrap);
  };

  function routeIncomingFiles(files, verb) {
    const imgs = files.filter(MF.isImage);
    const pdfs = files.filter(MF.isPdf);
    const vids = files.filter((f) => /^video\//i.test(f.type) || /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(f.name));
    const audios = files.filter((f) => /^audio\//i.test(f.type) || /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(f.name));
    const zips = files.filter((f) => /\.zip$/i.test(f.name) || /^application\/(x-)?zip/i.test(f.type));
    const heics = files.filter((f) => /^image\/hei[cf]$/i.test(f.type) || /\.(heic|heif)$/i.test(f.name));
    if (zips.length) {
      MF.sendTo("zip-compressor", zips, verb);
      return;
    }
    if (heics.length) {
      MF.sendTo("image-converter", heics, verb);
      return;
    }
    if (audios.length) {
      MF.sendTo("audio-studio", audios, verb);
      return;
    }
    if (vids.length) {
      MF.sendTo("video-studio", vids, verb);
      return;
    }
    const rec = receivers[current];
    if (rec) {
      if (rec.accept === "both" && (imgs.length || pdfs.length)) {
        const both = files.filter((f) => MF.isImage(f) || MF.isPdf(f));
        rec.receive(both);
        MF.toast(`${verb} ${both.length} file${both.length === 1 ? "" : "s"} into ${TOOL_META[current]?.name || current}.`, "ok");
        return;
      }
      if (rec.accept === "image" && imgs.length) {
        rec.receive(imgs);
        MF.toast(`${verb} ${imgs.length} image${imgs.length === 1 ? "" : "s"} into ${TOOL_META[current]?.name || current}.`, "ok");
        return;
      }
      if (rec.accept === "pdf" && pdfs.length) {
        rec.receive(pdfs);
        MF.toast(`${verb} ${pdfs.length} PDF${pdfs.length === 1 ? "" : "s"} into ${TOOL_META[current]?.name || current}.`, "ok");
        return;
      }
    }
    if (imgs.length) MF.pickSendTarget("image", imgs, verb);
    else if (pdfs.length) MF.pickSendTarget("pdf", pdfs, verb);
    else MF.toast("Unsupported file type.", "err");
  }

  /** Interactive draggable Before / After split curtain slider. */
  MF.compareSlider = function (beforeUrl, afterUrl, beforeLabel = "Before", afterLabel = "After") {
    const afterImg = MF.el("img", { src: afterUrl, alt: afterLabel, draggable: "false" });
    const beforeImg = MF.el("img", { src: beforeUrl, alt: beforeLabel, draggable: "false" });
    const beforeLayer = MF.el("div", { class: "cmp-before" }, [
      beforeImg,
      MF.el("span", { class: "cmp-tag cmp-tag-l" }, beforeLabel),
    ]);
    const handle = MF.el("div", { class: "cmp-handle", "aria-hidden": "true" }, "↔");
    const line = MF.el("div", { class: "cmp-line" }, handle);
    const wrap = MF.el("div", { class: "cmp-slider", style: { "--pos": "50%" } }, [
      afterImg,
      MF.el("span", { class: "cmp-tag cmp-tag-r" }, afterLabel),
      beforeLayer,
      line,
    ]);

    let dragging = false;
    const setFromClientX = (clientX) => {
      const r = wrap.getBoundingClientRect();
      if (!r.width) return;
      const pct = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
      wrap.style.setProperty("--pos", pct.toFixed(2) + "%");
    };
    wrap.addEventListener("pointerdown", (e) => {
      dragging = true;
      wrap.setPointerCapture(e.pointerId);
      setFromClientX(e.clientX);
    });
    wrap.addEventListener("pointermove", (e) => { if (dragging) setFromClientX(e.clientX); });
    const end = () => { dragging = false; };
    wrap.addEventListener("pointerup", end);
    wrap.addEventListener("pointercancel", end);
    return wrap;
  };
  const DEFAULT_ORDER = Object.keys(TOOL_META);
  let toolOrder = normalizeOrder(MF.store.get("tool-order", DEFAULT_ORDER));

  let favorites = normalizeFavorites(MF.store.get("favorites", []));
  let recentTools = normalizeRecent(MF.store.get("recent-tools", []));

  function normalizeFavorites(list) {
    const valid = new Set(DEFAULT_ORDER);
    const out = [];
    for (const id of Array.isArray(list) ? list : []) {
      if (valid.has(id) && !out.includes(id)) out.push(id);
    }
    return out.slice(0, 12);
  }

  function normalizeRecent(list) {
    const valid = new Set(DEFAULT_ORDER);
    const out = [];
    for (const id of Array.isArray(list) ? list : []) {
      if (valid.has(id) && !out.includes(id)) out.push(id);
    }
    return out.slice(0, 5);
  }

  function effectiveDisplayOrder() {
    if (!favorites.length) return toolOrder;
    const favSet = new Set(favorites);
    return [...favorites, ...toolOrder.filter((id) => !favSet.has(id))];
  }

  MF.getFavorites = () => favorites.slice();
  MF.isFavorite = (id) => favorites.includes(id);
  MF.toggleFavorite = function (id) {
    if (!TOOL_META[id]) return false;
    const idx = favorites.indexOf(id);
    let pinned = false;
    if (idx >= 0) {
      favorites.splice(idx, 1);
    } else {
      favorites.unshift(id);
      favorites = favorites.slice(0, 12);
      pinned = true;
    }
    MF.store.set("favorites", favorites);
    applyToolOrder();
    window.dispatchEvent(new Event("mf-pinned-change"));
    MF.toast(pinned ? `★ Pinned ${TOOL_META[id].name}` : `Unpinned ${TOOL_META[id].name}`, "info");
    return pinned;
  };

  function recordRecentTool(id) {
    if (!TOOL_META[id]) return;
    recentTools = [id, ...recentTools.filter((x) => x !== id)].slice(0, 5);
    MF.store.set("recent-tools", recentTools);
    renderRecentBar();
  }

  function renderRecentBar() {
    const bar = $("#home-recent-bar");
    const list = $("#home-recent-list");
    if (!bar || !list) return;
    if (!recentTools.length) {
      bar.hidden = true;
      list.replaceChildren();
      return;
    }
    bar.hidden = false;
    list.replaceChildren(...recentTools.map((id) => {
      const m = TOOL_META[id];
      return MF.el("a", {
        class: "recent-pill",
        href: "#/" + id,
        style: { "--tool": m.color },
      }, [MF.el("i"), m.name]);
    }));
  }

  function renderPinnedChipCount() {
    const chip = $("#home-pinned-chip");
    if (chip) chip.textContent = `★ Pinned (${favorites.length})`;
  }

  function syncTilePinButton(tile, id) {
    const top = tile.querySelector(".top");
    if (!top) return;
    let btn = top.querySelector(".tile-pin");
    if (!btn) {
      btn = MF.el("button", {
        class: "tile-pin",
        type: "button",
        title: "Pin / Unpin Favorite Tool",
        "aria-label": `Pin ${TOOL_META[id]?.name || id}`,
      }, "★");
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        MF.toggleFavorite(id);
      });
      top.appendChild(btn);
    }
    const on = favorites.includes(id);
    btn.classList.toggle("is-pinned", on);
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? `Unpin ${TOOL_META[id]?.name || id}` : `Pin ${TOOL_META[id]?.name || id} to top`;
  }

  function normalizeOrder(list) {
    const valid = new Set(DEFAULT_ORDER);
    const out = [];
    for (const id of Array.isArray(list) ? list : []) {
      if (valid.has(id) && !out.includes(id)) out.push(id);
    }
    for (const id of DEFAULT_ORDER) {
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  function shortcutLabel(idx) {
    return idx < 8 ? String(idx + 2) : (idx === 8 ? "0" : "");
  }

  function applyToolOrder() {
    const nav = $(".sidebar .nav");
    const tilesHost = $(".tiles");
    const tabbar = $(".tabbar");
    const dispOrder = effectiveDisplayOrder();
    const favSet = new Set(favorites);

    if (nav) {
      const homeLink = nav.querySelector('a[data-page="home"]');
      const byPage = new Map();
      for (const a of nav.querySelectorAll('a[data-page]')) {
        if (a.dataset.page !== "home") byPage.set(a.dataset.page, a);
      }
      const frag = document.createDocumentFragment();
      if (homeLink) frag.appendChild(homeLink);
      if (favorites.length) {
        frag.appendChild(MF.el("div", { class: "nav-sep" }, "★ Pinned"));
      }
      let addedAllSep = false;
      dispOrder.forEach((id, idx) => {
        const a = byPage.get(id);
        if (!a) return;
        const isFav = favSet.has(id);
        if (favorites.length && !isFav && !addedAllSep) {
          addedAllSep = true;
          frag.appendChild(MF.el("div", { class: "nav-sep" }, "All Tools"));
        }
        let star = a.querySelector(".nav-star");
        if (isFav) {
          if (!star) {
            star = MF.el("span", { class: "nav-star", title: "Pinned Favorite" }, "★");
            const numEl = a.querySelector(".num");
            if (numEl) a.insertBefore(star, numEl);
            else a.appendChild(star);
          }
        } else if (star) {
          star.remove();
        }
        let num = a.querySelector(".num");
        const keyLabel = shortcutLabel(idx);
        if (keyLabel) {
          if (!num) {
            num = MF.el("span", { class: "num" });
            a.appendChild(num);
          }
          num.textContent = keyLabel;
        } else if (num) {
          num.remove();
        }
        frag.appendChild(a);
      });
      nav.replaceChildren(frag);
    }

    if (tilesHost) {
      const byHref = new Map();
      for (const tile of tilesHost.querySelectorAll(".tile")) {
        const id = (tile.getAttribute("href") || "").replace(/^#\/?/, "");
        if (id) byHref.set(id, tile);
      }
      const frag = document.createDocumentFragment();
      dispOrder.forEach((id, idx) => {
        const tile = byHref.get(id);
        if (!tile) return;
        tile.style.setProperty("--i", String(idx));
        syncTilePinButton(tile, id);
        frag.appendChild(tile);
      });
      tilesHost.replaceChildren(frag);
    }

    if (tabbar) {
      const homeTab = tabbar.querySelector('a[data-page="home"]');
      const byPage = new Map();
      for (const a of tabbar.querySelectorAll('a[data-page]')) {
        if (a.dataset.page !== "home") byPage.set(a.dataset.page, a);
      }
      const frag = document.createDocumentFragment();
      if (homeTab) frag.appendChild(homeTab);
      for (const id of dispOrder) {
        const a = byPage.get(id);
        if (a) frag.appendChild(a);
      }
      tabbar.replaceChildren(frag);
    }

    renderPinnedChipCount();
    renderRecentBar();
    renderSettingsOrderList();
  }

  function moveTool(id, delta) {
    const i = toolOrder.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= toolOrder.length) return;
    [toolOrder[i], toolOrder[j]] = [toolOrder[j], toolOrder[i]];
    MF.store.set("tool-order", toolOrder);
    applyToolOrder();
  }

  function reorderToolDrop(dragId, targetId) {
    if (!dragId || !targetId || dragId === targetId) return;
    const from = toolOrder.indexOf(dragId);
    const to = toolOrder.indexOf(targetId);
    if (from < 0 || to < 0) return;
    toolOrder.splice(from, 1);
    const insertAt = toolOrder.indexOf(targetId);
    toolOrder.splice(from < to ? insertAt + 1 : insertAt, 0, dragId);
    MF.store.set("tool-order", toolOrder);
    applyToolOrder();
  }

  let dragRowId = null;
  function renderSettingsOrderList() {
    const host = $("#st-order-list");
    if (!host) return;
    const rows = toolOrder.map((id, idx) => {
      const meta = TOOL_META[id];
      const sc = shortcutLabel(idx);
      const posText = sc ? `#${idx + 2} · Alt+${sc}` : `#${idx + 2}`;

      const icoSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icoSvg.setAttribute("width", "18");
      icoSvg.setAttribute("height", "18");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", meta.icon);
      icoSvg.appendChild(use);

      const row = MF.el("div", { class: "st-row", draggable: "true", style: { "--tool": meta.color } }, [
        MF.el("span", { class: "st-grip", "aria-hidden": "true" }, "⋮⋮"),
        MF.el("div", { class: "st-ico" }, icoSvg),
        MF.el("div", { class: "st-meta" }, [
          MF.el("b", {}, meta.name),
          MF.el("span", {}, meta.desc),
        ]),
        MF.el("span", { class: "pill" }, posText),
        MF.el("div", { class: "st-btns" }, [
          MF.el("button", {
            class: "btn small",
            type: "button",
            title: `Move ${meta.name} up`,
            "aria-label": `Move ${id} up`,
            disabled: idx === 0,
            onclick: () => moveTool(id, -1),
          }, "↑"),
          MF.el("button", {
            class: "btn small",
            type: "button",
            title: `Move ${meta.name} down`,
            "aria-label": `Move ${id} down`,
            disabled: idx === toolOrder.length - 1,
            onclick: () => moveTool(id, 1),
          }, "↓"),
        ]),
      ]);

      row.addEventListener("dragstart", (e) => {
        dragRowId = id;
        row.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", id);
      });
      row.addEventListener("dragend", () => {
        dragRowId = null;
        for (const r of host.querySelectorAll(".st-row")) r.classList.remove("dragging", "drop-over");
      });
      row.addEventListener("dragover", (e) => {
        if (!dragRowId || dragRowId === id) return;
        e.preventDefault();
        for (const r of host.querySelectorAll(".st-row")) r.classList.remove("drop-over");
        row.classList.add("drop-over");
      });
      row.addEventListener("drop", (e) => {
        if (!dragRowId) return;
        e.preventDefault();
        row.classList.remove("drop-over");
        reorderToolDrop(dragRowId, id);
      });
      return row;
    });
    host.replaceChildren(...rows);
  }

  function initAccentControls() {
    const host = $("#st-accents");
    if (host) {
      host.replaceChildren(...ACCENT_PRESETS.map((p) => {
        const pair = effectiveTheme() === "light" ? p.light : p.dark;
        return MF.el("button", {
          class: "accent-pill",
          type: "button",
          "data-accent-id": p.id,
          style: { "--sw-1": pair[0], "--sw-2": pair[1] },
          onclick: () => {
            applyAccentChoice({ id: p.id });
            MF.toast(`Liquid Glass glow: ${p.label}.`, "ok");
          },
        }, [
          MF.el("span", { class: "accent-orb" }),
          MF.el("span", {}, p.label),
        ]);
      }));
    }
    const p1 = $("#st-accent-c1"), p2 = $("#st-accent-c2"), resetBtn = $("#st-accent-reset");
    const onCustomPick = () => {
      if (!p1 || !p2) return;
      applyAccentChoice({ id: "custom", c1: p1.value.toUpperCase(), c2: p2.value.toUpperCase() });
    };
    if (p1) p1.addEventListener("input", onCustomPick);
    if (p2) p2.addEventListener("input", onCustomPick);
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        applyAccentChoice({ id: "nebula" });
        MF.toast("Liquid Glass accent reset to Cyan Nebula.", "info");
      });
    }
    paintAccentUI();
  }

  function initPresetsBackupControls() {
    updateSettingsPresetsSummary();
    const expBtn = $("#st-export-presets");
    const impBtn = $("#st-import-presets");
    const clrBtn = $("#st-clear-presets");
    if (expBtn) {
      expBtn.addEventListener("click", () => {
        const all = readAllPresets();
        const total = Object.values(all).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0);
        if (!total) { MF.toast("No custom presets to export yet.", "info"); return; }
        const blob = new Blob([MF.presets.exportAll()], { type: "application/json" });
        MF.download(blob, "makfast-presets.json");
        MF.toast(`Exported ${total} saved preset${total === 1 ? "" : "s"}.`, "ok");
      });
    }
    if (impBtn) {
      impBtn.addEventListener("click", async () => {
        const files = await MF.pickFiles({ accept: ".json,application/json", multiple: false });
        if (!files.length) return;
        try {
          const count = MF.presets.importJson(await files[0].text());
          MF.toast(`Imported ${count} preset${count === 1 ? "" : "s"}.`, "ok");
        } catch (err) {
          MF.toast(err.message || "Could not import presets JSON.", "err");
        }
      });
    }
    if (clrBtn) {
      clrBtn.addEventListener("click", () => {
        MF.presets.clearAll();
        MF.toast("All saved presets cleared.", "info");
      });
    }
  }

  function initSettingsControls() {
    initMotionPref();
    initAccentControls();
    initPresetsBackupControls();
    const btnReset = $("#st-reset-order");
    if (btnReset) {
      btnReset.addEventListener("click", () => {
        toolOrder = DEFAULT_ORDER.slice();
        MF.store.set("tool-order", toolOrder);
        applyToolOrder();
        MF.toast("Tool order reset to default.", "info");
      });
    }
    applyToolOrder();
  }

  /* -------------------------------------------------------------- router */
  const tools = {};
  MF.tool = function (id, def) { tools[id] = def; };
  let current = null;
  let lastToolBeforeHelp = null;

  function pinToolPanels(id) {
    if (!id || id === "home" || id === "settings") return;
    const page = $(`.page[data-page="${id}"]`);
    if (!page) return;
    for (const panel of $$(".tool-body > .panel:not(.flush)", page)) {
      if (panel.dataset.pinnedFoot || panel.querySelector(":scope > .drop")) continue;
      const children = Array.from(panel.children);
      if (!children.length) continue;

      const st = children.find((c) => c.classList.contains("status"));
      let splitIdx = -1;
      if (st) {
        splitIdx = children.indexOf(st);
        const prev = children[splitIdx - 1];
        if (prev && prev.classList.contains("progress")) splitIdx--;
      } else {
        const last = children[children.length - 1];
        if (last && (last.classList.contains("btn") || (last.tagName === "DIV" && !last.classList.contains("btn-grid") && !last.classList.contains("chips") && (last.style.marginTop === "auto" || last.querySelector(":scope > .btn.primary, :scope > .btn.block"))))) {
          splitIdx = children.length - 1;
        }
      }
      if (splitIdx <= 0) continue;

      panel.dataset.pinnedFoot = "1";
      panel.classList.add("has-foot");
      const scrollBox = MF.el("div", { class: "panel-scroll" });
      const footBox = MF.el("div", { class: "panel-foot" });
      for (let i = 0; i < children.length; i++) {
        const ch = children[i];
        if (i < splitIdx) {
          scrollBox.appendChild(ch);
        } else {
          if (ch.classList.contains("progress") || ch.classList.contains("status") || ch.classList.contains("btn") || ch.classList.contains("row") || ch.tagName === "DIV") {
            ch.style.marginTop = "0";
            ch.style.paddingTop = "0";
          }
          footBox.appendChild(ch);
        }
      }
      panel.replaceChildren(scrollBox, footBox);
    }
  }

  function show(id) {
    if (!$$(".page").find((p) => p.dataset.page === id)) id = "home";
    if (id === current) return;
    if (current === "home" && id !== "home") {
      const hs = $("#home-search");
      if (hs && hs.value) {
        hs.value = "";
        hs.dispatchEvent(new Event("input"));
      }
    }
    if (current && current !== "help" && current !== "home" && current !== "settings") {
      lastToolBeforeHelp = current;
    }
    if (current && tools[current]?.onHide) tools[current].onHide();
    current = id;
    if (TOOL_META[id]) recordRecentTool(id);
    if (id === "help") syncHelpToolSelection();
    for (const p of $$(".page")) p.classList.toggle("active", p.dataset.page === id);
    for (const a of $$("[data-page]")) if (a.tagName === "A") a.classList.toggle("active", a.dataset.page === id);
    const activeTab = $(".tabbar a.active");
    if (activeTab && typeof activeTab.scrollIntoView === "function") {
      activeTab.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    }
    const t = tools[id];
    if (t && !t._mounted) { t._mounted = true; t.mount && t.mount(); }
    pinToolPanels(id);
    if (t?.onShow) t.onShow();
    if ($("#main")) $("#main").scrollTop = 0;
    window.scrollTo(0, 0);
    const names = {
      home: "MAKFAST: File Workspace",
      compressor: "Image Compressor · MAKFAST",
      "image-resizer": "Image Resizer & Exam Forms · MAKFAST",
      "passport-sheet": "Passport A4 Photo Sheet · MAKFAST",
      "id-card-sheet": "ID Card Front-Back A4 Sheet · MAKFAST",
      "bg-remover": "AI Background Remover · MAKFAST",
      pdf: "PDF Tools · MAKFAST",
      "pdf-to-image": "PDF to Image · MAKFAST",
      "extract-images": "Extract PDF Images · MAKFAST",
      "img-to-pdf": "Images to PDF · MAKFAST",
      "compress-pdf": "Compress PDF · MAKFAST",
      "sign-pdf": "Sign & Stamp PDF · MAKFAST",
      "pdf-watermark": "PDF Page # & Stamp · MAKFAST",
      "pdf-security": "PDF Password Lock & Unlock · MAKFAST",
      "pdf-text": "PDF Text Extractor & OCR · MAKFAST",
      "privacy-cleaner": "Privacy Metadata Cleaner · MAKFAST",
      "pdf-redact": "PDF Redact / Info Hide · MAKFAST",
      "image-converter": "Image & HEIC Converter · MAKFAST",
      "video-studio": "Reels Video Studio · MAKFAST",
      "audio-studio": "Audio Cutter & MP3 Compressor · MAKFAST",
      "zip-compressor": "25GB ZIP Compressor · MAKFAST",
      "qr-generator": "QR Code Studio (UPI · WiFi · Logo) · MAKFAST",
      "file-renamer": "Bulk File Renamer · MAKFAST",
      watermark: "Watermark & Filters Studio · MAKFAST",
      crop: "Image Crop · MAKFAST",
      settings: "Settings · MAKFAST",
      help: "Help & Support · MAKFAST",
    };
    document.title = names[id] || names.home;
  }
  const route = () => show((location.hash.replace(/^#\/?/, "") || "home").split("?")[0]);
  window.addEventListener("hashchange", route);

  /* -------------------------------------------------------------- Command Palette (Ctrl+K) + PWA Install */
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    for (const btn of $$("#install-btn, #st-install-btn")) btn.hidden = false;
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    for (const btn of $$("#install-btn, #st-install-btn")) btn.hidden = true;
    MF.toast("MAKFAST installed on your device!", "ok");
  });

  async function triggerInstall() {
    if (!deferredInstall) {
      MF.toast("Use your browser menu → Install App / Add to Home Screen.", "info");
      return;
    }
    deferredInstall.prompt();
    const res = await deferredInstall.userChoice.catch(() => null);
    if (res && res.outcome === "accepted") deferredInstall = null;
  }

  MF.openCommandPalette = function () {
    if ($("#cmd-palette-modal")) return;
    let close = null;
    const input = MF.el("input", { class: "field", id: "cmd-search", type: "search", placeholder: "Jump to any tool, theme, or action…", autofocus: true });
    const list = MF.el("div", { class: "cmd-list", id: "cmd-list" });
    let activeIdx = 0;

    const actions = [
      { id: "home", label: "Home Workspace", sub: "Dashboard & overview", badge: "Alt+1", color: "var(--c-home)", run: () => { location.hash = "#/home"; } },
      ...effectiveDisplayOrder().map((id, idx) => ({
        id,
        label: (favorites.includes(id) ? "★ " : "") + TOOL_META[id].name,
        sub: TOOL_META[id].desc,
        badge: favorites.includes(id) ? (shortcutLabel(idx) ? `★ · Alt+${shortcutLabel(idx)}` : "★ Pinned") : (shortcutLabel(idx) ? `Alt+${shortcutLabel(idx)}` : ""),
        color: TOOL_META[id].color,
        run: () => { location.hash = "#/" + id; },
      })),
      { id: "help", label: "Help, Report Problem / Request Tool", sub: "Email mr.ramoliya04@gmail.com", badge: "Support", color: "var(--info)", run: () => MF.openHelpModal() },
      { id: "settings", label: "Settings & Custom Order", sub: "Theme, motion, menu ordering", badge: "", color: "var(--accent)", run: () => { location.hash = "#/settings"; } },
      { id: "theme-dark", label: "Switch to Dark Mode", sub: "Theme preference", badge: "", color: "var(--cyan)", run: () => { applyThemeChoice("dark"); MF.toast("Theme set to Dark Mode.", "ok"); } },
      { id: "theme-light", label: "Switch to Light Mode", sub: "Theme preference", badge: "", color: "var(--warning)", run: () => { applyThemeChoice("light"); MF.toast("Theme set to Light Mode.", "ok"); } },
      ...ACCENT_PRESETS.map((p) => ({
        id: "accent-" + p.id,
        label: `Accent Color: ${p.label}`,
        sub: "Liquid Glass glow customizer",
        badge: "Glow",
        color: effectiveTheme() === "light" ? p.light[0] : p.dark[0],
        run: () => { applyAccentChoice({ id: p.id }); MF.toast(`Liquid Glass glow: ${p.label}.`, "ok"); },
      })),
      ...(deferredInstall ? [{ id: "install", label: "Install MAKFAST App", sub: "Save as desktop / offline app", badge: "PWA", color: "var(--success)", run: triggerInstall }] : []),
    ];

    let visible = actions;
    const paint = () => {
      const q = (input.value || "").trim().toLowerCase();
      visible = q ? actions.filter((a) => (a.label + " " + a.sub + " " + a.id).toLowerCase().includes(q)) : actions;
      if (activeIdx >= visible.length) activeIdx = Math.max(0, visible.length - 1);
      if (!visible.length) {
        list.replaceChildren(MF.el("div", { class: "hint", style: { padding: "14px", textAlign: "center" } }, "No matching tools or commands."));
        return;
      }
      list.replaceChildren(...visible.map((a, i) => MF.el("button", {
        class: "cmd-item" + (i === activeIdx ? " active" : ""),
        type: "button",
        style: { "--tool": a.color },
        onclick: () => { if (close) close(); a.run(); },
      }, [
        MF.el("span", { class: "cmd-dot" }),
        MF.el("span", { class: "cmd-main" }, [MF.el("b", {}, a.label), MF.el("small", {}, a.sub)]),
        a.badge ? MF.el("span", { class: "pill" }, a.badge) : null,
      ])));
    };

    input.addEventListener("input", () => { activeIdx = 0; paint(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); activeIdx = (activeIdx + 1) % Math.max(1, visible.length); paint(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); activeIdx = (activeIdx - 1 + Math.max(1, visible.length)) % Math.max(1, visible.length); paint(); }
      else if (e.key === "Enter" && visible[activeIdx]) { e.preventDefault(); const fn = visible[activeIdx].run; if (close) close(); fn(); }
    });

    paint();
    const wrap = MF.el("div", { id: "cmd-palette-modal" }, [
      input,
      list,
      MF.el("div", { class: "hint", style: { marginTop: "8px", display: "flex", justifyContent: "space-between" } }, [
        MF.el("span", {}, "↑ ↓ navigate · Enter open · Esc close"),
        MF.el("span", {}, "Tip: Ctrl+V anywhere pastes files"),
      ]),
    ]);
    close = MF.modal("Quick Launch (Ctrl+K)", wrap);
    setTimeout(() => input.focus(), 20);
  };

  /* -------------------------------------------------------------- help & support page */
  const SUPPORT_EMAIL = "mr.ramoliya04@gmail.com";
  const FORMSUBMIT_ENDPOINT = `https://formsubmit.co/ajax/${SUPPORT_EMAIL}`;
  MF.SUPPORT_EMAIL = SUPPORT_EMAIL;

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  let helpTopic = "bug";
  function syncHelpToolSelection() {
    const sel = $("#help-tool");
    if (!sel) return;
    if (helpTopic === "feature") {
      sel.value = "new-tool";
    } else if (lastToolBeforeHelp && TOOL_META[lastToolBeforeHelp]) {
      sel.value = lastToolBeforeHelp;
    }
  }

  function initHelpPage() {
    const topicHost = $("#help-topics");
    const toolSelect = $("#help-tool");
    const fromInput = $("#help-from");
    const msgInput = $("#help-msg");
    const diagChk = $("#help-diag");
    const statusEl = $("#help-status");
    const sentBox = $("#help-sent-box");
    const btnDirect = $("#help-send-direct");
    if (!topicHost || !toolSelect || !msgInput || !btnDirect) return;

    const topics = [
      { id: "bug", label: "Tool Not Working / Problem", tag: "Bug Report" },
      { id: "feature", label: "Request a New Tool", tag: "New Tool Request" },
      { id: "feedback", label: "Feedback / Question", tag: "Feedback" },
    ];

    toolSelect.replaceChildren(
      MF.el("option", { value: "general" }, "Whole App / General"),
      MF.el("option", { value: "new-tool" }, "New Tool Suggestion"),
      ...toolOrder.map((id) => MF.el("option", { value: id }, TOOL_META[id].name))
    );
    syncHelpToolSelection();

    const paintTopics = () => {
      topicHost.replaceChildren(...topics.map((t) => MF.el("button", {
        class: "chip" + (t.id === helpTopic ? " on" : ""),
        type: "button",
        "data-topic": t.id,
        onclick: () => {
          helpTopic = t.id;
          if (helpTopic === "feature") toolSelect.value = "new-tool";
          else if (toolSelect.value === "new-tool") {
            toolSelect.value = (lastToolBeforeHelp && TOOL_META[lastToolBeforeHelp]) ? lastToolBeforeHelp : "general";
          }
          paintTopics();
        },
      }, t.label)));
    };
    paintTopics();

    const buildPayload = () => {
      const text = (msgInput.value || "").trim();
      if (!text) {
        MF.toast("Please describe your problem or tool idea first.", "info");
        msgInput.focus();
        return null;
      }
      const topicObj = topics.find((t) => t.id === helpTopic) || topics[0];
      const toolLabel = toolSelect.options[toolSelect.selectedIndex]?.textContent || "General";
      const fromText = (fromInput.value || "").trim();
      const subject = `[MAKFAST ${topicObj.tag}] ${toolLabel}`;
      const diag = diagChk && diagChk.checked
        ? `App: MAKFAST v4.2.0 · Screen: ${window.innerWidth}x${window.innerHeight} · Platform: ${navigator.platform || "Web"}`
        : "";
      const bodyLines = [
        `Type: ${topicObj.tag}`,
        `Tool: ${toolLabel}`,
        fromText ? `From: ${fromText}` : null,
        "",
        "Details:",
        text,
        diag ? "" : null,
        diag ? "---" : null,
        diag || null,
      ].filter((l) => l !== null);
      return { subject, body: bodyLines.join("\n"), topicObj, toolLabel, fromText, text, diag };
    };

    if ($("#help-copy-email")) {
      $("#help-copy-email").addEventListener("click", async () => {
        const ok = await copyTextToClipboard(SUPPORT_EMAIL);
        MF.toast(ok ? `Copied ${SUPPORT_EMAIL}` : SUPPORT_EMAIL, ok ? "ok" : "info");
      });
    }

    let sending = false;
    btnDirect.addEventListener("click", async () => {
      if (sending) return;
      const p = buildPayload();
      if (!p) return;

      sending = true;
      btnDirect.disabled = true;
      sentBox.hidden = true;
      if (statusEl) statusEl.textContent = "Sending message to mr.ramoliya04@gmail.com…";

      try {
        const res = await fetch(FORMSUBMIT_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            name: p.fromText || "MAKFAST User",
            _subject: p.subject,
            type: p.topicObj.tag,
            tool: p.toolLabel,
            message: p.text,
            device: p.diag || "Diagnostics omitted",
            _template: "table",
            _captcha: "false",
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || (data.success !== "true" && data.success !== true)) {
          throw new Error(data.message || `Server returned ${res.status}`);
        }
        msgInput.value = "";
        sentBox.hidden = false;
        sentBox.replaceChildren(
          MF.el("b", {}, `✓ Sent directly to ${SUPPORT_EMAIL}!`),
          MF.el("span", {}, /confirm|activate/i.test(String(data.message || ""))
            ? "First-time FormSubmit setup: owner should check mr.ramoliya04@gmail.com once to activate direct delivery."
            : "Thank you! Your report / tool request has been delivered.")
        );
        if (statusEl) statusEl.textContent = "Message sent cleanly!";
        MF.toast("Message sent to developer!", "ok");
      } catch (err) {
        if (statusEl) statusEl.textContent = "Direct send unavailable offline or blocked — click Gmail Web, Mail App, or Copy Message below.";
        MF.toast("Could not send directly. Try Gmail Web or Copy Message below.", "info");
      } finally {
        sending = false;
        btnDirect.disabled = false;
      }
    });

    $("#help-send-gmail")?.addEventListener("click", () => {
      const p = buildPayload();
      if (!p) return;
      const url = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(SUPPORT_EMAIL)}&su=${encodeURIComponent(p.subject)}&body=${encodeURIComponent(p.body)}`;
      window.open(url, "_blank", "noopener,noreferrer");
      MF.toast("Opening Gmail compose…", "ok");
    });

    $("#help-send-mail")?.addEventListener("click", () => {
      const p = buildPayload();
      if (!p) return;
      const a = document.createElement("a");
      a.href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(p.subject)}&body=${encodeURIComponent(p.body)}`;
      a.click();
      MF.toast("Opening your mail app…", "info");
    });

    $("#help-copy-msg")?.addEventListener("click", async () => {
      const p = buildPayload();
      if (!p) return;
      const full = `To: ${SUPPORT_EMAIL}\nSubject: ${p.subject}\n\n${p.body}`;
      const ok = await copyTextToClipboard(full);
      MF.toast(ok ? "Copied! Paste it in Gmail or WhatsApp." : "Could not access clipboard.", ok ? "ok" : "err");
    });
  }

  MF.openHelpModal = function (defaultTopic) {
    if (defaultTopic) helpTopic = defaultTopic;
    location.hash = "#/help";
  };

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      MF.openCommandPalette();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)) {
      e.preventDefault();
      const d = Number(e.code.slice(5));
      if (d === 1) { location.hash = "#/home"; return; }
      const idx = d === 0 ? 8 : d - 2;
      const target = effectiveDisplayOrder()[idx];
      if (target) location.hash = "#/" + target;
      return;
    }
    const t = tools[current];
    if (t?.onKey && !document.querySelector(".modal")) t.onKey(e);
  });

  /* -------------------------------------------------------------- offline & Web Share Target */
  function readAndClearShareBatch() {
    if (!("indexedDB" in window)) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open("makfast-share", 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("pending")) db.createObjectStore("pending");
        };
        req.onerror = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("pending", "readwrite");
          const store = tx.objectStore("pending");
          const getReq = store.get("batch");
          getReq.onsuccess = () => {
            const payload = getReq.result || null;
            if (payload) store.delete("batch");
            tx.oncomplete = () => { db.close(); resolve(payload); };
            tx.onerror = () => { db.close(); resolve(payload); };
          };
          getReq.onerror = () => { db.close(); resolve(null); };
        };
      } catch (e) { resolve(null); }
    });
  }

  async function consumeSharedBatch() {
    const params = new URLSearchParams(location.search);
    const hadSharedParam = params.has("shared") || params.has("share-target");
    if (hadSharedParam) {
      params.delete("shared");
      params.delete("share-target");
      const qs = params.toString();
      history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
    }

    const batch = await readAndClearShareBatch();
    if (!batch) return;
    const files = (batch.files || [])
      .filter((f) => f && typeof f.arrayBuffer === "function")
      .map((f, idx) => (f instanceof File ? f : new File([f], f.name || `shared_${idx + 1}`, { type: f.type || "application/octet-stream" })));
    if (files.length) {
      routeIncomingFiles(files, "Shared");
    } else if (batch.text || batch.url || batch.title) {
      const msg = [batch.title, batch.text, batch.url].filter(Boolean).join(" · ");
      MF.toast(`Shared to MAKFAST: ${msg.slice(0, 90)}`, "info");
    }
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch((err) => console.warn("SW registration failed:", err));
    });
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.type === "mf-shared-ready") consumeSharedBatch();
    });
  }

  if ("launchQueue" in window && typeof window.launchQueue.setConsumer === "function") {
    window.launchQueue.setConsumer(async (launchParams) => {
      if (!launchParams || !launchParams.files || !launchParams.files.length) return;
      const files = [];
      for (const handle of launchParams.files) {
        try { files.push(await handle.getFile()); } catch (e) {}
      }
      if (files.length) routeIncomingFiles(files, "Opened");
    });
  }

  function initStartupSplash() {
    const splash = $("#intro-splash");
    if (!splash) {
      document.documentElement.classList.remove("intro-active");
      return;
    }
    const video = $("#intro-video");
    const skipBtn = $("#intro-skip");

    const isSharedLaunch = location.search.indexOf("shared=1") !== -1;
    const reduce = isSharedLaunch || document.documentElement.dataset.motion === "off" ||
      (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (reduce) {
      document.documentElement.classList.remove("intro-active");
      splash.remove();
      window.dispatchEvent(new Event("mf-intro-done"));
      return;
    }

    let closed = false;
    let tAuto = 0;
    let tHard = 0;
    const dismiss = () => {
      if (closed) return;
      closed = true;
      clearTimeout(tAuto);
      clearTimeout(tHard);
      document.removeEventListener("keydown", onKey, true);
      document.documentElement.classList.remove("intro-active");
      window.dispatchEvent(new Event("mf-intro-done"));
      splash.classList.add("is-done");
      setTimeout(() => {
        if (video) { try { video.pause(); video.removeAttribute("src"); video.load(); } catch (e) {} }
        splash.remove();
      }, 440);
    };

    const startAutoTimer = () => {
      if (closed || tAuto) return;
      tAuto = setTimeout(dismiss, 3100);
    };

    const onKey = (e) => {
      if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    document.addEventListener("keydown", onKey, true);
    if (skipBtn) skipBtn.addEventListener("click", dismiss);
    splash.addEventListener("click", (e) => { if (e.target === splash || e.target === video) dismiss(); });

    if (video) {
      video.muted = true;
      video.addEventListener("ended", dismiss);
      video.addEventListener("error", dismiss);
      video.addEventListener("playing", startAutoTimer, { once: true });
      if (!video.paused && video.currentTime > 0) startAutoTimer();
      else {
        const p = video.play();
        if (p && typeof p.catch === "function") p.catch(() => dismiss());
      }
    }
    tHard = setTimeout(dismiss, 4800);
  }

  // tools register in their own files; route once everything has loaded
  window.addEventListener("DOMContentLoaded", () => {
    initStartupSplash();
    initSettingsControls();
    initHelpPage();
    renderLocalStats();
    for (const btn of $$("#install-btn, #st-install-btn")) btn.addEventListener("click", triggerInstall);
    if ($("#cmd-trigger")) $("#cmd-trigger").addEventListener("click", MF.openCommandPalette);
    if ($("#home-drop-hub")) MF.dropZone($("#home-drop-hub"), (files) => routeIncomingFiles(files, "Dropped"));
    if ($("#home-browse-any")) {
      $("#home-browse-any").addEventListener("click", async () => {
        const files = await MF.pickFiles({ accept: "image/*,.pdf,.heic,.heif,.svg,.ico,video/*,audio/*,.zip", multiple: true });
        if (files.length) routeIncomingFiles(files, "Opened");
      });
    }
    if ($("#home-recent-clear")) {
      $("#home-recent-clear").addEventListener("click", () => {
        recentTools = [];
        MF.store.set("recent-tools", recentTools);
        renderRecentBar();
        MF.toast("Recent tools cleared.", "info");
      });
    }
    if ($("#st-reset-stats")) {
      $("#st-reset-stats").addEventListener("click", () => {
        MF.stats.reset();
        MF.toast("Local usage stats cleared.", "info");
      });
    }
    route();
    consumeSharedBatch();
  });
})();
