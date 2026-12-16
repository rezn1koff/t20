"use strict";
// Full-screen PDF viewer on top of the app (PDF.js). Pages are drawn only near the screen to save memory:
// iPhone limits the total canvas memory of a page. Zoom with two fingers or the − / + buttons;
// after zooming the visible pages are drawn again in full sharpness.
(function (T20) {
  const {ui, docsCore: dc} = T20;
  const {el} = ui;
  const MIN_ZOOM = 1;
  const MAX_ZOOM = 5;
  const STEPS = [1, 1.5, 2, 3, 4, 5];
  const PAGE_PIXELS = 12 * 1024 * 1024;  // one page canvas (iPhone refuses canvases above ~16.7 M pixels)
  const TOTAL_PIXELS = 40 * 1024 * 1024; // all page canvases together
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
    const width = Math.floor((current.scroller.clientWidth - 16) * current.zoom);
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
    box._pixels = 0;
    box._renderedWidth = null;
  }

  const isVisible = (current, box) => {
    const top = box.offsetTop - current.scroller.scrollTop;
    return top < current.scroller.clientHeight + 600 && top + box.offsetHeight > -600;
  };

  // Drop the canvases furthest from `here` until all of them fit in the memory budget.
  function trim(current, here) {
    let total = current.rendered.reduce((sum, box) => sum + box._pixels, 0);
    current.rendered.sort((a, b) => Math.abs(Number(a.dataset.page) - here) - Math.abs(Number(b.dataset.page) - here));
    while (total > TOTAL_PIXELS && current.rendered.length > 1) {
      const box = current.rendered.pop();
      total -= box._pixels;
      clear(box);
    }
  }

  async function draw(current, box) {
    const cssWidth = parseFloat(box.style.width);
    if (box._busy || box._renderedWidth === cssWidth) return;
    box._busy = true;
    try {
      const page = await current.pdf.getPage(Number(box.dataset.page));
      if (session !== current) return;
      const base = page.getViewport({scale: 1});
      box._ratio = base.height / base.width;
      const width = parseFloat(box.style.width);
      box.style.height = Math.round(width * box._ratio) + "px";
      let scale = width / base.width * Math.min(window.devicePixelRatio || 1, 3);
      const pixels = base.width * base.height * scale * scale;
      if (pixels > PAGE_PIXELS) scale *= Math.sqrt(PAGE_PIXELS / pixels);
      const viewport = page.getViewport({scale});
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      await page.render({canvasContext: canvas.getContext("2d"), viewport}).promise;
      if (session !== current) return;
      // The old (blurry) canvas stays until the sharp one is ready, so the page never goes blank.
      clear(box);
      box.append(canvas);
      box._pixels = canvas.width * canvas.height;
      box._renderedWidth = width;
      current.rendered = current.rendered.filter(item => item !== box).concat(box);
      trim(current, Number(box.dataset.page));
      // The zoom may have changed while drawing: draw again if still on screen.
      if (width !== parseFloat(box.style.width) && isVisible(current, box)) setTimeout(() => draw(current, box));
    } catch (error) {
      if (session === current) box.textContent = "Could not show this page.";
    } finally {
      box._busy = false;
    }
  }

  // anchor: point in the scroller (px from its top-left) that stays in place, e.g. between the fingers.
  function setZoom(current, zoom, anchor) {
    const next = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom)) * 100) / 100;
    if (next === current.zoom) return;
    const scroller = current.scroller;
    const point = anchor ?? {x: scroller.clientWidth / 2, y: scroller.clientHeight / 2};
    const contentX = scroller.scrollLeft + point.x;
    const contentY = scroller.scrollTop + point.y;
    const ratio = next / current.zoom;
    current.zoom = next;
    layout(current);
    scroller.scrollLeft = contentX * ratio - point.x;
    scroller.scrollTop = contentY * ratio - point.y;
    current.zoomLabel.textContent = Math.round(next * 100) + "%";
    for (const box of current.boxes) if (isVisible(current, box)) draw(current, box);
    // Pages further away are drawn again when they come on screen.
    current.boxes.forEach(box => { current.observer.unobserve(box); current.observer.observe(box); });
  }

  function step(current, direction) {
    const next = direction > 0 ? STEPS.find(value => value > current.zoom + 0.01)
      : [...STEPS].reverse().find(value => value < current.zoom - 0.01);
    if (next) setZoom(current, next);
  }

  // Two-finger zoom: the pages are stretched while the fingers move, then drawn sharp at the new size.
  function enablePinch(current) {
    const {scroller, content} = current;
    let pinch = null;
    const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
    const middle = touches => {
      const rect = scroller.getBoundingClientRect();
      return {x: (touches[0].clientX + touches[1].clientX) / 2 - rect.left, y: (touches[0].clientY + touches[1].clientY) / 2 - rect.top};
    };
    scroller.addEventListener("touchstart", event => {
      if (event.touches.length !== 2) return;
      const point = middle(event.touches);
      pinch = {start: distance(event.touches), point, scale: 1};
      content.style.transformOrigin = (scroller.scrollLeft + point.x) + "px " + (scroller.scrollTop + point.y) + "px";
    }, {passive: true});
    scroller.addEventListener("touchmove", event => {
      if (!pinch || event.touches.length !== 2) return;
      event.preventDefault();
      const wanted = current.zoom * distance(event.touches) / pinch.start;
      pinch.scale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, wanted)) / current.zoom;
      content.style.transform = "scale(" + pinch.scale + ")";
    }, {passive: false});
    const end = event => {
      if (!pinch || event.touches.length >= 2) return;
      const {point, scale} = pinch;
      pinch = null;
      content.style.transform = "";
      setZoom(current, current.zoom * scale, point);
    };
    scroller.addEventListener("touchend", end);
    scroller.addEventListener("touchcancel", end);
    // Safari's own page zoom would only stretch the picture: keep it off inside the viewer.
    for (const type of ["gesturestart", "gesturechange"]) current.overlay.addEventListener(type, event => event.preventDefault());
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
    const zoomOut = ui.button("−", () => session?.boxes && step(session, -1), "small-button");
    const zoomLabel = el("span", "100%", "viewer-zoom");
    const zoomIn = ui.button("+", () => session?.boxes && step(session, 1), "small-button");
    zoomOut.setAttribute("aria-label", "Zoom out");
    zoomIn.setAttribute("aria-label", "Zoom in");
    const shareButton = ui.button("Share", () => T20.docs.share(path, shareButton), "small-button");
    bar.append(closeButton, name, pageLabel, zoomOut, zoomLabel, zoomIn, shareButton);
    const scroller = el("div", "", "viewer-pages");
    const content = el("div", "", "viewer-content");
    const message = el("p", "Opening…", "viewer-message");
    content.append(message);
    scroller.append(content);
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
        content.append(box);
      }
      const current = {overlay, scroller, content, boxes, pdf, task, zoom: 1, rendered: [], ratio: first.height / first.width,
        pageLabel, zoomLabel, observer: null};
      current.observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) draw(current, entry.target);
      }, {root: scroller, rootMargin: "600px 600px"});
      session = current;
      layout(current);
      boxes.forEach(box => current.observer.observe(box));
      scroller.addEventListener("scroll", () => updatePageNumber(current), {passive: true});
      enablePinch(current);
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
    layout(session);
    session.boxes.forEach(box => { session.observer.unobserve(box); session.observer.observe(box); });
  });

  T20.pdfViewer = {open, close, setZoom: zoom => session?.boxes && setZoom(session, zoom), get isOpen() { return Boolean(session); }};
})(window.T20 = window.T20 || {});
