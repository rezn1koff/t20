"use strict";
// Docs tab: Enercon instructions stored on this phone (IndexedDB), folders, search, Open (PDF.js), Share,
// and the "Instructions" shortcuts on the Work tab. Instructions never leave the phone except through Share.
(function (T20) {
  const {ui, docsCore: dc} = T20;
  const {$, el} = ui;
  const DB_NAME = "t20-docs";
  const TYPES = {pdf: "application/pdf", xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
  let index = null;     // {created, loaded, files:[{path, size}]}
  let folder = "";      // open folder in the browser
  let busy = false;

  // ---- storage (IndexedDB: "files" path → Blob, "meta" "index" → index) ----
  let dbPromise;
  function db() {
    dbPromise ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("files");
        request.result.createObjectStore("meta");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not open the instructions storage."));
    });
    return dbPromise;
  }

  async function run(store, mode, action) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(store, mode);
      let result;
      const request = action(tx.objectStore(store));
      if (request) request.onsuccess = () => { result = request.result; };
      const failure = fallback => {
        const error = request?.error ?? tx.error;
        return error ? new Error(fallback + " (" + error.name + (error.message ? ": " + error.message : "") + ")")
          : new Error(fallback);
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(failure("Storage error."));
      tx.onabort = () => reject(failure("Storage error."));
    });
  }

  // Files are stored as ArrayBuffer: iPhone (WebKit) fails to store slices of a picked file as Blob.
  async function getFile(path) {
    const value = await run("files", "readonly", store => store.get(path));
    if (value == null || value instanceof Blob) return value ?? null;
    const extension = path.split(".").pop().toLowerCase();
    return new Blob([value], {type: TYPES[extension] ?? "application/octet-stream"});
  }

  async function loadIndex() {
    try {
      index = await run("meta", "readonly", store => store.get("index")) ?? null;
    } catch {
      index = null;
    }
    render();
  }

  // ---- import ----
  function progress(text, value) {
    $("docs-progress").hidden = text === null;
    $("docs-progress-text").textContent = text ?? "";
    $("docs-progress-bar").value = value ?? 0;
  }

  function setBusy(value) {
    busy = value;
    $("docs-import-label").classList.toggle("busy", value);
    $("docs-empty-label").classList.toggle("busy", value);
  }

  async function importPack(file) {
    if (busy) return ui.status("Still loading the previous file. Please wait.", true);
    setBusy(true);
    try {
      const length = dc.indexLength(await file.slice(0, dc.HEADER).arrayBuffer());
      const text = await file.slice(dc.HEADER, dc.HEADER + length).text();
      const pack = dc.readIndex(text, file.size);
      const total = pack.files.reduce((sum, item) => sum + item.size, 0);
      try { await navigator.storage?.persist?.(); } catch {}
      const estimate = await navigator.storage?.estimate?.().catch(() => null);
      const used = index ? index.files.reduce((sum, item) => sum + item.size, 0) : 0;
      if (estimate?.quota && estimate.quota - estimate.usage + used < total) {
        ui.status("The phone may not have enough free space (" + dc.sizeLabel(total) + " needed). Trying anyway…", true);
      }
      // The new file is the full set. Loading the same file again after a break continues where it stopped.
      const packId = pack.created + "/" + file.size;
      const partial = await run("meta", "readonly", store => store.get("partial"));
      let have = new Set();
      if (partial === packId) {
        have = new Set(await run("files", "readonly", store => store.getAllKeys()));
      } else {
        await run("meta", "readwrite", store => store.delete("index"));
        await run("files", "readwrite", store => store.clear());
        await run("meta", "readwrite", store => store.put(packId, "partial"));
      }
      index = null;
      const stored = [];
      let done = 0;
      for (const [number, item] of pack.files.entries()) {
        progress("Loading instructions… " + (number + 1) + " / " + pack.files.length, done / total);
        if (!have.has(item.path)) {
          const data = await file.slice(item.start, item.start + item.size).arrayBuffer();
          for (let attempt = 1; ; attempt++) {
            try {
              await run("files", "readwrite", store => store.put(data, item.path));
              break;
            } catch (error) {
              if (attempt >= 3) {
                const estimate = await navigator.storage?.estimate?.().catch(() => null);
                const space = estimate?.quota ? " Used " + dc.sizeLabel(estimate.usage) + " of " + dc.sizeLabel(estimate.quota) + "." : "";
                throw new Error("Stopped at file " + (number + 1) + " (" + dc.title(item.path) + "). " + error.message + space +
                  " Load the same file again to continue.");
              }
              await new Promise(resolve => setTimeout(resolve, 500));
            }
          }
        }
        stored.push({path: item.path, size: item.size});
        done += item.size;
      }
      index = {created: pack.created, loaded: Date.now(), files: stored};
      await run("meta", "readwrite", store => store.put(index, "index"));
      await run("meta", "readwrite", store => store.delete("partial"));
      progress(null);
      folder = "";
      render();
      setBusy(false);
      ui.status("Instructions loaded: " + stored.length + " files, " + dc.sizeLabel(total) + ".");
    } catch (error) {
      progress(null);
      await loadIndex();
      setBusy(false);
      ui.status(error.message || "Could not load the instructions.", true);
    }
  }

  for (const id of ["docs-file", "docs-empty-file"]) {
    $(id).onchange = event => {
      const file = event.target.files[0];
      event.target.value = "";
      if (file) importPack(file);
    };
  }

  $("docs-remove").onclick = () => { $("docs-remove-confirm").hidden = false; };
  $("docs-remove-cancel").onclick = () => { $("docs-remove-confirm").hidden = true; };
  $("docs-remove-yes").onclick = async () => {
    try {
      await run("meta", "readwrite", store => store.clear());
      await run("files", "readwrite", store => store.clear());
      index = null;
      $("docs-remove-confirm").hidden = true;
      render();
      ui.status("Instructions removed from this phone.");
    } catch (error) {
      ui.status(error.message, true);
    }
  };

  // ---- share ----
  // iPhone allows the share sheet only right after a tap. Loading the file first can take too long,
  // so a second tap ("Tap again to share") shares the already loaded file.
  async function share(path, button) {
    try {
      const blob = button?._ready ?? await getFile(path);
      if (!blob) return ui.status("This file is missing. Load the instructions file again.", true);
      const file = new File([blob], dc.fileName(path), {type: blob.type || "application/octet-stream"});
      const touch = matchMedia("(pointer: coarse)").matches;
      if (touch && navigator.canShare?.({files: [file]})) {
        try {
          await navigator.share({files: [file], title: dc.title(path)});
          if (button) { button._ready = null; button.textContent = "Share"; }
          return;
        } catch (error) {
          if (error.name === "AbortError") return;
          if (error.name === "NotAllowedError" && button) {
            button._ready = blob;
            button.textContent = "Tap again to share";
            return;
          }
        }
      }
      const url = URL.createObjectURL(file);
      const link = el("a");
      link.href = url;
      link.download = file.name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      ui.status(error.message || "Could not share the file.", true);
    }
  }

  // ---- browser ----
  function fileRow(file, showFolder = false) {
    const row = el("li", "", "doc-row");
    const text = el("div", "", "doc-text");
    text.append(el("strong", dc.title(file.path)));
    const details = [dc.reference(file.path), dc.sizeLabel(file.size)];
    if (showFolder) details.unshift(dc.folderOf(file.path).replace(/\//g, " › "));
    text.append(el("small", details.filter(Boolean).join(" · ")));
    const actions = el("div", "", "doc-actions");
    if (dc.isPdf(file.path)) {
      const open = ui.button("Open", () => T20.pdfViewer.open(file.path), "small-button primary");
      open.dataset.role = "open";
      actions.append(open);
    }
    const shareButton = ui.button("Share", () => share(file.path, shareButton), "small-button");
    shareButton.dataset.role = "share";
    actions.append(shareButton);
    row.append(text, actions);
    return row;
  }

  function renderCrumbs() {
    const crumbs = $("docs-crumbs");
    crumbs.replaceChildren();
    const parts = folder ? folder.split("/") : [];
    const home = ui.button("All", () => openFolder(""), "crumb");
    crumbs.append(home);
    parts.forEach((part, position) => {
      crumbs.append(el("span", "›", "crumb-sep"));
      crumbs.append(ui.button(part.replace(/^\d\d /, ""), () => openFolder(parts.slice(0, position + 1).join("/")), "crumb"));
    });
    crumbs.hidden = Boolean($("docs-search").value.trim());
  }

  function openFolder(path) {
    folder = path;
    $("docs-search").value = "";
    renderList();
    window.scrollTo(0, 0);
  }

  function renderList() {
    const list = $("docs-list");
    list.replaceChildren();
    if (!index) return;
    const query = $("docs-search").value.trim();
    renderCrumbs();
    if (query) {
      const found = dc.search(index.files, query);
      list.append(el("p", found.length ? found.length + " found" : "Nothing found. Try another word.", "muted small"));
      const ul = el("ul", "", "plain-list doc-list");
      found.slice(0, 100).forEach(file => ul.append(fileRow(file, true)));
      list.append(ul);
      return;
    }
    const content = dc.listFolder(index.files, folder);
    if (content.folders.length) {
      const ul = el("ul", "", "plain-list folder-list");
      for (const sub of content.folders) {
        const item = el("li");
        const open = ui.button("", () => openFolder(sub.path), "folder-button");
        open.append(el("span", sub.name.replace(/^\d\d /, "")), el("small", String(sub.count)));
        open.dataset.folder = sub.path;
        item.append(open);
        ul.append(item);
      }
      list.append(ul);
    }
    if (content.files.length) {
      const ul = el("ul", "", "plain-list doc-list");
      content.files.forEach(file => ul.append(fileRow(file)));
      list.append(ul);
    }
  }

  $("docs-search").oninput = renderList;

  function render() {
    const has = Boolean(index?.files?.length);
    $("docs-empty").hidden = has;
    $("docs-browser").hidden = !has;
    $("docs-import-label").firstChild.textContent = has ? "Load a newer instructions file" : "Load instructions file";
    $("docs-remove").hidden = !has;
    $("docs-info").textContent = has
      ? index.files.length + " files · " + dc.sizeLabel(index.files.reduce((sum, item) => sum + item.size, 0)) +
        (index.created ? " · file of " + index.created : "")
      : "No instructions on this phone yet.";
    if (has && !index.files.some(file => file.path.startsWith(folder + "/"))) folder = "";
    renderList();
    renderVisitDocs();
  }

  // ---- Work tab: instructions for the running visit ----
  function renderVisitDocs() {
    const box = $("visit-docs");
    const visit = ui.currentVisit();
    box.replaceChildren();
    box.hidden = !visit || !index?.files?.length;
    if (box.hidden) return;
    box.append(el("h3", "Instructions"));
    const groups = dc.forVisit(index.files, visit.orders);
    if (!groups.length) box.append(el("p", "No maintenance instruction found for this turbine model.", "muted small"));
    for (const group of groups) {
      const ul = el("ul", "", "plain-list doc-list");
      group.files.forEach(file => ul.append(fileRow(file)));
      box.append(el("p", group.label, "muted small"), ul);
    }
    const quick = el("div", "", "actions");
    const limits = index.files.find(file => file.path.includes("/Limit values/"));
    const defects = index.files.find(file => file.path.includes("/Defect catalogues/"));
    if (limits) quick.append(ui.button("Limit values", () => { ui.tab("docs"); openFolder(dc.folderOf(limits.path)); }, "small-button"));
    if (defects) quick.append(ui.button("Defect catalogues", () => { ui.tab("docs"); openFolder(dc.folderOf(defects.path)); }, "small-button"));
    quick.append(ui.button("All instructions", () => { ui.tab("docs"); openFolder(""); }, "small-button"));
    box.append(quick);
  }

  ui.onRender(renderVisitDocs);
  ui.onTab("docs", () => {
    $("docs-remove-confirm").hidden = true;
    renderList();
  });

  T20.docs = {getFile, share, openFolder, get index() { return index; }, ready: loadIndex()};
})(window.T20 = window.T20 || {});
