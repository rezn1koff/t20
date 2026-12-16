"use strict";
// Pure helpers for the Docs tab: reading a docs pack, document titles, search, instructions for a visit.
// The pack is made on the computer by tools/make-docs-pack.ps1 and lives only on the phone (never on the site).
(function (T20) {
  const MAGIC = "T20DOCS1";
  const HEADER = 12; // magic (8) + index length (4)
  const MAINTENANCE = "02 Maintenance by turbine";

  // bytes: the first HEADER bytes of the pack. Returns the index length, or throws.
  function indexLength(bytes) {
    const view = new Uint8Array(bytes);
    if (view.length < HEADER || String.fromCharCode(...view.slice(0, 8)) !== MAGIC) {
      throw new Error("This is not a T20 instructions file. Choose a .t20docs file made on the computer.");
    }
    const length = new DataView(view.buffer, view.byteOffset, view.byteLength).getUint32(8, true);
    if (!length || length > 20 * 1024 * 1024) throw new Error("The instructions file is damaged.");
    return length;
  }

  // indexText: the JSON index; packSize: size of the whole file. Returns {created, files:[{path, size, start}]}.
  function readIndex(indexText, packSize) {
    let index;
    try {
      index = JSON.parse(indexText);
    } catch {
      throw new Error("The instructions file is damaged.");
    }
    if (index?.version !== 1 || !Array.isArray(index.files)) throw new Error("This instructions file needs a newer app version.");
    const dataStart = HEADER + new TextEncoder().encode(indexText).length;
    const files = index.files.map(file => {
      const path = String(file.path ?? "");
      const size = Number(file.size);
      const start = dataStart + Number(file.offset);
      if (!path || path.includes("..") || !Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(start) ||
          start + size > packSize) {
        throw new Error("The instructions file is damaged or incomplete. Copy it to the phone again.");
      }
      return {path, size, start};
    });
    return {created: String(index.created ?? ""), files};
  }

  const fileName = path => path.slice(path.lastIndexOf("/") + 1);
  const folderOf = path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const isPdf = path => /\.pdf$/i.test(path);

  // "D0847065_9.0_en_Master Maintenance E-70 E4-2 (CS82a).pdf" → "Master Maintenance E-70 E4-2 (CS82a)"
  function title(path) {
    return fileName(path).replace(/\.[a-z0-9]+$/i, "")
      .replace(/^D\d+_[\d.]+_[a-z-]+_/i, "")
      .replace(/^(?:TD|s|S)-[a-z]+-\d+-[a-z]{2,3}-[a-z]{2,3}-\d+-\d+ Rev\w+\s+/, "")
      .replace(/^Service instructions\s+/i, "")
      .replace(/_/g, " ").replace(/\s+/g, " ").trim();
  }

  // Document number and revision, e.g. "D0847065 · 9.0" or "TD-esc-08 15-076 · Rev011".
  function reference(path) {
    const name = fileName(path);
    let match = /^(D\d+)_([\d.]+)_/.exec(name);
    if (match) return match[1] + " · v" + match[2];
    match = /^((?:TD|s|S)-[a-z]+-\d+)-[a-z]{2,3}-[a-z]{2,3}-(\d+-\d+) (Rev\w+)/.exec(name);
    if (match) return match[1] + " " + match[2] + " · " + match[3];
    return "";
  }

  // Folders and files directly inside `folder` ("" = top level).
  function listFolder(files, folder) {
    const prefix = folder ? folder + "/" : "";
    const folders = new Map();
    const inside = [];
    for (const file of files) {
      if (!file.path.startsWith(prefix)) continue;
      const rest = file.path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) inside.push(file);
      else {
        const name = rest.slice(0, slash);
        folders.set(name, (folders.get(name) ?? 0) + 1);
      }
    }
    const collator = new Intl.Collator("en", {numeric: true});
    return {
      folders: [...folders].map(([name, count]) => ({name, path: prefix + name, count}))
        .sort((a, b) => collator.compare(a.name, b.name)),
      files: inside.sort((a, b) => collator.compare(title(a.path), title(b.path)))
    };
  }

  const normal = text => String(text ?? "").toLowerCase().replace(/[_–\-/]+/g, " ").replace(/\s+/g, " ").trim();

  // Every word of the query must appear in the title, the file name or the folder.
  function search(files, query) {
    const words = normal(query).split(" ").filter(Boolean);
    if (!words.length) return [];
    return files.filter(file => {
      const haystack = normal(title(file.path) + " " + file.path);
      return words.every(word => haystack.includes(word));
    }).sort((a, b) => title(a.path).localeCompare(title(b.path), "en", {numeric: true}));
  }

  // "Master Maintenance E-70 E4-2 (CS82a)" → "e 70 e4 2"
  function modelInTitle(text) {
    const match = /\bE-?\d{2,3}\b[^(]*/i.exec(text);
    return match ? normal(match[0].replace(/\bto\b.*$/i, "")) : "";
  }

  const familyOf = model => {
    const match = /E-?(\d{2,3})(?!\d)/i.exec(String(model ?? ""));
    return match ? "E-" + match[1] : "";
  };

  // Instructions for a visit: maintenance instructions of the turbine model for each kind of work,
  // the service hoist instruction for a hoist order. Returns [{label, files}].
  function forVisit(files, orders) {
    const {TASK, taskType} = T20.core;
    const kinds = new Set(orders.map(order => taskType(order.task)));
    const model = orders.find(order => order.model)?.model ?? "";
    const family = familyOf(model);
    const wanted = normal(model);
    const groups = [];
    const pick = (label, folder) => {
      const candidates = files.filter(file => file.path.startsWith(folder + "/"));
      if (!candidates.length) return;
      // Best match first: same model variant, then the closest one; other variants of the family stay available.
      const score = file => {
        const found = modelInTitle(title(file.path));
        if (!wanted || !found) return 0;
        if (found === wanted) return 3;
        if (found.startsWith(wanted) || wanted.startsWith(found)) return 2;
        return 1;
      };
      const best = Math.max(...candidates.map(score));
      groups.push({label, files: candidates.filter(file => score(file) === best)});
    };
    if (family) {
      if (kinds.has(TASK.MASTER)) pick("Master " + family, MAINTENANCE + "/" + family + "/Master");
      if (kinds.has(TASK.FOUR_YEAR)) pick("4-Year " + family, MAINTENANCE + "/" + family + "/4-Year");
      if (kinds.has(TASK.GREASE)) pick("Grease " + family, MAINTENANCE + "/" + family + "/Grease");
    }
    if (kinds.has(TASK.WIND)) pick("Wind-based", MAINTENANCE + "/Wind-based (all EP)");
    if (kinds.has(TASK.HOIST)) {
      const hoist = files.filter(file => /service hoist annual maintenance/i.test(title(file.path)));
      if (hoist.length) groups.push({label: "Service hoist", files: hoist});
    }
    return groups;
  }

  const sizeLabel = bytes => bytes >= 1024 * 1024 * 1024 ? (bytes / 1024 ** 3).toFixed(2) + " GB"
    : bytes >= 1024 * 1024 ? Math.round(bytes / 1024 ** 2) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";

  T20.docsCore = {MAGIC, HEADER, MAINTENANCE, indexLength, readIndex, fileName, folderOf, isPdf, title, reference,
    listFolder, search, forVisit, familyOf, sizeLabel};
})(window.T20 = window.T20 || {});
