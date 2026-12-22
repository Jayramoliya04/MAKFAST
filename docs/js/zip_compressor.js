/* 25 GB Max ZIP Archive Compressor & Optimizer:
   Reads multi-gigabyte ZIP64 archives (up to 25 GB max) via byte-sliced Central Directory (O(1) RAM),
   supports Target % / Target GB auto-tuning, adaptive embedded photo compression (WebP/JPG),
   streaming DEFLATE compression via CompressionStream('deflate-raw'), file exclusion checkboxes,
   and single up-to-25 GB ZIP64 disk streaming (showSaveFilePicker) or split downloadable parts. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const MAX_ZIP_BYTES = 25 * 1024 * 1024 * 1024; // 25 GB hard limit

  const MODES = [
    { id: "target", label: "Target % / GB (Auto)" },
    { id: "smart", label: "Custom Photo Shrink" },
    { id: "lossless", label: "Lossless DEFLATE Only" },
  ];
  const TARGET_PCTS = [
    { id: 25, label: "25% ↓" },
    { id: 50, label: "50% ↓ (Half)" },
    { id: 70, label: "70% ↓" },
  ];
  const TARGET_UNITS = [
    { id: "GB", label: "GB", factor: 1024 * 1024 * 1024 },
    { id: "MB", label: "MB", factor: 1024 * 1024 },
  ];
  const OUT_TARGETS = [
    ...(typeof window.showSaveFilePicker === "function" ? [{ id: "stream", label: "1 Single ZIP to Disk (Up to 25 GB)" }] : []),
    { id: "split", label: "Split into Download Parts" },
  ];
  const IMG_FMTS = [
    { id: "webp", label: "WebP (Smallest)" },
    { id: "jpg", label: "JPG" },
    { id: "keep", label: "Keep Format" },
  ];
  const IMG_MAX_DIMS = [
    { id: 0, label: "Original px" },
    { id: 2048, label: "2048 px" },
    { id: 1600, label: "1600 px" },
    { id: 1280, label: "1280 px" },
  ];
  const PART_SIZES = [
    { id: 500 * 1024 * 1024, label: "500 MB / part" },
    { id: 1500 * 1024 * 1024, label: "1.5 GB / part" },
    { id: 1900 * 1024 * 1024, label: "1.9 GB / part" },
  ];

  const DEFAULT_SETTINGS = {
    mode: "target",
    shrinkPct: 50,
    targetUnit: "GB",
    imgFmt: "webp",
    imgQuality: 80,
    maxDim: 2048,
    skipJunk: true,
    skipDeflated: true,
    outputTarget: typeof window.showSaveFilePicker === "function" ? "stream" : "split",
    partBytes: 1500 * 1024 * 1024,
  };

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("zip_compressor", {}));
  if (!MODES.some((m) => m.id === settings.mode)) settings.mode = "target";
  if (typeof window.showSaveFilePicker !== "function" && settings.outputTarget === "stream") {
    settings.outputTarget = "split";
  }
  const saveSettings = () => MF.store.set("zip_compressor", settings);

  let srcFile = null;
  let parsedInfo = null;
  let busy = false;
  let cancelFlag = false;
  let paused = false;
  let pauseWaiters = [];
  const wakePauseWaiters = () => {
    const list = pauseWaiters.splice(0);
    for (const fn of list) fn();
  };
  const waitIfPaused = async () => {
    while (paused && !cancelFlag) {
      await new Promise((res) => pauseWaiters.push(res));
    }
  };
  let lastSavedInfo = null;
  let excludedPaths = new Set();

  const IMG_RE = /\.(png|jpe?g|webp|bmp)$/i;
  const ALREADY_COMP_MEDIA_RE = /\.(mp4|mov|m4v|mkv|avi|webm|mp3|aac|ogg|zip|rar|7z|gz|bz2|xz|woff2)$/i;
  const JUNK_RE = /(^|\/)(__MACOSX(\/|$)|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i;
  const SLICE_READ = 4 * 1024 * 1024;
  const STREAM_THRESHOLD = 128 * 1024 * 1024;

  function setStatus(msg) {
    const s = $("#zc-status");
    if (s) s.textContent = msg;
  }

  function logLine(msg) {
    const box = $("#zc-log");
    if (!box) return;
    box.append(el("div", {}, msg));
    while (box.childElementCount > 60) box.firstChild.remove();
    box.scrollTop = box.scrollHeight;
  }

  function decodeName(bytes, flags) {
    const utf8 = (flags & 0x0800) !== 0;
    try {
      return new TextDecoder(utf8 ? "utf-8" : "windows-1252", { fatal: false }).decode(bytes);
    } catch (e) {
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getTargetBytes() {
    if (!srcFile) return 0;
    const pct = clamp(Number(settings.shrinkPct) || 50, 5, 90);
    return Math.max(1024, Math.round(srcFile.size * (1 - pct / 100)));
  }

  function syncTargetSizeInput() {
    const inp = $("#zc-target-val");
    if (!inp) return;
    if (!srcFile) {
      inp.value = settings.targetUnit === "MB" ? "500" : "5.0";
      return;
    }
    const unitObj = TARGET_UNITS.find((u) => u.id === settings.targetUnit) || TARGET_UNITS[0];
    const val = getTargetBytes() / unitObj.factor;
    inp.value = val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val >= 1 ? val.toFixed(2) : val.toFixed(3);
  }

  /* -------------------------------------------------------------- O(1)-RAM ZIP64 Central Directory Parser */
  async function parseZipDirectory(file) {
    const size = file.size;
    if (size < 22) throw new Error("File is too small to be a valid ZIP archive.");

    const tailLen = Math.min(size, 66000);
    const tailStart = size - tailLen;
    const tail = new Uint8Array(await file.slice(tailStart, size).arrayBuffer());
    const tv = new DataView(tail.buffer);

    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tv.getUint32(i, true) === 0x06054b50) {
        const cLen = tv.getUint16(i + 20, true);
        if (i + 22 + cLen <= tail.length) { eocdPos = i; break; }
      }
    }
    if (eocdPos < 0) throw new Error("End of Central Directory (PKZIP) not found. Archive may be corrupted or not a .zip.");

    let totalEntries = tv.getUint16(eocdPos + 10, true);
    let cdSize = tv.getUint32(eocdPos + 12, true);
    let cdOffset = tv.getUint32(eocdPos + 16, true);

    if (eocdPos >= 20 && tv.getUint32(eocdPos - 20, true) === 0x07064b50) {
      const z64Off = Number(tv.getBigUint64(eocdPos - 12, true));
      if (z64Off >= 0 && z64Off + 56 <= size) {
        const zBuf = new Uint8Array(await file.slice(z64Off, z64Off + 56).arrayBuffer());
        const zv = new DataView(zBuf.buffer);
        if (zv.getUint32(0, true) === 0x06064b50) {
          totalEntries = Number(zv.getBigUint64(24, true));
          cdSize = Number(zv.getBigUint64(40, true));
          cdOffset = Number(zv.getBigUint64(48, true));
        }
      }
    }

    if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > size) {
      throw new Error("Invalid ZIP Central Directory offsets (archive truncated or split part only).");
    }

    const entries = [];
    const CHUNK = 8 * 1024 * 1024;
    let filePos = cdOffset;
    const cdEnd = cdOffset + cdSize;
    let leftover = new Uint8Array(0);

    while (filePos < cdEnd || leftover.length > 0) {
      if (filePos < cdEnd && leftover.length < 131072) {
        const nextEnd = Math.min(cdEnd, filePos + CHUNK);
        const fresh = new Uint8Array(await file.slice(filePos, nextEnd).arrayBuffer());
        filePos = nextEnd;
        const merged = new Uint8Array(leftover.length + fresh.length);
        merged.set(leftover, 0);
        merged.set(fresh, leftover.length);
        leftover = merged;
      }

      let p = 0;
      while (p + 46 <= leftover.length) {
        const dv = new DataView(leftover.buffer, leftover.byteOffset + p, leftover.length - p);
        if (dv.getUint32(0, true) !== 0x02014b50) {
          throw new Error("Unexpected signature while reading ZIP Central Directory.");
        }
        const flags = dv.getUint16(8, true);
        const method = dv.getUint16(10, true);
        const dosTime = dv.getUint16(12, true);
        const dosDate = dv.getUint16(14, true);
        const crc = dv.getUint32(16, true);
        let compSize = dv.getUint32(20, true);
        let uncompSize = dv.getUint32(24, true);
        const nLen = dv.getUint16(28, true);
        const xLen = dv.getUint16(30, true);
        const cLen = dv.getUint16(32, true);
        let lfhOffset = dv.getUint32(42, true);
        const recLen = 46 + nLen + xLen + cLen;
        if (p + recLen > leftover.length) break;

        const nameBytes = leftover.subarray(p + 46, p + 46 + nLen);
        const name = decodeName(nameBytes, flags);

        if (xLen >= 4 && (compSize === 0xffffffff || uncompSize === 0xffffffff || lfhOffset === 0xffffffff)) {
          let xp = p + 46 + nLen;
          const xEnd = xp + xLen;
          while (xp + 4 <= xEnd) {
            const xv = new DataView(leftover.buffer, leftover.byteOffset + xp, xEnd - xp);
            const tag = xv.getUint16(0, true);
            const sz = xv.getUint16(2, true);
            if (tag === 0x0001 && xp + 4 + sz <= xEnd) {
              let fp = 4;
              if (uncompSize === 0xffffffff && fp + 8 <= 4 + sz) { uncompSize = Number(xv.getBigUint64(fp, true)); fp += 8; }
              if (compSize === 0xffffffff && fp + 8 <= 4 + sz) { compSize = Number(xv.getBigUint64(fp, true)); fp += 8; }
              if (lfhOffset === 0xffffffff && fp + 8 <= 4 + sz) { lfhOffset = Number(xv.getBigUint64(fp, true)); }
              break;
            }
            xp += 4 + sz;
          }
        }

        const isDir = name.endsWith("/") && uncompSize === 0;
        entries.push({
          name,
          flags,
          method,
          dosTime,
          dosDate,
          crc,
          compSize,
          uncompSize,
          lfhOffset,
          isDir,
          encrypted: (flags & 0x0001) !== 0,
        });
        p += recLen;
      }
      leftover = leftover.subarray(p);
      if (filePos >= cdEnd && p === 0) break;
    }

    let totalUncomp = 0;
    let totalComp = 0;
    let storeCount = 0;
    let deflateCount = 0;
    let imgCount = 0;
    let imgBytes = 0;
    let junkCount = 0;
    let junkBytes = 0;
    let encryptedCount = 0;

    for (const e of entries) {
      if (e.isDir) continue;
      totalUncomp += e.uncompSize;
      totalComp += e.compSize;
      if (e.method === 0) storeCount++;
      else if (e.method === 8) deflateCount++;
      if (e.encrypted) encryptedCount++;
      if (JUNK_RE.test(e.name)) { junkCount++; junkBytes += e.compSize; }
      else if (IMG_RE.test(e.name)) { imgCount++; imgBytes += e.compSize; }
    }

    return {
      entries,
      totalEntries: entries.length,
      fileCount: entries.filter((e) => !e.isDir).length,
      totalUncomp,
      totalComp,
      storeCount,
      deflateCount,
      imgCount,
      imgBytes,
      junkCount,
      junkBytes,
      encryptedCount,
      reportedEntries: totalEntries,
    };
  }

  /* -------------------------------------------------------------- Streaming & Buffer Helpers */
  async function getEntryDataStart(file, lfhOffset) {
    const lfh = new Uint8Array(await file.slice(lfhOffset, lfhOffset + 30).arrayBuffer());
    const dv = new DataView(lfh.buffer);
    if (dv.getUint32(0, true) !== 0x04034b50) {
      throw new Error(`Invalid local file header at offset ${lfhOffset}.`);
    }
    const nLen = dv.getUint16(26, true);
    const xLen = dv.getUint16(28, true);
    return lfhOffset + 30 + nLen + xLen;
  }

  function makeSliceReadable(file, start, length) {
    let pos = start;
    const end = start + length;
    return new ReadableStream({
      async pull(controller) {
        if (cancelFlag) { controller.error(new Error("Cancelled by user")); return; }
        if (pos >= end) { controller.close(); return; }
        const nextEnd = Math.min(end, pos + SLICE_READ);
        const buf = new Uint8Array(await file.slice(pos, nextEnd).arrayBuffer());
        pos = nextEnd;
        controller.enqueue(buf);
      },
    });
  }

  async function readAllFromStream(readable) {
    const reader = readable.getReader();
    const parts = [];
    let total = 0;
    while (true) {
      if (cancelFlag) { try { await reader.cancel(); } catch (e) {} throw new Error("Cancelled by user"); }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.length) {
        parts.push(value);
        total += value.length;
      }
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  async function compressBytesDeflate(rawBytes) {
    const rs = new ReadableStream({
      start(ctrl) {
        const CHUNK = 2 * 1024 * 1024;
        for (let i = 0; i < rawBytes.length; i += CHUNK) {
          ctrl.enqueue(rawBytes.subarray(i, Math.min(rawBytes.length, i + CHUNK)));
        }
        ctrl.close();
      },
    });
    return readAllFromStream(rs.pipeThrough(new CompressionStream("deflate-raw")));
  }

  async function decompressSlice(file, start, compSize, method) {
    const rawStream = makeSliceReadable(file, start, compSize);
    if (method === 0) return readAllFromStream(rawStream);
    if (method === 8) return readAllFromStream(rawStream.pipeThrough(new DecompressionStream("deflate-raw")));
    throw new Error(`Unsupported compression method (${method})`);
  }

  async function encodeBitmapWithOpts(bmp, origName, { fmt, maxDim, qualityPct }) {
    const extMatch = origName.match(/\.([^.]+)$/);
    const origExt = (extMatch ? extMatch[1] : "jpg").toLowerCase();
    let w = bmp.width, h = bmp.height;
    if (maxDim > 0 && Math.max(w, h) > maxDim) {
      const scale = maxDim / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }
    let canvas, ctx;
    if (typeof OffscreenCanvas !== "undefined") {
      canvas = new OffscreenCanvas(w, h);
      ctx = canvas.getContext("2d");
    } else {
      canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext("2d");
    }
    let targetFmt = fmt;
    if (targetFmt === "keep") targetFmt = origExt === "png" ? "png" : origExt === "webp" ? "webp" : "jpg";
    const outMime = targetFmt === "webp" ? "image/webp" : targetFmt === "png" ? "image/png" : "image/jpeg";
    if (outMime === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bmp, 0, 0, w, h);
    const q = clamp(qualityPct / 100, 0.35, 0.95);
    const outBlob = typeof canvas.convertToBlob === "function"
      ? await canvas.convertToBlob({ type: outMime, quality: q })
      : await new Promise((res) => canvas.toBlob(res, outMime, q));
    if (!outBlob) return null;
    const outBytes = new Uint8Array(await outBlob.arrayBuffer());
    const outExt = targetFmt === "webp" ? "webp" : targetFmt === "png" ? "png" : "jpg";
    const stem = origName.replace(/\.[^.]+$/, "");
    return { bytes: outBytes, outName: `${stem}.${outExt}` };
  }

  async function optimizeImageBytes(rawBytes, origName, budgetCtx, origCompSize) {
    const extMatch = origName.match(/\.([^.]+)$/);
    const origExt = (extMatch ? extMatch[1] : "jpg").toLowerCase();
    const mimeIn = origExt === "png" ? "image/png" : origExt === "webp" ? "image/webp" : origExt === "bmp" ? "image/bmp" : "image/jpeg";
    const blob = new Blob([rawBytes], { type: mimeIn });
    const bmp = await createImageBitmap(blob);
    try {
      if (settings.mode !== "target" || !budgetCtx) {
        return await encodeBitmapWithOpts(bmp, origName, {
          fmt: settings.imgFmt,
          maxDim: settings.maxDim,
          qualityPct: settings.imgQuality,
        });
      }

      // Adaptive Target % / GB budget optimization
      const remainingBudget = Math.max(4096, budgetCtx.targetBytes - budgetCtx.writtenSoFar - budgetCtx.remainingFixedEst);
      const ratio = clamp(remainingBudget / Math.max(1, budgetCtx.remainingImgOrig), 0.10, 0.92);
      const desiredBytes = Math.max(2048, Math.round(origCompSize * ratio));

      let qualityPct = ratio <= 0.20 ? 55 : ratio <= 0.38 ? 66 : ratio <= 0.62 ? 78 : 86;
      let maxDim = ratio <= 0.22 ? 1280 : ratio <= 0.45 ? 1600 : ratio <= 0.72 ? 2048 : 0;

      let best = await encodeBitmapWithOpts(bmp, origName, { fmt: "webp", maxDim, qualityPct });
      if (best && best.bytes.length > desiredBytes * 1.15 && (qualityPct > 44 || maxDim === 0 || maxDim > 1080)) {
        const retryQ = Math.max(42, qualityPct - 20);
        const retryDim = maxDim > 0 ? Math.max(960, Math.round(maxDim * 0.72)) : 1440;
        const second = await encodeBitmapWithOpts(bmp, origName, { fmt: "webp", maxDim: retryDim, qualityPct: retryQ });
        if (second && second.bytes.length < best.bytes.length) best = second;
      }
      return best;
    } finally {
      bmp.close();
    }
  }

  /* -------------------------------------------------------------- Streaming ZIP64 Sink Writer */
  class StreamingZipWriter {
    constructor(writeChunk) {
      this.writeChunk = writeChunk;
      this.enc = new TextEncoder();
      this.entries = [];
      this.offset = 0;
      this.usedNames = new Set();
    }

    uniqueName(raw) {
      const clean = String(raw || "file").replace(/^[\\/]+/, "");
      let name = clean;
      let n = 1;
      const dot = clean.lastIndexOf(".");
      const stem = dot > 0 ? clean.slice(0, dot) : clean;
      const ext = dot > 0 ? clean.slice(dot) : "";
      while (this.usedNames.has(name.toLowerCase())) name = `${stem} (${n++})${ext}`;
      this.usedNames.add(name.toLowerCase());
      return name;
    }

    async writePreparedEntry({ name, method, flags = 0, crc, compSize, uncompSize, dosTime, dosDate, writePayload }) {
      const safeName = this.uniqueName(name);
      const nameBytes = this.enc.encode(safeName);
      const useFlags = (flags & ~0x0008) | 0x0800;
      const big = compSize >= 0xffffffff || uncompSize >= 0xffffffff;
      const extraLen = big ? 20 : 0;

      const lfh = new Uint8Array(30 + nameBytes.length + extraLen);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, big ? 45 : 20, true);
      lv.setUint16(6, useFlags, true);
      lv.setUint16(8, method, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc >>> 0, true);
      lv.setUint32(18, compSize >= 0xffffffff ? 0xffffffff : compSize, true);
      lv.setUint32(22, uncompSize >= 0xffffffff ? 0xffffffff : uncompSize, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, extraLen, true);
      lfh.set(nameBytes, 30);
      if (big) {
        const ep = 30 + nameBytes.length;
        lv.setUint16(ep, 0x0001, true);
        lv.setUint16(ep + 2, 16, true);
        lv.setBigUint64(ep + 4, BigInt(uncompSize), true);
        lv.setBigUint64(ep + 12, BigInt(compSize), true);
      }

      const entryOffset = this.offset;
      await this.writeChunk(lfh);
      await writePayload(this.writeChunk);

      this.entries.push({
        nameBytes,
        flags: useFlags,
        method,
        dosTime,
        dosDate,
        crc: crc >>> 0,
        compSize,
        uncompSize,
        offset: entryOffset,
      });
      this.offset += lfh.length + compSize;
      return lfh.length + compSize;
    }

    async writeStreamedDataDescriptorEntry({ name, dosTime, dosDate, compressedReadable, rawUncompSize, crcPromise }) {
      const safeName = this.uniqueName(name);
      const nameBytes = this.enc.encode(safeName);
      const big = rawUncompSize >= 0xffffffff;
      const flags = 0x0800 | 0x0008;

      const lfh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lfh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 45, true);
      lv.setUint16(6, flags, true);
      lv.setUint16(8, 8, true);
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, 0, true);
      lv.setUint32(18, 0, true);
      lv.setUint32(22, 0, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lfh.set(nameBytes, 30);

      const entryOffset = this.offset;
      await this.writeChunk(lfh);

      let compSize = 0;
      const reader = compressedReadable.getReader();
      while (true) {
        if (cancelFlag) { try { await reader.cancel(); } catch (e) {} throw new Error("Cancelled by user"); }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) {
          await this.writeChunk(value);
          compSize += value.length;
        }
      }

      const { crc, uncompSize } = await crcPromise;
      const needZ64Desc = big || compSize >= 0xffffffff || uncompSize >= 0xffffffff;
      const dd = new Uint8Array(needZ64Desc ? 24 : 16);
      const dv = new DataView(dd.buffer);
      dv.setUint32(0, 0x08074b50, true);
      dv.setUint32(4, crc >>> 0, true);
      if (needZ64Desc) {
        dv.setBigUint64(8, BigInt(compSize), true);
        dv.setBigUint64(16, BigInt(uncompSize), true);
      } else {
        dv.setUint32(8, compSize, true);
        dv.setUint32(12, uncompSize, true);
      }
      await this.writeChunk(dd);

      this.entries.push({
        nameBytes,
        flags,
        method: 8,
        dosTime,
        dosDate,
        crc: crc >>> 0,
        compSize,
        uncompSize,
        offset: entryOffset,
      });
      this.offset += lfh.length + compSize + dd.length;
      return lfh.length + compSize + dd.length;
    }

    async finalize() {
      const cdStart = this.offset;
      let cdSize = 0;
      for (const e of this.entries) {
        const bigSize = e.compSize >= 0xffffffff || e.uncompSize >= 0xffffffff;
        const bigOff = e.offset >= 0xffffffff;
        const fieldsLen = (bigSize ? 16 : 0) + (bigOff ? 8 : 0);
        const extraLen = fieldsLen ? 4 + fieldsLen : 0;
        const cdh = new Uint8Array(46 + e.nameBytes.length + extraLen);
        const cv = new DataView(cdh.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, extraLen ? 45 : 20, true);
        cv.setUint16(6, extraLen ? 45 : 20, true);
        cv.setUint16(8, e.flags, true);
        cv.setUint16(10, e.method, true);
        cv.setUint16(12, e.dosTime, true);
        cv.setUint16(14, e.dosDate, true);
        cv.setUint32(16, e.crc >>> 0, true);
        cv.setUint32(20, bigSize ? 0xffffffff : e.compSize, true);
        cv.setUint32(24, bigSize ? 0xffffffff : e.uncompSize, true);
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
            cv.setBigUint64(ep, BigInt(e.uncompSize), true);
            cv.setBigUint64(ep + 8, BigInt(e.compSize), true);
            ep += 16;
          }
          if (bigOff) cv.setBigUint64(ep, BigInt(e.offset), true);
        }
        await this.writeChunk(cdh);
        cdSize += cdh.length;
      }

      const needZip64End = this.entries.length >= 0xffff || cdStart >= 0xffffffff || cdSize >= 0xffffffff;
      if (needZip64End) {
        const z64 = new Uint8Array(56 + 20);
        const zv = new DataView(z64.buffer);
        zv.setUint32(0, 0x06064b50, true);
        zv.setBigUint64(4, 44n, true);
        zv.setUint16(12, 45, true);
        zv.setUint16(14, 45, true);
        zv.setUint32(16, 0, true);
        zv.setUint32(20, 0, true);
        zv.setBigUint64(24, BigInt(this.entries.length), true);
        zv.setBigUint64(32, BigInt(this.entries.length), true);
        zv.setBigUint64(40, BigInt(cdSize), true);
        zv.setBigUint64(48, BigInt(cdStart), true);
        zv.setUint32(56, 0x07064b50, true);
        zv.setUint32(60, 0, true);
        zv.setBigUint64(64, BigInt(cdStart + cdSize), true);
        zv.setUint32(72, 1, true);
        await this.writeChunk(z64);
      }

      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, Math.min(0xffff, this.entries.length), true);
      ev.setUint16(10, Math.min(0xffff, this.entries.length), true);
      ev.setUint32(12, Math.min(0xffffffff, cdSize), true);
      ev.setUint32(16, Math.min(0xffffffff, cdStart), true);
      ev.setUint16(20, 0, true);
      await this.writeChunk(eocd);

      return cdStart + cdSize + (needZip64End ? 76 : 0) + 22;
    }
  }

  /* -------------------------------------------------------------- Feasibility Analysis & UI */
  function analyzePlan() {
    if (!parsedInfo || !srcFile) return null;
    let imgOrigBytes = 0;
    let storeTextBytes = 0;
    let fixedBytes = 0;
    let excludedBytes = 0;
    let junkBytes = 0;
    let activeCount = 0;

    for (const e of parsedInfo.entries) {
      if (e.isDir) continue;
      if (settings.skipJunk && JUNK_RE.test(e.name)) {
        junkBytes += e.compSize;
        continue;
      }
      if (excludedPaths.has(e.name)) {
        excludedBytes += e.compSize;
        continue;
      }
      activeCount++;
      if (!e.encrypted && IMG_RE.test(e.name)) {
        imgOrigBytes += e.compSize;
      } else if (!e.encrypted && e.method === 0 && !ALREADY_COMP_MEDIA_RE.test(e.name)) {
        storeTextBytes += e.compSize;
      } else {
        fixedBytes += e.compSize;
      }
    }

    const estMinBytes = settings.mode === "lossless"
      ? Math.round(imgOrigBytes * 0.92 + storeTextBytes * 0.25 + fixedBytes * 0.98)
      : Math.round(imgOrigBytes * 0.16 + storeTextBytes * 0.25 + fixedBytes * 0.98);
    const estFixedOut = Math.round(storeTextBytes * 0.35 + fixedBytes * 0.99);
    const targetBytes = getTargetBytes();

    return {
      activeCount,
      imgOrigBytes,
      storeTextBytes,
      fixedBytes,
      excludedBytes,
      junkBytes,
      estMinBytes,
      estFixedOut,
      targetBytes,
      reachable: targetBytes >= estMinBytes * 0.98,
    };
  }

  function updateFeasibilityBanner() {
    const box = $("#zc-feasibility");
    if (!box) return;
    const plan = analyzePlan();
    if (!plan) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const exclNote = plan.excludedBytes > 0 ? ` · ${formatSize(plan.excludedBytes)} excluded` : "";

    if (settings.mode === "target") {
      if (plan.reachable) {
        box.style.borderColor = "color-mix(in srgb, var(--success) 55%, transparent)";
        box.innerHTML = `<b style="color:var(--success)">✓ Target ${formatSize(plan.targetBytes)} (${settings.shrinkPct}% ↓) looks reachable!</b> Shrinkable photos + data can reach ~${formatSize(plan.estMinBytes)}${exclNote}.`;
      } else {
        box.style.borderColor = "color-mix(in srgb, var(--warning) 60%, transparent)";
        box.innerHTML = `<b style="color:var(--warning)">⚠ Below floor (~${formatSize(plan.estMinBytes)}):</b> ${formatSize(plan.fixedBytes)} is already-compressed media/archives (can't deflate 50%). App will shrink as small as possible — uncheck large items on the right${exclNote ? ` (${formatSize(plan.excludedBytes)} excluded)` : ""} or split into parts.`;
      }
    } else if (settings.mode === "smart") {
      box.style.borderColor = "color-mix(in srgb, var(--info) 45%, transparent)";
      box.innerHTML = `Estimated output: <b>~${formatSize(plan.estMinBytes)} – ${formatSize(Math.round(plan.imgOrigBytes * 0.5 + plan.estFixedOut))}</b> (${plan.activeCount} selected files${exclNote}).`;
    } else {
      box.style.borderColor = "var(--line)";
      box.innerHTML = `Lossless DEFLATE keeps all photos &amp; videos bit-exact (~${formatSize(plan.estMinBytes)}${exclNote}).`;
    }
  }

  function renderStats() {
    if (!parsedInfo) {
      $("#zc-stat-in").textContent = "—";
      $("#zc-stat-files").textContent = "0";
      $("#zc-stat-ratio").textContent = "—";
      $("#zc-stat-out").textContent = lastSavedInfo ? formatSize(lastSavedInfo.outBytes) : "—";
      return;
    }
    $("#zc-stat-in").textContent = formatSize(srcFile.size);
    const activeFiles = parsedInfo.entries.filter((e) => !e.isDir && !excludedPaths.has(e.name)).length;
    $("#zc-stat-files").textContent = excludedPaths.size
      ? `${activeFiles.toLocaleString()}/${parsedInfo.fileCount.toLocaleString()}`
      : parsedInfo.fileCount.toLocaleString();
    const storePct = parsedInfo.totalUncomp > 0
      ? Math.round((parsedInfo.totalComp / parsedInfo.totalUncomp) * 100)
      : 100;
    $("#zc-stat-ratio").textContent = `${parsedInfo.storeCount} STORE (${storePct}%)`;
    $("#zc-stat-out").textContent = lastSavedInfo
      ? `${formatSize(lastSavedInfo.outBytes)} (${lastSavedInfo.savedPct}%↓)`
      : settings.mode === "target"
      ? `Goal: ${formatSize(getTargetBytes())}`
      : (parsedInfo.imgCount ? `${parsedInfo.imgCount} imgs (${formatSize(parsedInfo.imgBytes)})` : "Ready");
  }

  function renderFileInspector() {
    const empty = $("#zc-empty");
    const box = $("#zc-list");
    if (!srcFile || !parsedInfo) {
      empty.hidden = false;
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    empty.hidden = true;
    box.hidden = false;

    const nonDirs = parsedInfo.entries.filter((e) => !e.isDir);
    const topFiles = nonDirs.slice().sort((a, b) => b.compSize - a.compSize).slice(0, 80);

    const summaryCard = el("div", { class: "zc-row glass", style: { background: "var(--glass-2)", flexWrap: "wrap", gap: "8px", marginBottom: "10px" } }, [
      el("div", { class: "zc-info" }, [
        el("b", {}, `${srcFile.name} (${formatSize(srcFile.size)})`),
        el("span", {},
          `${parsedInfo.fileCount.toLocaleString()} files · ${formatSize(parsedInfo.totalUncomp)} raw · ` +
          `${parsedInfo.imgCount} images · ${parsedInfo.junkCount} junk` +
          (excludedPaths.size ? ` · ${excludedPaths.size} unchecked` : "")),
      ]),
      el("div", { class: "row", style: { gap: "6px" } }, [
        el("button", {
          class: "btn small", type: "button",
          onclick: () => { excludedPaths.clear(); renderStats(); updateFeasibilityBanner(); renderFileInspector(); refreshControlStates(); },
        }, "Select All"),
        el("button", {
          class: "btn small", type: "button",
          onclick: () => {
            for (const e of nonDirs) {
              if (ALREADY_COMP_MEDIA_RE.test(e.name) && e.compSize >= 1024 * 1024) excludedPaths.add(e.name);
            }
            renderStats(); updateFeasibilityBanner(); renderFileInspector(); refreshControlStates();
          },
        }, "Skip Videos/Archives"),
      ]),
    ]);

    const rows = topFiles.map((e) => {
      const mLabel = e.encrypted ? "ENCRYPTED" : e.method === 0 ? "STORE" : e.method === 8 ? "DEFLATE" : `M${e.method}`;
      const tagCol = e.method === 0 ? "var(--warning)" : "var(--text-3)";
      const chk = el("input", { type: "checkbox" });
      chk.checked = !excludedPaths.has(e.name);
      chk.addEventListener("change", () => {
        if (chk.checked) excludedPaths.delete(e.name);
        else excludedPaths.add(e.name);
        renderStats();
        updateFeasibilityBanner();
        refreshControlStates();
      });
      return el("div", { class: "zc-row", style: { opacity: chk.checked ? "1" : "0.52" } }, [
        chk,
        el("div", { class: "zc-info" }, [
          el("b", {}, e.name),
          el("span", {}, `Original: ${formatSize(e.uncompSize)} · Packed: ${formatSize(e.compSize)}`),
        ]),
        el("span", { class: "pill", style: { color: tagCol } }, mLabel),
      ]);
    });

    const footerNote = parsedInfo.fileCount > topFiles.length
      ? [el("div", { class: "hint", style: { textAlign: "center", margin: "8px 0" } }, `Showing top ${topFiles.length} largest files out of ${parsedInfo.fileCount.toLocaleString()} entries (all checked entries will be processed).`)]
      : [];

    box.replaceChildren(summaryCard, ...rows, ...footerNote);
  }

  function refreshControlStates() {
    const isTarget = settings.mode === "target";
    const isSmart = settings.mode === "smart";
    const isSplit = settings.outputTarget === "split";
    const targetBox = $("#zc-target-opts");
    if (targetBox) targetBox.hidden = !isTarget;
    const imgBox = $("#zc-img-opts");
    if (imgBox) imgBox.hidden = !isSmart;
    const partBox = $("#zc-part-opts");
    if (partBox) partBox.hidden = !isSplit;

    const runBtn = $("#zc-run");
    const pauseBtn = $("#zc-pause");
    const stopBtn = $("#zc-stop");
    if (runBtn) {
      const plan = analyzePlan();
      runBtn.disabled = busy || !parsedInfo || (plan && plan.activeCount === 0);
      runBtn.hidden = busy;
      runBtn.textContent = isSplit
        ? "Compress & Download Parts"
        : (isTarget && parsedInfo ? `Compress to ~${formatSize(getTargetBytes())} (Save to Disk)` : "Compress & Save ZIP Directly to Disk");
    }
    if (pauseBtn) {
      pauseBtn.hidden = !busy;
      pauseBtn.disabled = cancelFlag;
      pauseBtn.textContent = paused ? "Resume" : "Pause";
      pauseBtn.classList.toggle("primary", paused);
    }
    if (stopBtn) {
      stopBtn.hidden = !busy;
      stopBtn.disabled = cancelFlag;
    }
    $("#zc-clear").disabled = busy || !srcFile;
  }

  async function loadZipFile(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name) && file.type !== "application/zip" && file.type !== "application/x-zip-compressed") {
      toast("Please choose a .zip archive file.", "err");
      return;
    }
    if (file.size > MAX_ZIP_BYTES) {
      const msg = `${file.name} (${formatSize(file.size)}) exceeds the 25 GB maximum ZIP limit.`;
      setStatus(msg);
      logLine(`Rejected: ${msg}`);
      toast(msg, "err");
      return;
    }
    srcFile = file;
    parsedInfo = null;
    lastSavedInfo = null;
    excludedPaths.clear();
    settings.targetUnit = file.size >= 1024 * 1024 * 1024 ? "GB" : "MB";
    saveSettings();
    renderControls();

    $("#zc-bar").style.width = "0%";
    $("#zc-log").replaceChildren();
    setStatus(`Inspecting ZIP64 Central Directory of ${file.name} (${formatSize(file.size)})…`);
    logLine(`Scanning tail & Central Directory of ${file.name} (${formatSize(file.size)})…`);

    try {
      const info = await parseZipDirectory(file);
      parsedInfo = info;
      syncTargetSizeInput();
      renderStats();
      updateFeasibilityBanner();
      renderFileInspector();
      refreshControlStates();
      const advice = info.storeCount > 0 && info.imgCount > 0
        ? "Uncompressed files + images found — Target % / Auto Shrink will give huge savings."
        : info.imgCount > 0
        ? `${info.imgCount} embedded images found — Target % / WebP shrink can cut size sharply.`
        : info.storeCount > 0
        ? `${info.storeCount} uncompressed (STORE) entries — DEFLATE stream will shrink nicely.`
        : "Files inside are already compressed — uncheck heavy videos/archives on the right or split into parts.";
      setStatus(`Ready · ${info.fileCount.toLocaleString()} files parsed. ${advice}`);
      logLine(`Parsed ${info.fileCount.toLocaleString()} files (${formatSize(info.totalUncomp)} raw). ${advice}`);
      if (info.encryptedCount) logLine(`Note: ${info.encryptedCount} password-protected entries will be copied intact.`);
    } catch (err) {
      srcFile = null;
      parsedInfo = null;
      renderStats();
      updateFeasibilityBanner();
      renderFileInspector();
      refreshControlStates();
      setStatus(err.message || "Could not read ZIP directory.");
      logLine(`Error: ${err.message || err}`);
      toast(err.message || "Invalid or unsupported ZIP file.", "err");
    }
  }

  /* -------------------------------------------------------------- Core Compression Runner */
  async function writeEntryToSink(writer, entry, budgetCtx) {
    if (entry.isDir) return 0;
    if ((settings.skipJunk && JUNK_RE.test(entry.name)) || excludedPaths.has(entry.name)) return -1;

    const dataStart = await getEntryDataStart(srcFile, entry.lfhOffset);

    if (entry.encrypted) {
      const n = await writer.writePreparedEntry({
        name: entry.name,
        method: entry.method,
        flags: entry.flags,
        crc: entry.crc,
        compSize: entry.compSize,
        uncompSize: entry.uncompSize,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        writePayload: async (wc) => {
          for (let pos = dataStart; pos < dataStart + entry.compSize; pos += SLICE_READ) {
            if (cancelFlag) throw new Error("Cancelled by user");
            await wc(new Uint8Array(await srcFile.slice(pos, Math.min(dataStart + entry.compSize, pos + SLICE_READ)).arrayBuffer()));
          }
        },
      });
      if (budgetCtx) budgetCtx.remainingFixedEst = Math.max(0, budgetCtx.remainingFixedEst - entry.compSize);
      return n;
    }

    const canShrinkPhoto = (settings.mode === "smart" || settings.mode === "target") &&
      IMG_RE.test(entry.name) && entry.uncompSize > 0 && entry.uncompSize <= 80 * 1024 * 1024;
    if (canShrinkPhoto) {
      try {
        if (budgetCtx) budgetCtx.writtenSoFar = writer.offset;
        const rawBytes = await decompressSlice(srcFile, dataStart, entry.compSize, entry.method);
        const opt = await optimizeImageBytes(rawBytes, entry.name, budgetCtx, entry.compSize);
        if (budgetCtx) budgetCtx.remainingImgOrig = Math.max(0, budgetCtx.remainingImgOrig - entry.compSize);
        if (opt && opt.bytes && opt.bytes.length > 0 && opt.bytes.length < entry.compSize) {
          const crc = (MF.crc32Update(0xffffffff, opt.bytes) ^ 0xffffffff) >>> 0;
          return writer.writePreparedEntry({
            name: opt.outName,
            method: 0,
            crc,
            compSize: opt.bytes.length,
            uncompSize: opt.bytes.length,
            dosTime: entry.dosTime,
            dosDate: entry.dosDate,
            writePayload: async (wc) => wc(opt.bytes),
          });
        }
      } catch (e) {
        if (budgetCtx) budgetCtx.remainingImgOrig = Math.max(0, budgetCtx.remainingImgOrig - entry.compSize);
      }
    }

    if (entry.method === 8 && settings.skipDeflated) {
      const n = await writer.writePreparedEntry({
        name: entry.name,
        method: 8,
        crc: entry.crc,
        compSize: entry.compSize,
        uncompSize: entry.uncompSize,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        writePayload: async (wc) => {
          for (let pos = dataStart; pos < dataStart + entry.compSize; pos += SLICE_READ) {
            if (cancelFlag) throw new Error("Cancelled by user");
            await wc(new Uint8Array(await srcFile.slice(pos, Math.min(dataStart + entry.compSize, pos + SLICE_READ)).arrayBuffer()));
          }
        },
      });
      if (budgetCtx) budgetCtx.remainingFixedEst = Math.max(0, budgetCtx.remainingFixedEst - entry.compSize);
      return n;
    }

    if (entry.uncompSize > STREAM_THRESHOLD && (entry.method === 0 || entry.method === 8)) {
      let rawStream = makeSliceReadable(srcFile, dataStart, entry.compSize);
      if (entry.method === 8) rawStream = rawStream.pipeThrough(new DecompressionStream("deflate-raw"));

      let crcState = 0xffffffff;
      let rawLen = 0;
      let resolveCrc;
      const crcPromise = new Promise((res) => { resolveCrc = res; });

      const crcTap = new TransformStream({
        transform(chunk, controller) {
          crcState = MF.crc32Update(crcState, chunk);
          rawLen += chunk.length;
          controller.enqueue(chunk);
        },
        flush() {
          resolveCrc({ crc: (crcState ^ 0xffffffff) >>> 0, uncompSize: rawLen });
        },
      });

      const compressedReadable = rawStream.pipeThrough(crcTap).pipeThrough(new CompressionStream("deflate-raw"));
      const n = await writer.writeStreamedDataDescriptorEntry({
        name: entry.name,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        compressedReadable,
        rawUncompSize: entry.uncompSize,
        crcPromise,
      });
      if (budgetCtx) budgetCtx.remainingFixedEst = Math.max(0, budgetCtx.remainingFixedEst - entry.compSize);
      return n;
    }

    if (entry.method === 0 || entry.method === 8) {
      const rawBytes = await decompressSlice(srcFile, dataStart, entry.compSize, entry.method);
      const crc = (MF.crc32Update(0xffffffff, rawBytes) ^ 0xffffffff) >>> 0;
      const defBytes = await compressBytesDeflate(rawBytes);

      if (budgetCtx) {
        const estShare = (!ALREADY_COMP_MEDIA_RE.test(entry.name) && entry.method === 0) ? Math.round(entry.compSize * 0.35) : entry.compSize;
        budgetCtx.remainingFixedEst = Math.max(0, budgetCtx.remainingFixedEst - estShare);
      }

      if (defBytes.length < rawBytes.length && (entry.method === 0 || defBytes.length < entry.compSize)) {
        return writer.writePreparedEntry({
          name: entry.name,
          method: 8,
          crc,
          compSize: defBytes.length,
          uncompSize: rawBytes.length,
          dosTime: entry.dosTime,
          dosDate: entry.dosDate,
          writePayload: async (wc) => wc(defBytes),
        });
      }

      if (entry.method === 8 && entry.compSize <= rawBytes.length) {
        return writer.writePreparedEntry({
          name: entry.name,
          method: 8,
          crc: entry.crc,
          compSize: entry.compSize,
          uncompSize: entry.uncompSize,
          dosTime: entry.dosTime,
          dosDate: entry.dosDate,
          writePayload: async (wc) => {
            for (let pos = dataStart; pos < dataStart + entry.compSize; pos += SLICE_READ) {
              if (cancelFlag) throw new Error("Cancelled by user");
              await wc(new Uint8Array(await srcFile.slice(pos, Math.min(dataStart + entry.compSize, pos + SLICE_READ)).arrayBuffer()));
            }
          },
        });
      }

      return writer.writePreparedEntry({
        name: entry.name,
        method: 0,
        crc,
        compSize: rawBytes.length,
        uncompSize: rawBytes.length,
        dosTime: entry.dosTime,
        dosDate: entry.dosDate,
        writePayload: async (wc) => wc(rawBytes),
      });
    }

    const n = await writer.writePreparedEntry({
      name: entry.name,
      method: entry.method,
      flags: entry.flags,
      crc: entry.crc,
      compSize: entry.compSize,
      uncompSize: entry.uncompSize,
      dosTime: entry.dosTime,
      dosDate: entry.dosDate,
      writePayload: async (wc) => {
        for (let pos = dataStart; pos < dataStart + entry.compSize; pos += SLICE_READ) {
          if (cancelFlag) throw new Error("Cancelled by user");
          await wc(new Uint8Array(await srcFile.slice(pos, Math.min(dataStart + entry.compSize, pos + SLICE_READ)).arrayBuffer()));
        }
      },
    });
    if (budgetCtx) budgetCtx.remainingFixedEst = Math.max(0, budgetCtx.remainingFixedEst - entry.compSize);
    return n;
  }

  function makeBudgetContext() {
    if (settings.mode !== "target") return null;
    const plan = analyzePlan();
    if (!plan) return null;
    return {
      targetBytes: plan.targetBytes,
      remainingImgOrig: plan.imgOrigBytes,
      remainingFixedEst: plan.estFixedOut,
      writtenSoFar: 0,
    };
  }

  async function runStreamToDisk() {
    const outName = srcFile.name.replace(/\.zip$/i, "") + "_compressed.zip";
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: outName,
        types: [{ description: "ZIP Archive", accept: { "application/zip": [".zip"] } }],
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        setStatus("Save picker cancelled.");
        return null;
      }
      throw err;
    }

    const writable = await handle.createWritable();
    const WRITE_BUF = 4 * 1024 * 1024;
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
      if (chunk.length >= WRITE_BUF) {
        await flushWrites();
        await writable.write(chunk);
        return;
      }
      bufParts.push(chunk);
      bufLen += chunk.length;
      if (bufLen >= WRITE_BUF) await flushWrites();
    };

    const writer = new StreamingZipWriter(writeBuffered);
    const budgetCtx = makeBudgetContext();
    const files = parsedInfo.entries.filter((e) => !e.isDir);
    let processedBytes = 0;
    let skipped = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        if (cancelFlag) throw new Error("Cancelled by user");
        await waitIfPaused();
        if (cancelFlag) throw new Error("Cancelled by user");
        const e = files[i];
        const written = await writeEntryToSink(writer, e, budgetCtx);
        if (written === -1) skipped++;
        processedBytes += e.compSize;

        if (i === 0 || i === files.length - 1 || i % 10 === 0 || e.compSize > 10 * 1024 * 1024) {
          const pct = Math.min(98, Math.max(2, Math.round((processedBytes / Math.max(1, parsedInfo.totalComp)) * 98)));
          $("#zc-bar").style.width = `${pct}%`;
          setStatus(`Streaming ${i + 1}/${files.length} · ${formatSize(writer.offset)} written · ${e.name}`);
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      setStatus("Writing ZIP64 Central Directory…");
      const totalOutBytes = await writer.finalize();
      await flushWrites();
      await writable.close();
      return { outBytes: totalOutBytes, parts: 1, skipped };
    } catch (err) {
      try { await writable.abort(); } catch (e) {}
      throw err;
    }
  }

  async function runSplitParts() {
    const base = srcFile.name.replace(/\.zip$/i, "");
    const files = parsedInfo.entries.filter((e) => !e.isDir);
    const partLimit = settings.partBytes;
    const budgetCtx = makeBudgetContext();
    let partIdx = 1;
    let totalOutBytes = 0;
    let skipped = 0;
    let processedBytes = 0;

    let chunks = [];
    let writer = new StreamingZipWriter((c) => { chunks.push(c); });

    const flushPart = async () => {
      if (!writer.entries.length) return;
      const bytes = await writer.finalize();
      const blob = new Blob(chunks, { type: "application/zip" });
      chunks = [];
      totalOutBytes += bytes;
      MF.download(blob, `${base}_compressed_part${partIdx}.zip`);
      logLine(`Downloaded part ${partIdx}: ${formatSize(bytes)} (${writer.entries.length} files)`);
      partIdx++;
      writer = new StreamingZipWriter((c) => { chunks.push(c); });
      await new Promise((r) => setTimeout(r, 450));
    };

    for (let i = 0; i < files.length; i++) {
      if (cancelFlag) throw new Error("Cancelled by user");
      await waitIfPaused();
      if (cancelFlag) throw new Error("Cancelled by user");
      const e = files[i];
      if (!excludedPaths.has(e.name) && e.compSize > 1950 * 1024 * 1024) {
        throw new Error(`"${e.name}" (${formatSize(e.compSize)}) exceeds 1.9 GB browser download part limit — switch Save Target to "1 Single ZIP to Disk (Up to 25 GB)".`);
      }
      if (!excludedPaths.has(e.name) && writer.entries.length > 0 && writer.offset + Math.min(e.compSize, e.uncompSize) > partLimit) {
        await flushPart();
      }
      const written = await writeEntryToSink(writer, e, budgetCtx);
      if (written === -1) skipped++;
      processedBytes += e.compSize;

      if (i === 0 || i === files.length - 1 || i % 10 === 0) {
        const pct = Math.min(98, Math.max(2, Math.round((processedBytes / Math.max(1, parsedInfo.totalComp)) * 98)));
        $("#zc-bar").style.width = `${pct}%`;
        setStatus(`Packing part ${partIdx} · ${i + 1}/${files.length} · ${e.name}`);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    await flushPart();
    return { outBytes: totalOutBytes, parts: partIdx - 1, skipped };
  }

  async function startCompress() {
    if (busy || !srcFile || !parsedInfo) return;
    busy = true;
    cancelFlag = false;
    paused = false;
    wakePauseWaiters();
    lastSavedInfo = null;
    refreshControlStates();
    $("#zc-bar").style.width = "2%";
    const t0 = performance.now();

    try {
      const useSplit = settings.outputTarget === "split" || typeof window.showSaveFilePicker !== "function";
      const res = useSplit ? await runSplitParts() : await runStreamToDisk();
      if (!res) {
        busy = false;
        refreshControlStates();
        return;
      }

      const elapsed = Math.max(0.1, (performance.now() - t0) / 1000).toFixed(1);
      const savedBytes = Math.max(0, srcFile.size - res.outBytes);
      const savedPct = srcFile.size > 0 ? Math.max(0, Math.round((savedBytes / srcFile.size) * 100)) : 0;
      lastSavedInfo = { outBytes: res.outBytes, savedBytes, savedPct };

      $("#zc-bar").style.width = "100%";
      renderStats();
      const summary = `Done in ${elapsed}s! ${formatSize(srcFile.size)} → ${formatSize(res.outBytes)}` +
        (savedBytes > 0 ? ` (saved ${formatSize(savedBytes)} / ${savedPct}%↓)` : "") +
        (res.parts > 1 ? ` across ${res.parts} ZIP parts.` : ".");
      setStatus(summary);
      logLine(summary + (res.skipped ? ` Skipped ${res.skipped} junk/excluded files.` : ""));
      toast(summary, "ok");
      MF.stats.record(parsedInfo.fileCount, savedBytes);
    } catch (err) {
      if (cancelFlag || /cancelled/i.test(err && err.message)) {
        setStatus("ZIP compression cancelled.");
        logLine("Operation cancelled cleanly.");
        toast("Cancelled.", "info");
      } else {
        setStatus(err.message || "Compression failed.");
        logLine(`Error: ${err.message || err}`);
        toast(err.message || "ZIP compression failed.", "err");
      }
      $("#zc-bar").style.width = "0%";
    } finally {
      busy = false;
      paused = false;
      cancelFlag = false;
      wakePauseWaiters();
      refreshControlStates();
    }
  }

  function clearAll() {
    if (busy) return;
    srcFile = null;
    parsedInfo = null;
    lastSavedInfo = null;
    excludedPaths.clear();
    $("#zc-bar").style.width = "0%";
    $("#zc-log").replaceChildren();
    const feas = $("#zc-feasibility");
    if (feas) { feas.hidden = true; feas.replaceChildren(); }
    renderStats();
    updateFeasibilityBanner();
    renderFileInspector();
    refreshControlStates();
    syncTargetSizeInput();
    setStatus("Ready. Drop any ZIP archive up to 25 GB max.");
  }

  function renderControls() {
    const paintModes = () => {
      $("#zc-modes").replaceChildren(...MODES.map((m) => el("button", {
        class: "chip" + (settings.mode === m.id ? " on" : ""),
        type: "button",
        onclick: () => {
          settings.mode = m.id;
          saveSettings();
          paintModes();
          renderStats();
          updateFeasibilityBanner();
          refreshControlStates();
        },
      }, m.label)));
    };

    const paintTargetPcts = () => {
      const host = $("#zc-target-pcts");
      if (!host) return;
      host.replaceChildren(...TARGET_PCTS.map((p) => el("button", {
        class: "chip" + (Number(settings.shrinkPct) === p.id ? " on" : ""),
        type: "button",
        onclick: () => {
          settings.shrinkPct = p.id;
          saveSettings();
          syncTargetUI();
        },
      }, p.label)));
    };

    const paintTargetUnits = () => {
      const host = $("#zc-target-units");
      if (!host) return;
      host.replaceChildren(...TARGET_UNITS.map((u) => el("button", {
        class: "chip" + (settings.targetUnit === u.id ? " on" : ""),
        type: "button",
        onclick: () => {
          settings.targetUnit = u.id;
          saveSettings();
          paintTargetUnits();
          syncTargetSizeInput();
        },
      }, u.label)));
    };

    const syncTargetUI = () => {
      paintTargetPcts();
      paintTargetUnits();
      const pct = clamp(Number(settings.shrinkPct) || 50, 5, 90);
      if ($("#zc-pct-range")) $("#zc-pct-range").value = String(pct);
      if ($("#zc-pct-val")) $("#zc-pct-val").textContent = `${pct}% ↓ (Keep ${100 - pct}%)`;
      syncTargetSizeInput();
      renderStats();
      updateFeasibilityBanner();
      refreshControlStates();
    };

    const paintFmts = () => {
      $("#zc-img-fmts").replaceChildren(...IMG_FMTS.map((f) => el("button", {
        class: "chip" + (settings.imgFmt === f.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.imgFmt = f.id; saveSettings(); paintFmts(); },
      }, f.label)));
    };
    const paintDims = () => {
      $("#zc-img-dims").replaceChildren(...IMG_MAX_DIMS.map((d) => el("button", {
        class: "chip" + (settings.maxDim === d.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.maxDim = d.id; saveSettings(); paintDims(); },
      }, d.label)));
    };
    const paintTargets = () => {
      const host = $("#zc-targets");
      if (!host) return;
      host.replaceChildren(...OUT_TARGETS.map((t) => el("button", {
        class: "chip" + (settings.outputTarget === t.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.outputTarget = t.id; saveSettings(); paintTargets(); refreshControlStates(); },
      }, t.label)));
    };
    const paintParts = () => {
      $("#zc-part-sizes").replaceChildren(...PART_SIZES.map((p) => el("button", {
        class: "chip" + (settings.partBytes === p.id ? " on" : ""),
        type: "button",
        onclick: () => { settings.partBytes = p.id; saveSettings(); paintParts(); },
      }, p.label)));
    };

    paintModes();
    paintTargetPcts();
    paintTargetUnits();
    paintTargets();
    paintFmts();
    paintDims();
    paintParts();

    if ($("#zc-pct-range")) {
      $("#zc-pct-range").value = String(clamp(Number(settings.shrinkPct) || 50, 5, 90));
      $("#zc-pct-val").textContent = `${settings.shrinkPct}% ↓ (Keep ${100 - settings.shrinkPct}%)`;
    }
    syncTargetSizeInput();
    $("#zc-q").value = settings.imgQuality;
    $("#zc-q-val").textContent = `${settings.imgQuality}%`;
    $("#zc-junk").checked = !!settings.skipJunk;
    $("#zc-skip-def").checked = !!settings.skipDeflated;
  }

  function bindStaticControls() {
    $("#zc-pct-range")?.addEventListener("input", (e) => {
      settings.shrinkPct = clamp(Number(e.target.value), 5, 90);
      saveSettings();
      $("#zc-pct-val").textContent = `${settings.shrinkPct}% ↓ (Keep ${100 - settings.shrinkPct}%)`;
      for (const b of document.querySelectorAll("#zc-target-pcts .chip")) {
        b.classList.toggle("on", b.textContent.startsWith(`${settings.shrinkPct}%`));
      }
      syncTargetSizeInput();
      renderStats();
      updateFeasibilityBanner();
      refreshControlStates();
    });

    $("#zc-target-val")?.addEventListener("input", (e) => {
      if (!srcFile) return;
      const val = Number(e.target.value);
      if (!isFinite(val) || val <= 0) return;
      const unitObj = TARGET_UNITS.find((u) => u.id === settings.targetUnit) || TARGET_UNITS[0];
      const targetBytes = val * unitObj.factor;
      settings.shrinkPct = clamp(Math.round((1 - targetBytes / srcFile.size) * 100), 5, 90);
      saveSettings();
      $("#zc-pct-range").value = String(settings.shrinkPct);
      $("#zc-pct-val").textContent = `${settings.shrinkPct}% ↓ (Keep ${100 - settings.shrinkPct}%)`;
      for (const b of document.querySelectorAll("#zc-target-pcts .chip")) {
        b.classList.toggle("on", b.textContent.startsWith(`${settings.shrinkPct}%`));
      }
      renderStats();
      updateFeasibilityBanner();
      refreshControlStates();
    });

    $("#zc-q").addEventListener("input", (e) => {
      settings.imgQuality = Number(e.target.value);
      $("#zc-q-val").textContent = `${settings.imgQuality}%`;
      saveSettings();
    });
    $("#zc-junk").addEventListener("change", (e) => {
      settings.skipJunk = e.target.checked;
      saveSettings();
      updateFeasibilityBanner();
    });
    $("#zc-skip-def").addEventListener("change", (e) => { settings.skipDeflated = e.target.checked; saveSettings(); });

    MF.renderPresetBar($("#zc-presets"), {
      scope: "zip_compressor",
      getData: () => ({
        mode: settings.mode,
        shrinkPct: settings.shrinkPct,
        imgFmt: settings.imgFmt,
        imgQuality: settings.imgQuality,
        maxDim: settings.maxDim,
        skipJunk: settings.skipJunk,
        skipDeflated: settings.skipDeflated,
      }),
      applyData: (data) => {
        Object.assign(settings, data);
        saveSettings();
        renderControls();
        renderStats();
        updateFeasibilityBanner();
        refreshControlStates();
      },
    });
  }

  function mount() {
    renderControls();
    bindStaticControls();
    renderStats();
    updateFeasibilityBanner();
    refreshControlStates();

    const pick = async () => {
      const files = await MF.pickFiles({ accept: ".zip,application/zip", multiple: false });
      if (files.length) loadZipFile(files[0]);
    };
    $("#zc-open").addEventListener("click", pick);
    $("#zc-open2").addEventListener("click", pick);
    MF.dropZone($("#zc-drop"), (files) => {
      const zip = files.find((f) => /\.zip$/i.test(f.name)) || files[0];
      if (zip) loadZipFile(zip);
    });
    $("#zc-run").addEventListener("click", startCompress);
    $("#zc-pause").addEventListener("click", () => {
      if (!busy || cancelFlag) return;
      paused = !paused;
      if (paused) setStatus("Paused — click Resume to continue or Stop to cancel.");
      else {
        setStatus("Resuming ZIP compression…");
        wakePauseWaiters();
      }
      refreshControlStates();
    });
    $("#zc-stop").addEventListener("click", () => {
      if (!busy) return;
      cancelFlag = true;
      paused = false;
      wakePauseWaiters();
      refreshControlStates();
      setStatus("Cancelling cleanly…");
    });
    $("#zc-clear").addEventListener("click", clearAll);
  }

  MF.registerReceiver("zip-compressor", "archive", (files) => {
    const zip = (files || []).find((f) => /\.zip$/i.test(f.name)) || (files && files[0]);
    if (!zip) return false;
    loadZipFile(zip);
    return zip.size <= MAX_ZIP_BYTES;
  });

  MF.tool("zip-compressor", { mount });
})();
