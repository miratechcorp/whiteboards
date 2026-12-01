// Whiteboard front end. Plain ES modules, no build step.
// No template literals on purpose (see worker/index.js).
import React from "react";
import { createRoot } from "react-dom/client";
import {
  Excalidraw,
  MainMenu,
  Sidebar,
  convertToExcalidrawElements,
  getSceneVersion,
  exportToBlob,
  CaptureUpdateAction,
} from "@excalidraw/excalidraw";
import { ShapesPanel, insertShape, draggedItem, DRAG_TYPE } from "./shapes.js";

const h = React.createElement;
const useState = React.useState;
const useEffect = React.useEffect;
const useRef = React.useRef;

const NOTE_COLORS = [
  ["#ffec99", "Yellow note"],
  ["#ffc9c9", "Pink note"],
  ["#b2f2bb", "Green note"],
  ["#a5d8ff", "Blue note"],
  ["#d0bfff", "Purple note"],
];

// ---------- helpers ----------

class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || ("HTTP " + status));
    this.status = status;
    this.body = body || {};
  }
}

async function api(method, path, body, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      redirect: "manual",
      keepalive: !!(opts && opts.keepalive),
    });
  } catch (e) {
    throw new ApiError(0, { error: "network" });
  }
  if (res.type === "opaqueredirect" || res.status === 401 || res.status === 403) {
    throw new ApiError(401, { error: "signed_out" });
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

function navigate(to) {
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function getTheme() {
  return localStorage.getItem("wb.theme") === "dark" ? "dark" : "light";
}

function applyTheme(theme) {
  document.body.classList.toggle("dark", theme === "dark");
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  if (s < 86400 * 7) return Math.floor(s / 86400) + " d ago";
  return new Date(iso).toLocaleDateString();
}

function readJsonStore(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); } catch (e) { return null; }
}

function writeJsonStore(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full: ignore */ }
}

function blobToDataURL(blob) {
  return new Promise(function (resolve, reject) {
    const fr = new FileReader();
    fr.onload = function () { resolve(fr.result); };
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

async function makeThumb(elements, appState, files) {
  if (!elements.length) return "";
  const blob = await exportToBlob({
    elements: elements,
    appState: {
      exportBackground: true,
      viewBackgroundColor: appState.viewBackgroundColor || "#ffffff",
      exportWithDarkMode: false,
    },
    files: files,
    mimeType: "image/jpeg",
    quality: 0.75,
    maxWidthOrHeight: 480,
  });
  return blobToDataURL(blob);
}

function ErrorBox(props) {
  const signedOut = props.error && props.error.status === 401;
  return h("div", { className: "error-box" },
    h("p", null, signedOut ? "Your sign-in has expired." : (props.message || "Something went wrong.")),
    h("button", { className: "btn primary", onClick: function () { location.reload(); } },
      signedOut ? "Sign in again" : "Try again")
  );
}

function mb(n) {
  return (Math.max(0, n) / 1000000).toFixed(1) + " MB";
}

// ---------- board list ----------

function Home() {
  const [boards, setBoards] = useState(null);
  const [error, setError] = useState(null);
  const [me, setMe] = useState("");
  const [quota, setQuota] = useState(null);

  function load() {
    api("GET", "/api/boards").then(function (d) { setBoards(d.boards); }).catch(setError);
  }

  useEffect(function () {
    document.title = "Whiteboard";
    applyTheme(getTheme());
    load();
    api("GET", "/api/me").then(function (d) { setMe(d.email); if (d.limit) setQuota(d); }).catch(function () {});
  }, []);

  async function createBoard() {
    try {
      const d = await api("POST", "/api/boards", { name: "Untitled board" });
      navigate("/b/" + d.board.id);
    } catch (e) {
      if (e.message === "board_limit") alert("You can have up to " + e.body.limit + " boards. Delete one to make room for a new one.");
      else if (e.message === "storage_full") alert("The whiteboard is out of space right now, so new boards can’t be made. Please try again later.");
      else if (e.message === "quota") alert("You’ve used all your storage. Delete a board or remove large images to make room.");
      else setError(e);
    }
  }

  async function rename(b, ev) {
    ev.stopPropagation();
    const name = prompt("Rename board", b.name);
    if (name === null) return;
    try { await api("PATCH", "/api/boards/" + b.id, { name: name }); load(); } catch (e) { setError(e); }
  }

  async function remove(b, ev) {
    ev.stopPropagation();
    if (!confirm("Delete “" + b.name + "”? This can’t be undone.")) return;
    try { await api("DELETE", "/api/boards/" + b.id); load(); } catch (e) { setError(e); }
  }

  function toggleTheme() {
    const next = getTheme() === "dark" ? "light" : "dark";
    localStorage.setItem("wb.theme", next);
    applyTheme(next);
  }

  if (error) return h(ErrorBox, { error: error, message: "Couldn’t load your boards." });

  return h("div", { className: "home" },
    h("div", { className: "home-head" },
      h("h1", null, "Boards"),
      me ? h("span", { className: "who" }, me) : null,
      quota ? h("span", { className: "who", title: "Storage used by your boards and images" },
        mb(quota.used) + " of " + mb(quota.limit) + " used") : null,
      h("button", { className: "btn", onClick: toggleTheme, title: "Light or dark" }, "◐"),
      h("button", { className: "btn primary", onClick: createBoard }, "+ New board")
    ),
    boards === null
      ? h("div", { className: "empty-state" }, "Loading…")
      : boards.length === 0
        ? h("div", { className: "empty-state" },
            h("p", null, "No boards yet."),
            h("button", { className: "btn primary", onClick: createBoard }, "Create your first board"))
        : h("div", { className: "grid" }, boards.map(function (b) {
            return h("div", { key: b.id, className: "card", onClick: function () { navigate("/b/" + b.id); } },
              h("div", { className: "thumb" },
                b.thumbnail ? h("img", { src: b.thumbnail, alt: "" }) : h("span", { className: "empty" }, "Empty board")),
              h("div", { className: "card-body" },
                h("div", { className: "card-name" },
                  h("b", { title: b.name }, b.name),
                  h("span", null, "Edited " + timeAgo(b.updated_at))),
                h("button", { className: "icon-btn", title: "Rename", onClick: function (ev) { rename(b, ev); } }, "Rename"),
                h("button", { className: "icon-btn", title: "Delete", onClick: function (ev) { remove(b, ev); } }, "Delete")
              )
            );
          }))
  );
}

// ---------- board editor ----------

const STATUS_TEXT = {
  saved: "Saved",
  dirty: "Saving…",
  saving: "Saving…",
  error: "Can’t reach the server, retrying",
  conflict: "Changed elsewhere",
  signed_out: "Signed out",
  too_large: "Board too large to save",
  quota: "Out of storage",
  storage_full: "Server out of space",
};

function BoardPage(props) {
  const id = props.id;
  const [board, setBoard] = useState(null);
  const [error, setError] = useState(null);
  const [status, setStatusState] = useState("saved");
  const [banner, setBanner] = useState(null);
  const [shapesDocked, setShapesDocked] = useState(localStorage.getItem("wb.shapesDocked") === "1");
  function setDockedShapes(v) {
    setShapesDocked(v);
    localStorage.setItem("wb.shapesDocked", v ? "1" : "0");
  }
  const exRef = useRef(null);
  const statusRef = useRef("saved");
  const st = useRef({
    version: 0, loaded: false, savedScene: -1, savedBg: null, savedGrid: null,
    timer: null, viewTimer: null, saving: false, again: false, dirty: false, stopped: false,
    savedFiles: new Set(), uploading: new Set(), failedFiles: new Set(),
    lastThumb: 0, thumbStale: false, theme: getTheme(),
  });

  function setStatus(s) {
    if (statusRef.current === s) return;
    statusRef.current = s;
    setStatusState(s);
  }

  const backupKey = "wb.backup." + id;
  const viewKey = "wb.view." + id;

  useEffect(function () {
    applyTheme(getTheme());
    api("GET", "/api/boards/" + id).then(function (d) {
      const b = d.board;
      const s = st.current;
      s.version = b.version;
      b.files.forEach(function (f) { s.savedFiles.add(f.id); });
      const backup = readJsonStore(backupKey);
      if (backup && backup.baseVersion === b.version && Array.isArray(backup.elements)) {
        // Unsaved edits from last time (for example, sign-in expired mid-session).
        b.elements = backup.elements;
        b.restored = true;
      } else if (backup) {
        localStorage.removeItem(backupKey);
      }
      document.title = b.name + " · Whiteboard";
      setBoard(b);
      if (b.restored) setBanner({ text: "Restored changes that hadn’t been saved last time." });
    }).catch(setError);
  }, [id]);

  function schedule(delay) {
    const s = st.current;
    clearTimeout(s.timer);
    s.timer = setTimeout(function () { save({}); }, delay || 1200);
  }

  function sceneState() {
    const ex = exRef.current;
    const a = ex.getAppState();
    return {
      v: getSceneVersion(ex.getSceneElementsIncludingDeleted()),
      bg: a.viewBackgroundColor,
      grid: !!a.gridModeEnabled,
      appState: a,
    };
  }

  async function save(opts) {
    const s = st.current;
    const ex = exRef.current;
    if (!ex || s.stopped) return;
    if (s.saving) { s.again = true; return; }
    clearTimeout(s.timer);
    const cur = sceneState();
    const unchanged = cur.v === s.savedScene && cur.bg === s.savedBg && cur.grid === s.savedGrid;
    if (unchanged && !(opts.forceThumb && s.thumbStale)) {
      s.dirty = false;
      if (statusRef.current === "dirty" || statusRef.current === "saving") setStatus("saved");
      return;
    }
    s.saving = true;
    setStatus("saving");
    const elements = ex.getSceneElements();
    let thumbnail;
    if (!opts.keepalive && (opts.forceThumb || Date.now() - s.lastThumb > 15000)) {
      try {
        thumbnail = await makeThumb(elements, cur.appState, ex.getFiles());
        s.lastThumb = Date.now();
      } catch (e) { thumbnail = undefined; }
    }
    const body = {
      baseVersion: s.version,
      elements: elements,
      appState: { viewBackgroundColor: cur.bg, gridModeEnabled: cur.grid },
      thumbnail: thumbnail,
    };
    try {
      const r = await api("PUT", "/api/boards/" + id, body, { keepalive: !!opts.keepalive });
      s.version = r.version;
      s.savedScene = cur.v; s.savedBg = cur.bg; s.savedGrid = cur.grid;
      s.thumbStale = thumbnail === undefined;
      localStorage.removeItem(backupKey);
      const now = sceneState();
      if (now.v === cur.v && now.bg === cur.bg && now.grid === cur.grid) {
        s.dirty = false;
        setStatus("saved");
      } else {
        s.dirty = true;
        schedule();
      }
    } catch (e) {
      if (e.status === 409) {
        s.stopped = true;
        setStatus("conflict");
        setBanner({ text: "This board was changed in another tab or device.", action: "Reload" });
      } else if (e.status === 401) {
        setStatus("signed_out");
        setBanner({ text: "Your sign-in expired. Your changes are kept on this device until you sign in again.", action: "Sign in again" });
      } else if (e.message === "quota") {
        setStatus("quota");
        setBanner({ text: "You’ve used all your storage, so this board can’t be saved. Your changes are kept on this device. Delete a board or remove large images to make room." });
      } else if (e.message === "storage_full") {
        setStatus("storage_full");
        setBanner({ text: "The whiteboard is out of space right now, so changes can’t be saved. They’re kept on this device." });
      } else if (e.status === 413) {
        setStatus("too_large");
        setBanner({ text: "This board is too large to save. Try removing big images or long pen drawings." });
      } else {
        setStatus("error");
        s.timer = setTimeout(function () { save({}); }, 5000);
      }
    } finally {
      s.saving = false;
      if (s.again) { s.again = false; schedule(300); }
    }
  }

  function uploadFile(f) {
    const s = st.current;
    s.uploading.add(f.id);
    api("PUT", "/api/boards/" + id + "/files/" + encodeURIComponent(f.id), {
      mimeType: f.mimeType, dataURL: f.dataURL, created: f.created,
    }).then(function () {
      s.savedFiles.add(f.id);
    }).catch(function (e) {
      if (e.message === "quota" || e.message === "storage_full") {
        s.failedFiles.add(f.id);
        setBanner({ text: e.message === "quota"
          ? "You’ve used all your storage, so that image wasn’t saved. Delete a board or remove large images to make room."
          : "The whiteboard is out of space right now, so that image wasn’t saved." });
      } else if (e.status === 413) {
        s.failedFiles.add(f.id);
        setBanner({ text: "That image is too big to save (about 1.4 MB at most). It will be missing next time." });
      }
    }).finally(function () {
      s.uploading.delete(f.id);
    });
  }

  function onChange(elements, appState, files) {
    const s = st.current;
    if (appState.theme !== s.theme) {
      s.theme = appState.theme;
      localStorage.setItem("wb.theme", appState.theme);
      applyTheme(appState.theme);
    }
    clearTimeout(s.viewTimer);
    s.viewTimer = setTimeout(function () {
      writeJsonStore(viewKey, { scrollX: appState.scrollX, scrollY: appState.scrollY, zoom: appState.zoom.value });
    }, 400);
    if (s.stopped) return;
    const v = getSceneVersion(elements);
    const bg = appState.viewBackgroundColor;
    const grid = !!appState.gridModeEnabled;
    if (!s.loaded) {
      s.loaded = true;
      if (board && board.restored) {
        s.savedScene = -1; // force a save of the restored edits
        schedule();
      } else {
        s.savedScene = v;
      }
      s.savedBg = bg; s.savedGrid = grid;
      return;
    }
    Object.keys(files).forEach(function (fid) {
      if (!s.savedFiles.has(fid) && !s.uploading.has(fid) && !s.failedFiles.has(fid)) uploadFile(files[fid]);
    });
    if (v !== s.savedScene || bg !== s.savedBg || grid !== s.savedGrid) {
      s.dirty = true;
      if (statusRef.current === "saved") setStatus("dirty");
      schedule();
      clearTimeout(s.backupTimer);
      s.backupTimer = setTimeout(function () {
        const ex = exRef.current;
        if (ex && st.current.dirty) writeJsonStore(backupKey, { baseVersion: st.current.version, elements: ex.getSceneElements() });
      }, 800);
    }
  }

  useEffect(function () {
    function beforeUnload(ev) {
      if (st.current.dirty && !st.current.stopped) {
        save({ keepalive: true });
        ev.preventDefault();
        ev.returnValue = "";
      }
    }
    function hidden() {
      if (document.visibilityState === "hidden" && st.current.dirty) save({});
    }
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("visibilitychange", hidden);
    return function () {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("visibilitychange", hidden);
      clearTimeout(st.current.timer);
    };
  }, [id]);

  async function goHome() {
    await save({ forceThumb: true });
    navigate("/");
  }

  async function renameBoard() {
    const name = prompt("Rename board", board.name);
    if (name === null) return;
    try {
      const r = await api("PATCH", "/api/boards/" + id, { name: name });
      setBoard(Object.assign({}, board, { name: r.name }));
      document.title = r.name + " · Whiteboard";
    } catch (e) {
      setBanner({ text: "Couldn’t rename the board." });
    }
  }

  function addNote(color) {
    const ex = exRef.current;
    if (!ex) return;
    const a = ex.getAppState();
    const z = a.zoom.value;
    const size = 200;
    const cx = -a.scrollX + a.width / 2 / z;
    const cy = -a.scrollY + a.height / 2 / z;
    const jx = Math.round((Math.random() - 0.5) * 60);
    const jy = Math.round((Math.random() - 0.5) * 60);
    const els = convertToExcalidrawElements([{
      type: "rectangle",
      x: cx - size / 2 + jx,
      y: cy - size / 2 + jy,
      width: size,
      height: size,
      backgroundColor: color,
      fillStyle: "solid",
      strokeColor: "transparent",
      strokeWidth: 1,
      roughness: 0,
      roundness: { type: 3 },
      label: { text: "Note", fontSize: 20, strokeColor: "#1e1e1e" },
    }]);
    const sel = {};
    sel[els[0].id] = true;
    ex.updateScene({
      elements: ex.getSceneElementsIncludingDeleted().concat(els),
      appState: { selectedElementIds: sel },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }

  function toggleShapes() {
    const ex = exRef.current;
    if (ex) ex.toggleSidebar({ name: "shapes" });
  }

  function pickShape(item) {
    const ex = exRef.current;
    if (!ex) return Promise.resolve();
    return insertShape(ex, item, null);
  }

  function isShapeDrag(ev) {
    return Array.prototype.indexOf.call(ev.dataTransfer.types || [], DRAG_TYPE) !== -1;
  }

  function onDragOver(ev) {
    if (!isShapeDrag(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = "copy";
  }

  function onDrop(ev) {
    if (!isShapeDrag(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const ex = exRef.current;
    const item = draggedItem(ev.dataTransfer);
    if (!ex || !item) return;
    const a = ex.getAppState();
    const z = a.zoom.value;
    const point = { x: (ev.clientX - a.offsetLeft) / z - a.scrollX, y: (ev.clientY - a.offsetTop) / z - a.scrollY };
    insertShape(ex, item, point).catch(function () {
      setBanner({ text: "Couldn’t load that icon. Check your connection and try again." });
    });
  }

  if (error) {
    return h(ErrorBox, {
      error: error,
      message: error.status === 404 ? "That board doesn’t exist (it may have been deleted)." : "Couldn’t open this board.",
    });
  }
  if (!board) return h("div", { className: "boot" }, "Opening board…");

  const view = readJsonStore(viewKey);
  const filesMap = {};
  board.files.forEach(function (f) { filesMap[f.id] = f; });
  const initialAppState = Object.assign({}, board.appState, { theme: getTheme() });
  if (view) {
    initialAppState.scrollX = view.scrollX;
    initialAppState.scrollY = view.scrollY;
    initialAppState.zoom = { value: view.zoom };
  }

  function topRight(isMobile) {
    const bad = status === "error" || status === "conflict" || status === "signed_out" || status === "too_large" || status === "quota" || status === "storage_full";
    return h("div", { className: "wb-top" },
      h("span", { className: "wb-status" + (bad ? " bad" : "") }, STATUS_TEXT[status] || ""),
      h("div", { className: "wb-notes", title: "Add a sticky note" },
        isMobile ? null : h("span", null, "Note"),
        (isMobile ? NOTE_COLORS.slice(0, 1) : NOTE_COLORS).map(function (c) {
          return h("button", {
            key: c[0], className: "note-dot", title: c[1], "aria-label": c[1],
            style: { background: c[0] }, onClick: function () { addNote(c[0]); },
          });
        })
      ),
      h("button", { className: "wb-home", onClick: toggleShapes, title: "Architecture shapes" }, "Shapes"),
      isMobile ? null : h("button", { className: "wb-home", onClick: goHome, title: "All boards" }, "Boards")
    );
  }

  return h("div", { className: "board", onDragOverCapture: onDragOver, onDropCapture: onDrop },
    h(Excalidraw, {
      initialData: {
        elements: board.elements,
        appState: initialAppState,
        files: filesMap,
        scrollToContent: !view,
      },
      excalidrawAPI: function (apiObj) { exRef.current = apiObj; },
      onChange: onChange,
      name: board.name,
      renderTopRightUI: topRight,
      UIOptions: { canvasActions: { loadScene: true, saveToActiveFile: false } },
    },
      h(MainMenu, null,
        h(MainMenu.Item, { onSelect: goHome }, "All boards"),
        h(MainMenu.Item, { onSelect: renameBoard }, "Rename board"),
        h(MainMenu.Separator, null),
        h(MainMenu.DefaultItems.LoadScene, null),
        h(MainMenu.DefaultItems.Export, null),
        h(MainMenu.DefaultItems.SaveAsImage, null),
        h(MainMenu.DefaultItems.SearchMenu, null),
        h(MainMenu.DefaultItems.Help, null),
        h(MainMenu.DefaultItems.ClearCanvas, null),
        h(MainMenu.Separator, null),
        h(MainMenu.DefaultItems.ToggleTheme, null),
        h(MainMenu.DefaultItems.ChangeCanvasBackground, null)
      ),
      h(Sidebar, { name: "shapes", docked: shapesDocked, onDock: setDockedShapes },
        h(Sidebar.Header, null, h("span", { className: "shapes-title" }, "Shapes")),
        h(ShapesPanel, { onPick: pickShape })
      )
    ),
    banner ? h("div", { className: "banner" },
      h("span", null, banner.text),
      banner.action
        ? h("button", { className: "btn", onClick: function () { location.reload(); } }, banner.action)
        : h("button", { className: "btn", onClick: function () { setBanner(null); } }, "OK")
    ) : null
  );
}

// ---------- app shell ----------

function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(function () {
    function onPop() { setPath(location.pathname); }
    window.addEventListener("popstate", onPop);
    return function () { window.removeEventListener("popstate", onPop); };
  }, []);
  const m = path.match(/^\/b\/([A-Za-z0-9-]+)/);
  if (m) return h(BoardPage, { key: m[1], id: m[1] });
  return h(Home, null);
}

applyTheme(getTheme());
createRoot(document.getElementById("root")).render(h(App, null));
