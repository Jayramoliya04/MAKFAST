/* Offline support: cache the whole app on first visit, then serve it from the
   cache. Bump VERSION whenever any file changes so visitors get the update. */
const VERSION = "makfast-v3.9.6";
const FILES = [
  "./", "index.html", "manifest.webmanifest",
  "css/app.css?v=3.9.6",
  "js/app.js?v=3.9.4", "js/motion.js?v=3.9.6", "js/compressor.js?v=3.4.0", "js/img_resizer.js?v=3.4.0", "js/passport_sheet.js?v=3.5.1", "js/bg_remover.js?v=3.8.4", "js/pdftools.js?v=3.4.0", "js/pdf2img.js?v=3.4.0", "js/extract_images.js?v=3.4.0", "js/img2pdf.js?v=3.4.0", "js/pdf_compress.js?v=3.4.0", "js/sign_pdf.js?v=3.4.0", "js/pdf_stamp.js?v=3.4.0", "js/pdf_security.js?v=3.8.6", "js/pdf_text.js?v=3.8.4", "js/privacy_cleaner.js?v=3.5.1", "js/img_convert.js?v=3.4.0", "js/img_studio.js?v=3.4.0", "js/crop.js?v=3.4.0", "js/video_studio.js?v=3.8.4", "js/zip_compressor.js?v=3.9.1", "js/qr_studio.js?v=3.8.3",
  "vendor/jszip.min.js", "vendor/pdf-lib.min.js", "vendor/pdf.min.js", "vendor/pdf.worker.min.js",
  "vendor/cropper.min.js", "vendor/cropper.min.css", "vendor/qrcode.min.js",
  "vendor/pdf-encrypt.umd.js", "vendor/qpdf.js", "vendor/qpdf.wasm",
  "assets/logo.webp", "assets/intro.mp4?v=3.7.5", "assets/favicon.png", "assets/icon-192.png", "assets/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function saveShareBatch(payload) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("makfast-share", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("pending")) db.createObjectStore("pending");
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("pending", "readwrite");
      tx.objectStore("pending").put(payload, "batch");
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

// Intercept Web Share Target POST (WhatsApp / Gallery -> MAKFAST) and serve offline/cached assets
self.addEventListener("fetch", (e) => {
  const reqUrl = new URL(e.request.url);
  if (reqUrl.origin !== location.origin) return;

  if (e.request.method === "POST" && reqUrl.searchParams.get("share-target") === "1") {
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData();
        const files = fd.getAll("files").filter((f) => f && typeof f.arrayBuffer === "function");
        const title = String(fd.get("title") || "");
        const text = String(fd.get("text") || "");
        const url = String(fd.get("url") || "");
        if (files.length || title || text || url) {
          await saveShareBatch({ files, title, text, url, ts: Date.now() });
        }
      } catch (err) { /* proceed cleanly to redirect */ }
      const dest = new URL("./?shared=1", self.registration.scope).href;
      return Response.redirect(dest, 303);
    })());
    return;
  }

  if (e.request.method !== "GET") return;
  const isPage = e.request.mode === "navigate";
  e.respondWith(
    isPage
      ? fetch(e.request).then((r) => { caches.open(VERSION).then((c) => c.put("index.html", r.clone())); return r; })
          .catch(() => caches.match("index.html"))
      : caches.match(e.request).then((hit) => hit || fetch(e.request))
  );
});
