/* Offline support: cache the whole app on first visit, then serve it from the
   cache. Bump VERSION whenever any file changes so visitors get the update. */
const VERSION = "makfast-v3.7.5";
const FILES = [
  "./", "index.html", "manifest.webmanifest",
  "css/app.css?v=3.7.5",
  "js/app.js?v=3.7.5", "js/motion.js?v=3.7.5", "js/compressor.js?v=3.4.0", "js/img_resizer.js?v=3.4.0", "js/passport_sheet.js?v=3.5.1", "js/bg_remover.js?v=3.5.1", "js/pdftools.js?v=3.4.0", "js/pdf2img.js?v=3.4.0", "js/extract_images.js?v=3.4.0", "js/img2pdf.js?v=3.4.0", "js/pdf_compress.js?v=3.4.0", "js/sign_pdf.js?v=3.4.0", "js/pdf_stamp.js?v=3.4.0", "js/pdf_security.js?v=3.5.1", "js/pdf_text.js?v=3.5.1", "js/privacy_cleaner.js?v=3.5.1", "js/img_convert.js?v=3.4.0", "js/img_studio.js?v=3.4.0", "js/crop.js?v=3.4.0", "js/video_studio.js?v=3.5.1", "js/zip_compressor.js?v=3.7.4",
  "vendor/jszip.min.js", "vendor/pdf-lib.min.js", "vendor/pdf.min.js", "vendor/pdf.worker.min.js",
  "vendor/cropper.min.js", "vendor/cropper.min.css",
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

// network first for the page itself (so updates show up), cache first for the rest
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  const isPage = e.request.mode === "navigate";
  e.respondWith(
    isPage
      ? fetch(e.request).then((r) => { caches.open(VERSION).then((c) => c.put("index.html", r.clone())); return r; })
          .catch(() => caches.match("index.html"))
      : caches.match(e.request).then((hit) => hit || fetch(e.request))
  );
});
