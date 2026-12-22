/* Privacy Metadata Cleaner: inspect & strip EXIF, GPS location, camera info,
   PNG text chunks, and PDF Author/Creator/XMP metadata 100% locally in browser. */
(function () {
  "use strict";
  const { $, el, toast, formatSize } = MF;

  const MODES = [
    { id: "smart", label: "Smart Lossless" },
    { id: "reencode", label: "Deep Re-encode" },
  ];
  const NAMING = [
    { id: "suffix", label: "Add _clean" },
    { id: "same", label: "Keep Filename" },
  ];
  const DEFAULT_SETTINGS = { mode: "smart", naming: "suffix", keepColorProfile: true };

  let items = []; // [{id, file, kind, name, size, url, meta, tags, riskCount, status, outBlob, outUrl, outName, outSize, afterMeta, note}]
  let nextId = 1;
  let busy = false;
  let job = null;

  const settings = Object.assign({}, DEFAULT_SETTINGS, MF.store.get("privacy_cleaner", {}));
  const saveSettings = () => MF.store.set("privacy_cleaner", settings);

  function isSupportedFile(file) {
    return file && (MF.isImage(file) || MF.isPdf(file));
  }

  function cleanFilename(name) {
    if (settings.naming === "same") return name;
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return name + "_clean";
    return name.slice(0, dot) + "_clean" + name.slice(dot);
  }

  /* ---------------------------------------------------------------- JPEG EXIF/GPS inspector & lossless stripper */
  function readU16(bytes, off, le) {
    return le ? (bytes[off] | (bytes[off + 1] << 8)) : ((bytes[off] << 8) | bytes[off + 1]);
  }
  function readU32(bytes, off, le) {
    const v = le
      ? (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24))
      : ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]);
    return v >>> 0;
  }
  function readAscii(bytes, off, len) {
    let s = "";
    const end = Math.min(bytes.length, off + len);
    for (let i = off; i < end; i++) {
      if (bytes[i] === 0) break;
      s += String.fromCharCode(bytes[i]);
    }
    return s.trim();
  }
  function readRational(bytes, off, le) {
    if (off + 8 > bytes.length) return 0;
    const num = readU32(bytes, off, le);
    const den = readU32(bytes, off + 4, le);
    return den ? num / den : 0;
  }

  function parseTiffExif(tiff, meta) {
    if (tiff.length < 8) return;
    const le = tiff[0] === 0x49 && tiff[1] === 0x49;
    const be = tiff[0] === 0x4d && tiff[1] === 0x4d;
    if (!le && !be) return;
    if (readU16(tiff, 2, le) !== 42) return;
    const ifd0Off = readU32(tiff, 4, le);

    let exifOff = 0;
    let gpsOff = 0;

    const readIfd = (baseOff, cb) => {
      if (baseOff <= 0 || baseOff + 2 > tiff.length) return;
      const count = readU16(tiff, baseOff, le);
      for (let i = 0; i < count; i++) {
        const ent = baseOff + 2 + i * 12;
        if (ent + 12 > tiff.length) break;
        const tag = readU16(tiff, ent, le);
        const type = readU16(tiff, ent + 2, le);
        const cnt = readU32(tiff, ent + 4, le);
        const valOff = readU32(tiff, ent + 8, le);
        const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
        const byteLen = (typeSizes[type] || 1) * cnt;
        const dataPos = byteLen <= 4 ? ent + 8 : valOff;
        cb(tag, type, cnt, dataPos, valOff);
      }
    };

    readIfd(ifd0Off, (tag, type, cnt, pos, rawVal) => {
      if (tag === 0x010f && type === 2) meta.CameraMake = readAscii(tiff, pos, cnt);
      else if (tag === 0x0110 && type === 2) meta.CameraModel = readAscii(tiff, pos, cnt);
      else if (tag === 0x0112) meta.Orientation = type === 3 ? readU16(tiff, pos, le) : (rawVal & 0xffff);
      else if (tag === 0x0131 && type === 2) meta.Software = readAscii(tiff, pos, cnt);
      else if (tag === 0x0132 && type === 2) meta.DateTime = readAscii(tiff, pos, cnt);
      else if (tag === 0x013b && type === 2) meta.Artist = readAscii(tiff, pos, cnt);
      else if (tag === 0x8298 && type === 2) meta.Copyright = readAscii(tiff, pos, cnt);
      else if (tag === 0x8769) exifOff = rawVal;
      else if (tag === 0x8825) gpsOff = rawVal;
    });

    if (exifOff) {
      readIfd(exifOff, (tag, type, cnt, pos) => {
        if (tag === 0x9003 && type === 2) meta.DateTaken = readAscii(tiff, pos, cnt);
        else if (tag === 0x9286) meta.UserComment = true;
      });
    }

    if (gpsOff) {
      let latRef = "N", lonRef = "E", lat = null, lon = null;
      readIfd(gpsOff, (tag, type, cnt, pos) => {
        if (tag === 0x0001 && type === 2) latRef = readAscii(tiff, pos, cnt) || "N";
        else if (tag === 0x0003 && type === 2) lonRef = readAscii(tiff, pos, cnt) || "E";
        else if (tag === 0x0002 && type === 5 && cnt >= 3 && pos + 24 <= tiff.length) {
          const d = readRational(tiff, pos, le);
          const m = readRational(tiff, pos + 8, le);
          const s = readRational(tiff, pos + 16, le);
          lat = (d + m / 60 + s / 3600) * (latRef === "S" ? -1 : 1);
        } else if (tag === 0x0004 && type === 5 && cnt >= 3 && pos + 24 <= tiff.length) {
          const d = readRational(tiff, pos, le);
          const m = readRational(tiff, pos + 8, le);
          const s = readRational(tiff, pos + 16, le);
          lon = (d + m / 60 + s / 3600) * (lonRef === "W" ? -1 : 1);
        }
      });
      if (lat != null && lon != null && isFinite(lat) && isFinite(lon)) {
        meta.GPS = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      } else {
        meta.GPS = "Present (GPS IFD)";
      }
    }
  }

  function inspectJpeg(bytes) {
    const meta = {};
    const segments = [];
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { isJpeg: false, meta, segments };
    let pos = 2;
    while (pos + 4 <= bytes.length) {
      if (bytes[pos] !== 0xff) break;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;
      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda) {
        segments.push({ marker, rawStart: pos - 2, isEntropy: marker === 0xda });
        break;
      }
      if (marker >= 0xd0 && marker <= 0xd7) continue;
      if (pos + 2 > bytes.length) break;
      const segLen = (bytes[pos] << 8) | bytes[pos + 1];
      if (segLen < 2 || pos + segLen > bytes.length) break;
      const segStart = pos - 2;
      const payload = bytes.subarray(pos + 2, pos + segLen);
      segments.push({ marker, start: segStart, end: pos + segLen });

      if (marker === 0xe1 && payload.length >= 6) {
        const hdr6 = readAscii(payload, 0, 6);
        if (hdr6 === "Exif") {
          meta.HasEXIF = "Yes";
          parseTiffExif(payload.subarray(6), meta);
        } else {
          const headStr = new TextDecoder("latin1").decode(payload.subarray(0, Math.min(40, payload.length)));
          if (headStr.includes("adobe.com/xap")) meta.HasXMP = "Yes";
        }
      } else if (marker === 0xed) {
        meta.HasIPTC = "Yes";
      } else if (marker === 0xfe) {
        meta.Comment = new TextDecoder("utf-8", { fatal: false }).decode(payload).slice(0, 120) || "Present";
      } else if (marker === 0xe2) {
        const headStr = new TextDecoder("latin1").decode(payload.subarray(0, Math.min(16, payload.length)));
        if (headStr.includes("ICC_PROFILE")) meta.ICCProfile = "Present";
      }
      pos += segLen;
    }
    return { isJpeg: true, meta, segments };
  }

  function stripJpegLossless(bytes, keepIcc) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    const chunks = [bytes.subarray(0, 2)];
    let pos = 2;
    let strippedBytes = 0;

    while (pos + 2 <= bytes.length) {
      if (bytes[pos] !== 0xff) return null;
      const segStart = pos;
      while (pos < bytes.length && bytes[pos] === 0xff) pos++;
      if (pos >= bytes.length) break;
      const marker = bytes[pos++];

      if (marker === 0xda) {
        chunks.push(bytes.subarray(segStart));
        const total = chunks.reduce((s, c) => s + c.length, 0);
        const out = new Uint8Array(total);
        let o = 0;
        for (const c of chunks) { out.set(c, o); o += c.length; }
        return { bytes: out, strippedBytes };
      }
      if (marker === 0xd9) {
        chunks.push(bytes.subarray(segStart, pos));
        break;
      }
      if (pos + 2 > bytes.length) return null;
      const segLen = (bytes[pos] << 8) | bytes[pos + 1];
      const segEnd = pos + segLen;
      if (segLen < 2 || segEnd > bytes.length) return null;
      const payload = bytes.subarray(pos + 2, segEnd);

      const isApp = marker >= 0xe1 && marker <= 0xef;
      const isCom = marker === 0xfe;
      let keep = !isApp && !isCom;
      if (marker === 0xe2 && keepIcc) {
        const head = new TextDecoder("latin1").decode(payload.subarray(0, Math.min(14, payload.length)));
        if (head.includes("ICC_PROFILE")) keep = true;
      }
      if (keep) chunks.push(bytes.subarray(segStart, segEnd));
      else strippedBytes += segEnd - segStart;

      pos = segEnd;
    }
    return null;
  }

  /* ---------------------------------------------------------------- PNG metadata inspector & lossless stripper */
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  function isPngBytes(bytes) {
    if (bytes.length < 8) return false;
    for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
    return true;
  }
  function inspectPng(bytes) {
    const meta = {};
    if (!isPngBytes(bytes)) return { isPng: false, meta };
    let pos = 8;
    const dec = new TextDecoder("latin1");
    while (pos + 12 <= bytes.length) {
      const len = readU32(bytes, pos, false);
      const type = dec.decode(bytes.subarray(pos + 4, pos + 8));
      const dataStart = pos + 8;
      const next = dataStart + len + 4;
      if (next > bytes.length) break;
      if (type === "eXIf") {
        meta.HasEXIF = "Yes";
        parseTiffExif(bytes.subarray(dataStart, dataStart + len), meta);
      } else if (type === "tEXt" || type === "iTXt" || type === "zTXt") {
        meta.TextChunks = (meta.TextChunks || 0) + 1;
        if (type === "tEXt") {
          const kv = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(dataStart, dataStart + Math.min(120, len))).replace(/\0/g, ": ");
          if (kv && !meta.SampleText) meta.SampleText = kv;
        }
      } else if (type === "tIME") {
        meta.Timestamp = "Embedded (tIME)";
      } else if (type === "iCCP") {
        meta.ICCProfile = "Present";
      }
      pos = next;
      if (type === "IEND") break;
    }
    return { isPng: true, meta };
  }

  function stripPngLossless(bytes, keepIcc) {
    if (!isPngBytes(bytes)) return null;
    const chunks = [bytes.subarray(0, 8)];
    let pos = 8;
    let strippedBytes = 0;
    const dec = new TextDecoder("latin1");
    const DROP = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
    if (!keepIcc) DROP.add("iCCP");

    while (pos + 12 <= bytes.length) {
      const len = readU32(bytes, pos, false);
      const type = dec.decode(bytes.subarray(pos + 4, pos + 8));
      const next = pos + 12 + len;
      if (next > bytes.length) return null;
      if (DROP.has(type)) strippedBytes += next - pos;
      else chunks.push(bytes.subarray(pos, next));
      pos = next;
      if (type === "IEND") break;
    }
    const total = chunks.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return { bytes: out, strippedBytes };
  }

  /* ---------------------------------------------------------------- PDF metadata inspector */
  async function inspectPdf(bytes) {
    const meta = {};
    const doc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
    const check = (k, v) => {
      const s = (v == null ? "" : String(v)).trim();
      if (s) meta[k] = s;
    };
    check("Title", doc.getTitle());
    check("Author", doc.getAuthor());
    check("Subject", doc.getSubject());
    check("Creator", doc.getCreator());
    check("Producer", doc.getProducer());
    const kw = doc.getKeywords();
    if (kw && String(kw).trim()) meta.Keywords = String(kw).trim();
    const cd = doc.getCreationDate();
    if (cd) meta.Created = cd.toISOString().slice(0, 19).replace("T", " ");
    const md = doc.getModificationDate();
    if (md) meta.Modified = md.toISOString().slice(0, 19).replace("T", " ");
    try {
      if (doc.catalog && doc.catalog.has(PDFLib.PDFName.of("Metadata"))) {
        meta.HasXMP = "Yes (XML Metadata Stream)";
      }
    } catch (e) {}
    return meta;
  }

  function summarizeTags(kind, meta) {
    const tags = [];
    let risks = 0;
    if (kind === "pdf") {
      if (meta.Author) { tags.push({ label: "Author: " + meta.Author.slice(0, 18), cls: "risk" }); risks++; }
      if (meta.Creator || meta.Producer) { tags.push({ label: "Software Info", cls: "warn" }); risks++; }
      if (meta.Title || meta.Subject || meta.Keywords) { tags.push({ label: "Doc Properties", cls: "warn" }); risks++; }
      if (meta.HasXMP) { tags.push({ label: "XMP Stream", cls: "warn" }); risks++; }
      if (meta.Created || meta.Modified) { tags.push({ label: "Timestamps", cls: "warn" }); risks++; }
    } else {
      if (meta.GPS) { tags.push({ label: "GPS Location!", cls: "risk" }); risks++; }
      if (meta.CameraMake || meta.CameraModel) { tags.push({ label: [meta.CameraMake, meta.CameraModel].filter(Boolean).join(" ").slice(0, 22), cls: "risk" }); risks++; }
      if (meta.DateTaken || meta.DateTime) { tags.push({ label: "Capture Date", cls: "warn" }); risks++; }
      if (meta.Software || meta.Artist || meta.Copyright) { tags.push({ label: "Author / App", cls: "warn" }); risks++; }
      if (meta.HasXMP || meta.HasIPTC || meta.Comment) { tags.push({ label: "XMP / IPTC", cls: "warn" }); risks++; }
      if (meta.TextChunks) { tags.push({ label: `${meta.TextChunks} PNG Text`, cls: "warn" }); risks++; }
      if (meta.Timestamp) { tags.push({ label: "PNG Timestamp", cls: "warn" }); risks++; }
      if (meta.HasEXIF && !tags.length) { tags.push({ label: "EXIF Header", cls: "warn" }); risks++; }
    }
    if (!tags.length) tags.push({ label: "Clean · No Metadata", cls: "safe" });
    return { tags, risks };
  }

  async function inspectItemFile(file) {
    const kind = MF.isPdf(file) ? "pdf" : "image";
    const bytes = new Uint8Array(await file.arrayBuffer());
    let meta = {};
    if (kind === "pdf") {
      meta = await inspectPdf(bytes);
    } else {
      const jpg = inspectJpeg(bytes);
      if (jpg.isJpeg) meta = jpg.meta;
      else {
        const png = inspectPng(bytes);
        if (png.isPng) meta = png.meta;
      }
    }
    const { tags, risks } = summarizeTags(kind, meta);
    return { kind, bytes, meta, tags, riskCount: risks };
  }

  async function cleanSingleItem(it) {
    const bytes = new Uint8Array(await it.file.arrayBuffer());

    if (it.kind === "pdf") {
      const pdfDoc = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
      pdfDoc.setTitle("");
      pdfDoc.setAuthor("");
      pdfDoc.setSubject("");
      pdfDoc.setKeywords([]);
      pdfDoc.setCreator("");
      pdfDoc.setProducer("");
      try {
        const infoRef = pdfDoc.context.trailerInfo.Info;
        if (infoRef) {
          const infoDict = pdfDoc.context.lookup(infoRef);
          if (infoDict && typeof infoDict.delete === "function") {
            for (const key of ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"]) {
              infoDict.delete(PDFLib.PDFName.of(key));
            }
          }
        }
      } catch (e) {}
      try {
        if (pdfDoc.catalog && pdfDoc.catalog.has(PDFLib.PDFName.of("Metadata"))) {
          pdfDoc.catalog.delete(PDFLib.PDFName.of("Metadata"));
        }
      } catch (e) {}

      const saved = await pdfDoc.save({ useObjectStreams: true });
      const blob = new Blob([saved], { type: "application/pdf" });
      const afterMeta = await inspectPdf(saved);
      return { blob, afterMeta, note: "PDF Info & XMP stripped" };
    }

    // Image cleaning
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = isPngBytes(bytes);
    const orientation = it.meta.Orientation || 1;

    if (settings.mode === "smart" && isJpeg && orientation === 1) {
      const stripped = stripJpegLossless(bytes, settings.keepColorProfile);
      if (stripped) {
        const blob = new Blob([stripped.bytes], { type: "image/jpeg" });
        const afterMeta = inspectJpeg(stripped.bytes).meta;
        return {
          blob,
          afterMeta,
          note: stripped.strippedBytes > 0 ? `Lossless · stripped ${formatSize(stripped.strippedBytes)}` : "Already clean (lossless)",
        };
      }
    }

    if (settings.mode === "smart" && isPng) {
      const stripped = stripPngLossless(bytes, settings.keepColorProfile);
      if (stripped) {
        const blob = new Blob([stripped.bytes], { type: "image/png" });
        const afterMeta = inspectPng(stripped.bytes).meta;
        return {
          blob,
          afterMeta,
          note: stripped.strippedBytes > 0 ? `Lossless · stripped ${formatSize(stripped.strippedBytes)}` : "Already clean (lossless)",
        };
      }
    }

    // Re-encode path (bakes EXIF orientation or handles WEBP / BMP / AVIF / Deep Re-encode)
    const mime = isPng ? "image/png" : (it.file.type === "image/webp" ? "image/webp" : "image/jpeg");
    let bmp;
    try {
      bmp = await createImageBitmap(it.file, { imageOrientation: "from-image" });
    } catch (e) {
      bmp = await createImageBitmap(it.file);
    }
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      const ctx = canvas.getContext("2d");
      if (mime === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(bmp, 0, 0);
      const blob = await new Promise((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error("Re-encode failed"))), mime, 0.95)
      );
      canvas.width = 0; canvas.height = 0;
      return {
        blob,
        afterMeta: {},
        note: orientation > 1 ? "Oriented & EXIF wiped" : "Re-encoded · 0 metadata",
      };
    } finally {
      bmp.close && bmp.close();
    }
  }

  /* ---------------------------------------------------------------- queue & UI */
  async function addFiles(fileList) {
    if (busy || !fileList || !fileList.length) return;
    const valid = Array.from(fileList).filter(isSupportedFile);
    if (!valid.length) {
      toast("Choose JPG, PNG, WEBP, AVIF, BMP images or PDF files.", "err");
      return;
    }
    let added = 0;
    for (const file of valid) {
      try {
        const info = await inspectItemFile(file);
        items.push({
          id: nextId++,
          file,
          kind: info.kind,
          name: file.name,
          size: file.size,
          url: info.kind === "image" ? URL.createObjectURL(file) : null,
          meta: info.meta,
          tags: info.tags,
          riskCount: info.riskCount,
          status: "waiting",
          outBlob: null,
          outUrl: null,
          outName: "",
          outSize: 0,
          afterMeta: null,
          note: "",
        });
        added++;
      } catch (err) {
        toast(`Skipped ${file.name}: ${err.message || "unreadable file"}`, "err");
      }
    }
    render();
    if (added) toast(`Scanned ${added} file${added === 1 ? "" : "s"} for hidden metadata.`, "info");
  }

  function openInspectModal(it) {
    const beforeEntries = Object.entries(it.meta || {});
    const afterEntries = it.afterMeta ? Object.entries(it.afterMeta) : null;

    const makeGrid = (entries, emptyMsg) => {
      if (!entries || !entries.length) {
        return el("p", { class: "hint", style: { margin: "0", color: "var(--success)" } }, emptyMsg);
      }
      return el("dl", { class: "pc-meta-grid" }, entries.flatMap(([k, v]) => [
        el("dt", {}, k),
        el("dd", {}, String(v)),
      ]));
    };

    const body = el("div", {}, [
      el("p", { class: "hint", style: { margin: "0 0 10px" } }, `${it.name} (${formatSize(it.size)})`),
      el("span", { class: "label" }, "Detected Original Metadata"),
      el("div", { class: "panel glass", style: { padding: "12px 14px", marginBottom: "14px" } },
        makeGrid(beforeEntries, "No personal EXIF, GPS, or author metadata detected.")),
      afterEntries !== null ? el("div", {}, [
        el("span", { class: "label" }, "After Cleaning Verification"),
        el("div", { class: "panel glass", style: { padding: "12px 14px" } },
          makeGrid(afterEntries, "Verified clean: 0 personal metadata tags remaining.")),
      ]) : null,
    ]);
    MF.modal("Metadata Inspection", body);
  }

  async function cleanAll() {
    const pending = items.filter((x) => x.status !== "done");
    if (busy || !pending.length) return;
    busy = true;
    if (job) job.start();
    render();

    let okCount = 0;
    let bytesSaved = 0;
    try {
      for (let i = 0; i < pending.length; i++) {
        if (job && !(await job.checkpoint())) break;
        const it = pending[i];
        it.status = "working";
        $("#pc-bar").style.width = `${Math.round(((i + 0.5) / pending.length) * 100)}%`;
        $("#pc-status").textContent = `Cleaning ${i + 1} / ${pending.length}: ${it.name}…`;
        render();
        try {
          const res = await cleanSingleItem(it);
          if (it.outUrl) URL.revokeObjectURL(it.outUrl);
          it.outBlob = res.blob;
          it.outUrl = URL.createObjectURL(res.blob);
          it.outName = cleanFilename(it.name);
          it.outSize = res.blob.size;
          it.afterMeta = res.afterMeta;
          it.note = res.note;
          it.status = "done";
          okCount++;
          if (it.size > res.blob.size) bytesSaved += (it.size - res.blob.size);
        } catch (err) {
          it.status = "err";
          it.note = err.message || "Failed";
        }
        render();
      }
      for (const x of pending) if (x.status === "working") x.status = "pending";

      if (job && job.isStopped()) {
        $("#pc-status").textContent = `Stopped. ${okCount} file${okCount === 1 ? "" : "s"} cleaned.`;
        toast("Stopped.", "info");
        return;
      }
      $("#pc-bar").style.width = "100%";
      $("#pc-status").textContent = `Cleaned ${okCount} file${okCount === 1 ? "" : "s"} · ${formatSize(bytesSaved)} metadata removed.`;
      if (okCount) {
        MF.stats.record(okCount, bytesSaved);
        toast(`Privacy cleaned ${okCount} file${okCount === 1 ? "" : "s"}!`, "ok");
      }
    } finally {
      if (job) job.finish();
      busy = false;
      render();
    }
  }

  async function downloadZip() {
    const done = items.filter((x) => x.status === "done" && x.outBlob);
    if (!done.length || busy) return;
    busy = true;
    render();
    try {
      const res = await MF.exportZip({
        items: done.map((x) => ({ name: x.outName, blob: x.outBlob })),
        zipName: "makfast-privacy-cleaned.zip",
        onStatus: (m) => { $("#pc-status").textContent = m; },
      });
      if (res.mode !== "cancelled") {
        toast(`Downloaded ${res.count} clean file${res.count === 1 ? "" : "s"} in ZIP.`, "ok");
      }
    } catch (err) {
      toast(err.message || "ZIP export failed.", "err");
    } finally {
      busy = false;
      render();
    }
  }

  function resetAll() {
    if (busy) return;
    for (const it of items) {
      if (it.url) URL.revokeObjectURL(it.url);
      if (it.outUrl) URL.revokeObjectURL(it.outUrl);
    }
    items = [];
    nextId = 1;
    $("#pc-bar").style.width = "0%";
    $("#pc-status").textContent = "Ready. Drop photos or PDFs to inspect & clean.";
    render();
  }

  function render() {
    const empty = $("#pc-empty");
    const list = $("#pc-list");
    const done = items.filter((x) => x.status === "done");
    const risks = items.filter((x) => x.riskCount > 0).length;
    const savedBytes = done.reduce((s, x) => s + Math.max(0, x.size - x.outSize), 0);

    $("#pc-stat-total").textContent = items.length;
    $("#pc-stat-risks").textContent = risks;
    $("#pc-stat-done").textContent = done.length;
    $("#pc-stat-saved").textContent = formatSize(savedBytes);

    $("#pc-run").disabled = busy || !items.some((x) => x.status !== "done");
    $("#pc-zip").disabled = busy || !done.length;
    $("#pc-send").disabled = busy || !done.length;
    $("#pc-clear").disabled = busy || !items.length;

    empty.hidden = items.length > 0;
    list.hidden = items.length === 0;

    list.replaceChildren(...items.map((it) => {
      const thumb = it.url
        ? el("img", { src: it.url, alt: "", class: "thumb" })
        : el("div", { class: "st-ico", style: { "--tool": "var(--c-privacy)", width: "38px", height: "38px" } }, "PDF");

      const badgeRow = el("div", { class: "pc-tags" }, it.status === "done"
        ? [el("span", { class: "pc-tag safe" }, "✓ Cleaned · 0 Private Meta")]
        : it.tags.map((t) => el("span", { class: `pc-tag ${t.cls}` }, t.label))
      );

      const subText = it.status === "done"
        ? `${formatSize(it.size)} → ${formatSize(it.outSize)} · ${it.note}`
        : `${formatSize(it.size)} · ${it.kind.toUpperCase()}`;

      return el("div", { class: "qitem" }, [
        thumb,
        el("div", { class: "meta" }, [
          el("b", {}, it.name),
          el("span", {}, subText),
          badgeRow,
        ]),
        el("button", { class: "btn small", type: "button", onclick: () => openInspectModal(it) }, "Inspect"),
        it.status === "done" && it.outBlob
          ? el("button", {
              class: "btn small primary",
              type: "button",
              onclick: () => MF.download(it.outBlob, it.outName),
            }, "Save")
          : el("span", { class: `pill ${it.status}` }, it.status === "err" ? "error" : it.status),
      ]);
    }));
  }

  function paintChips() {
    $("#pc-mode").replaceChildren(...MODES.map((m) => el("button", {
      class: "chip" + (settings.mode === m.id ? " on" : ""),
      type: "button",
      onclick: () => { settings.mode = m.id; saveSettings(); paintChips(); },
    }, m.label)));
    $("#pc-naming").replaceChildren(...NAMING.map((n) => el("button", {
      class: "chip" + (settings.naming === n.id ? " on" : ""),
      type: "button",
      onclick: () => { settings.naming = n.id; saveSettings(); paintChips(); },
    }, n.label)));
    $("#pc-icc").checked = settings.keepColorProfile !== false;
  }

  MF.tool("privacy-cleaner", {
    mount() {
      const browse = async () => {
        const files = await MF.pickFiles({ accept: "image/*,.pdf,application/pdf", multiple: true });
        addFiles(files);
      };
      $("#pc-open").addEventListener("click", browse);
      $("#pc-open2").addEventListener("click", browse);
      $("#pc-clear").addEventListener("click", resetAll);
      $("#pc-run").addEventListener("click", cleanAll);
      job = MF.createJob({ anchor: "#pc-run", onStatus: (m) => { const n = $("#pc-status"); if (n) n.textContent = m; } });
      $("#pc-zip").addEventListener("click", downloadZip);
      $("#pc-icc").addEventListener("change", () => {
        settings.keepColorProfile = $("#pc-icc").checked;
        saveSettings();
      });

      $("#pc-send").addEventListener("click", () => {
        const done = items.filter((x) => x.status === "done" && x.outBlob);
        if (!done.length) return;
        const pdfs = done.filter((x) => x.kind === "pdf");
        const imgs = done.filter((x) => x.kind === "image");
        if (imgs.length && !pdfs.length) {
          MF.pickSendTarget("image", imgs.map((x) => ({ name: x.outName, blob: x.outBlob })));
        } else if (pdfs.length && !imgs.length) {
          MF.pickSendTarget("pdf", pdfs.map((x) => ({ name: x.outName, blob: x.outBlob })));
        } else {
          // Mixed batch: offer Images or PDFs
          const body = el("div", { class: "row wrap", style: { gap: "10px" } }, [
            el("button", { class: "btn primary grow", type: "button", onclick: () => { closeModal(); MF.pickSendTarget("image", imgs.map((x) => ({ name: x.outName, blob: x.outBlob }))); } }, `Send ${imgs.length} Clean Images →`),
            el("button", { class: "btn grow", type: "button", onclick: () => { closeModal(); MF.pickSendTarget("pdf", pdfs.map((x) => ({ name: x.outName, blob: x.outBlob }))); } }, `Send ${pdfs.length} Clean PDFs →`),
          ]);
          const closeModal = MF.modal("Choose File Type to Send", body);
        }
      });

      MF.dropZone($("#pc-drop"), addFiles);
      paintChips();
      render();
    },
  });
  MF.registerReceiver("privacy-cleaner", "both", addFiles);
})();
