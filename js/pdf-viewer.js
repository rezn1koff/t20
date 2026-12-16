"use strict";
// Full-screen PDF viewer on top of the app (PDF.js). Pages are drawn only near the screen to save memory:
// iPhone limits the total canvas memory of a page.
(function (T20) {
  const {ui, docsCore: dc} = T20;
  const {el} = ui;
  const ZOOMS = [1, 1.5, 2, 3];
  const KEEP_RENDERED = 6;
  const MAX_PIXELS = 6 * 1024 * 1024;
  let session = null;

  let libraryPromise;
  function library() {
    libraryPromise ??= new Promise((resolve, reject) => {
      if (window.pdfjsLib) return resolve(window.pdfjsLib);
      const script = document.createElement("script");
      script.src = "vendor/pdf.min.js";
      script.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
        resolve(window.pdfjsLib);
      };
      script.onerror = () => {
        libraryPromise = null;
        reject(new Error("Could not load the PDF viewer. Open the app once with internet to update it."));
      };
      document.head.append(script);
    });
    return libraryPromise;
  }

  function close() {
    if (!session) return;
    const current = session;
    session = null;
    current.observer.disconnect();
    current.overlay.remove();
    document.documentElement.classList.remove("viewer-open");
    current.task.destroy().catch(() => {});
  }

  // Size of every page box for the current zoom; pages keep their own aspect ratio once known.
  function layout(current) {
    const width = Math.floor(current.scroller.clientWidth * ZOOMS[current.zoom]) - 16;
    for (const box of current.boxes) {
      box.style.width = width + "px";
      box.style.height = Math.round(width * (box._ratio ?? current.ratio)) + "px";
    }
  }

  function clear(box) {
    const canvas = box.querySelector("canvas");
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    }
    box._rendered = false;
    box._renderedZoom = null;
  }

  async function draw(current, box) {
    if (box._busy || (box._rendered && box._renderedZoom === current.zoom)) return;
    box._busy = true;
    try {
      const page = await current.pdf.getPage(Number(box.dataset.page));
      if (session !== current) return;
      const base = page.getViewport({scale: 1});
      box._ratio = base.height / base.width;
      const cssWidth = parseFloat(box.style.width);
      box.style.height = Math.round(cssWidth * box._ratio) + "px";
      let scale = cssWidth / base.width * Math.min(window.devicePixelRatio || 1, 2);
      const pixels = base.width * base.height * scale * scale;
      if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
      const viewport = page.getViewport({scale});
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({canvasContext: canvas.getContext("2d"), viewport}).promise;
      if (session !== current) return;
      clear(box);
      box.append(canvas);
      box._rendered = true;
      box._renderedZoom = current.zoom;
      current.rendered = current.rendered.filter(item => item !== box).concat(box);
      // Free the pages furthest away from this one.
      while (current.rendered.length > KEEP_RENDERED) {
        const here = Number(box.dataset.page);
        current.rendered.sort((a, b) => Math.abs(Number(a.dataset.page) - here) - Math.abs(Number(b.dataset.page) - here));
        clear(current.rendered.pop());
      }
    } catch (error) {
      if (session === current) box.textContent = "Could not show this page.";
    } finally {
      box._busy = false;
    }
  }

  function setZoom(current, step) {
    const next = Math.max(0, Math.min(ZOOMS.length - 1, current.zoom + step));
    if (next === current.zoom) return;
    const scroller = current.scroller;
    const ratio = scroller.scrollTop / Math.max(1, scroller.scrollHeight);
    current.zoom = next;
    current.rendered.forEach(clear);
    current.rendered = [];
    layout(current);
    scroller.scrollTop = ratio * scroller.scrollHeight;
    current.zoomLabel.textContent = Math.round(ZOOMS[next] * 100) + "%";
    current.boxes.forEach(box => { current.observer.unobserve(box); current.observer.observe(box); });
  }

  function updatePageNumber(current) {
    const middle = current.scroller.scrollTop + current.scroller.clientHeight / 2;
    let page = 1;
    for (const box of current.boxes) {
      if (box.offsetTop <= middle) page = Number(box.dataset.page);
      else break;
    }
    current.pageLabel.textContent = page + " / " + current.boxes.length;
  }

  async function open(path) {
    close();
    const overlay = el("div", "", "viewer");
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", dc.title(path));
    const bar = el("div", "", "viewer-bar");
    const closeButton = ui.button("Close", close, "small-button");
    closeButton.dataset.role = "close";
    const name = el("div", dc.title(path), "viewer-title");
    const pageLabel = el("span", "", "viewer-page");
    const zoomOut = ui.button("−", () => session && setZoom(session, -1), "small-button");
    const zoomLabel = el("span", "100%", "viewer-zoom");
    const zoomIn = ui.button("+", () => session && setZoom(session, 1), "small-button");
    zoomOut.setAttribute("aria-label", "Zoom out");
    zoomIn.setAttribute("aria-label", "Zoom in");
    const shareButton = ui.button("Share", () => T20.docs.share(path, shareButton), "small-button");
    bar.append(closeButton, name, pageLabel, zoomOut, zoomLabel, zoomIn, shareButton);
    const scroller = el("div", "", "viewer-pages");
    const message = el("p", "Opening…", "viewer-message");
    scroller.append(message);
    overlay.append(bar, scroller);
    document.body.append(overlay);
    document.documentElement.classList.add("viewer-open");

    let task;
    try {
      const [lib, blob] = await Promise.all([library(), T20.docs.getFile(path)]);
      if (!blob) throw new Error("This file is missing. Load the instructions file again.");
      const data = new Uint8Array(await blob.arrayBuffer());
      task = lib.getDocument({data, isEvalSupported: false});
      const pdf = await task.promise;
      if (!overlay.isConnected) { task.destroy(); return; }
      const first = (await pdf.getPage(1)).getViewport({scale: 1});
      message.remove();
      const boxes = [];
      for (let number = 1; number <= pdf.numPages; number++) {
        const box = el("div", "", "viewer-page-box");
        box.dataset.page = String(number);
        boxes.push(box);
        scroller.append(box);
      }
      const current = {overlay, scroller, boxes, pdf, task, zoom: 0, rendered: [], ratio: first.height / first.width,
        pageLabel, zoomLabel, observer: null};
      current.observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) draw(current, entry.target);
      }, {root: scroller, rootMargin: "600px 0px"});
      session = current;
      layout(current);
      boxes.forEach(box => current.observer.observe(box));
      scroller.addEventListener("scroll", () => updatePageNumber(current), {passive: true});
      updatePageNumber(current);
    } catch (error) {
      task?.destroy().catch(() => {});
      message.textContent = error.message || "Could not open this file.";
      session = {overlay, observer: {disconnect() {}}, task: {destroy: () => Promise.resolve()}};
    }
  }

  document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });
  // Turning the phone changes the width: lay the pages out again.
  window.addEventListener("resize", () => {
    if (!session?.boxes) return;
    session.rendered.forEach(clear);
    session.rendered = [];
    layout(session);
    session.boxes.forEach(box => { session.observer.unobserve(box); session.observer.observe(box); });
  });

  T20.pdfViewer = {open, close, get isOpen() { return Boolean(session); }};
})(window.T20 = window.T20 || {});
