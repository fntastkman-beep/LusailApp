/* =========================================================
   idb.js - طبقة تخزين البيانات (ملف حقيقي على الجهاز)
   -----------------------------------------------------------
   كل بيانات النظام (شقق، مصروفات، صور، مستندات...) بتتخزن
   فعليًا داخل ملف JSON واحد حقيقي على جهاز المستخدم، باستخدام
   File System Access API — مش داخل تخزين المتصفح (لا localStorage
   ولا IndexedDB). المتصفح بيفتكر بس "أنهي ملف" تم اختياره، عشان
   يقدر يعيد الاتصال بيه تلقائيًا في المرات الجاية، من غير ما
   يخزن أي جزء من البيانات نفسها.

   الصفحات وباقي ملفات الجافاسكريبت (store.js, core.js, app.js)
   بتتعامل مع global.IDB بنفس الشكل القديم بالظبط
   (openDB / getAll / get / put / delete / clear / uid) فمفيش
   أي تعديل مطلوب في أي مكان تاني.

   ملحوظة: الطريقة دي متاحة بس على متصفحات Chrome / Edge على
   الكمبيوتر (اللي بتدعم File System Access API).
   ========================================================= */
(function (global) {
  "use strict";

  const SUGGESTED_FILE_NAME = "بيانات-مشروع-التشطيب.json";

  // تخزين "مرجع" الملف بس (اسمه) عشان المتصفح يفتكره - مش أي بيانات
  const HANDLE_DB_NAME = "fx_filehandle_ref";
  const HANDLE_STORE = "handles";
  const HANDLE_KEY = "dataFileHandle";

  const STORES = [
    "apartments", "users",
    "stages", "suppliers", "engineers",
    "expenses", "payments",
    "photos", "documents",
    "change_orders",
    "audit_log", "sync_queue",
    "custom_items",
    "remaining_items",
    // مخازن قديمة محتفظ بيها بس عشان التوافق، مش بيتكتب فيها حاجة
    "rooms", "invoices", "designs", "videos", "supplies", "visits", "receipts", "warehouse", "boq_params",
  ];

  let DATA = null;            // { storeName: { id: record } } - نسخة في الذاكرة من محتوى الملف
  let fileHandle = null;      // FileSystemFileHandle الحالي
  let openPromise = null;     // يضمن إن اتصال الملف بيحصل مرة واحدة بس
  let saveChain = Promise.resolve(); // يسلسل عمليات الكتابة على الملف عشان متتلخبطش

  function uid(prefix) {
    return (prefix || "id") + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function isSupported() {
    return !!(global.showOpenFilePicker && global.showSaveFilePicker);
  }

  function emptyData() {
    const d = {};
    STORES.forEach((s) => (d[s] = {}));
    return d;
  }

  // ---------- مرجع بسيط لاسم الملف (تخزين بسيط جدًا، بدون أي بيانات) ----------
  function openHandleDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(HANDLE_DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(HANDLE_STORE)) db.createObjectStore(HANDLE_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function loadSavedHandle() {
    try {
      const db = await openHandleDB();
      return await new Promise((resolve) => {
        const t = db.transaction(HANDLE_STORE, "readonly");
        const r = t.objectStore(HANDLE_STORE).get(HANDLE_KEY);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      });
    } catch (e) { return null; }
  }
  async function saveHandleRef(handle) {
    try {
      const db = await openHandleDB();
      await new Promise((resolve, reject) => {
        const t = db.transaction(HANDLE_STORE, "readwrite");
        t.objectStore(HANDLE_STORE).put(handle, HANDLE_KEY);
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
    } catch (e) { /* تجاهل، أسوأ حالة إنه هيسأل تاني المرة الجاية */ }
  }
  async function clearHandleRef() {
    try {
      const db = await openHandleDB();
      await new Promise((resolve) => {
        const t = db.transaction(HANDLE_STORE, "readwrite");
        t.objectStore(HANDLE_STORE).delete(HANDLE_KEY);
        t.oncomplete = () => resolve();
        t.onerror = () => resolve();
      });
    } catch (e) { /* noop */ }
  }

  async function verifyPermission(handle, mode) {
    const opts = { mode: mode || "readwrite" };
    try {
      if ((await handle.queryPermission(opts)) === "granted") return true;
    } catch (e) { return false; }
    try {
      if ((await handle.requestPermission(opts)) === "granted") return true;
    } catch (e) { /* محتاج تفاعل مستخدم (ضغطة زرار) */ }
    return false;
  }

  // ---------- تحويل الصور/الملفات (Blob) لصيغة تتخزن في JSON والعكس ----------
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  function dataURLToBlob(dataUrl, type, name) {
    const arr = String(dataUrl || "").split(",");
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = type || (mimeMatch ? mimeMatch[1] : "application/octet-stream");
    const bstr = atob(arr[1] || "");
    let n = bstr.length;
    const bytes = new Uint8Array(n);
    while (n--) bytes[n] = bstr.charCodeAt(n);
    if (name) {
      try { return new File([bytes], name, { type: mime }); } catch (e) { /* fallback للـ Blob */ }
    }
    return new Blob([bytes], { type: mime });
  }
  async function encodeBlobsDeep(value) {
    if (value instanceof Blob) {
      return { __blobRef: true, type: value.type || "", name: value.name || "", dataUrl: await blobToDataURL(value) };
    }
    if (Array.isArray(value)) {
      const out = [];
      for (const v of value) out.push(await encodeBlobsDeep(v));
      return out;
    }
    if (value && typeof value === "object" && !(value instanceof Date)) {
      const out = {};
      for (const k of Object.keys(value)) out[k] = await encodeBlobsDeep(value[k]);
      return out;
    }
    return value;
  }
  function decodeBlobsDeep(value) {
    if (value && typeof value === "object" && value.__blobRef) {
      return dataURLToBlob(value.dataUrl, value.type, value.name);
    }
    if (Array.isArray(value)) return value.map(decodeBlobsDeep);
    if (value && typeof value === "object" && !(value instanceof Date)) {
      const out = {};
      for (const k of Object.keys(value)) out[k] = decodeBlobsDeep(value[k]);
      return out;
    }
    return value;
  }

  // ---------- قراءة/كتابة الملف نفسه ----------
  function serializeData() {
    const out = { __app: "apartment-finishing-manager", __savedAt: new Date().toISOString() };
    STORES.forEach((s) => (out[s] = Object.values(DATA[s] || {})));
    return JSON.stringify(out);
  }
  function loadFromParsed(parsed) {
    const d = emptyData();
    STORES.forEach((s) => {
      const arr = Array.isArray(parsed[s]) ? parsed[s] : [];
      arr.forEach((rec) => { if (rec && rec.id != null) d[s][rec.id] = rec; });
    });
    return d;
  }
  async function readFileIntoData() {
    const file = await fileHandle.getFile();
    const text = await file.text();
    let parsed = {};
    if (text && text.trim()) {
      try { parsed = JSON.parse(text); } catch (e) { parsed = {}; }
    }
    DATA = loadFromParsed(parsed);
  }
  async function writeDataToFile() {
    if (!fileHandle || !DATA) return;
    const writable = await fileHandle.createWritable();
    await writable.write(serializeData());
    await writable.close();
  }
  function scheduleSave() {
    saveChain = saveChain.then(() => writeDataToFile()).catch((e) => {
      console.error("فشل حفظ ملف البيانات:", e);
    });
    return saveChain;
  }

  // ---------- واجهة "اربط ملف البيانات" ----------
  function injectStyles() {
    if (document.getElementById("fx-filestore-style")) return;
    const style = document.createElement("style");
    style.id = "fx-filestore-style";
    style.textContent =
      "#fx-connect-overlay{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;" +
      "justify-content:center;background:rgba(10,11,15,.9);backdrop-filter:blur(6px);padding:20px;" +
      "font-family:'IBM Plex Sans Arabic',sans-serif;}" +
      "#fx-connect-overlay .fx-box{max-width:420px;width:100%;background:linear-gradient(180deg,#1A1D25,#1E212A);" +
      "border:1px solid rgba(255,255,255,.1);border-radius:22px;padding:30px 24px;text-align:center;color:#F3F4F7;" +
      "box-shadow:0 20px 60px -20px rgba(0,0,0,.7);}" +
      "#fx-connect-overlay .fx-icon{width:56px;height:56px;border-radius:16px;background:rgba(91,108,255,.14);" +
      "color:#5B6CFF;display:flex;align-items:center;justify-content:center;margin:0 auto 16px;font-size:24px;}" +
      "#fx-connect-overlay h2{font-size:1.05rem;margin:0 0 8px;font-weight:700;}" +
      "#fx-connect-overlay p{font-size:.82rem;color:#9AA0AC;line-height:1.8;margin:0 0 20px;}" +
      "#fx-connect-overlay button{width:100%;border:none;border-radius:14px;padding:13px;font-size:.85rem;" +
      "font-weight:700;cursor:pointer;margin-bottom:10px;font-family:inherit;}" +
      "#fx-connect-overlay .fx-btn-primary{background:linear-gradient(135deg,#4653e0,#5B6CFF);color:#fff;}" +
      "#fx-connect-overlay .fx-btn-outline{background:transparent;border:1px solid rgba(255,255,255,.14);color:#F3F4F7;}" +
      "#fx-connect-overlay .fx-err{color:#FF4B57;font-size:.78rem;margin-top:8px;min-height:16px;}" +
      "#fx-connect-overlay .fx-note{font-size:.7rem;color:#7B8292;margin-top:14px;line-height:1.7;}";
    document.head.appendChild(style);
  }

  function showUnsupportedOverlay() {
    injectStyles();
    const overlay = document.createElement("div");
    overlay.id = "fx-connect-overlay";
    overlay.innerHTML =
      '<div class="fx-box">' +
      '<div class="fx-icon"><i class="fa-solid fa-triangle-exclamation"></i></div>' +
      "<h2>المتصفح ده مش مدعوم</h2>" +
      "<p>حفظ البيانات في ملف حقيقي على جهازك متاح بس على متصفح <b>Chrome</b> أو <b>Edge</b> على الكمبيوتر. " +
      "افتح الموقع من واحد منهم عشان تقدر تستخدم النظام.</p>" +
      "</div>";
    document.body.appendChild(overlay);
    return new Promise(() => {}); // يفضل محجوب، مفيش طريقة تانية بدون الـ API ده
  }

  function showConnectOverlay() {
    injectStyles();
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.id = "fx-connect-overlay";
      overlay.innerHTML =
        '<div class="fx-box">' +
        '<div class="fx-icon"><i class="fa-solid fa-folder-open"></i></div>' +
        "<h2>اربط ملف بيانات المشروع</h2>" +
        "<p>البيانات هتتخزن في ملف حقيقي على جهازك، مش داخل المتصفح. اختار ملف بيانات موجود، أو اعمل ملف جديد لو دي أول مرة.</p>" +
        '<button class="fx-btn-primary" id="fx-open-existing">فتح ملف بيانات موجود</button>' +
        '<button class="fx-btn-outline" id="fx-create-new">إنشاء ملف بيانات جديد</button>' +
        '<div class="fx-err" id="fx-connect-err"></div>' +
        '<div class="fx-note">هيتسجل في المتصفح اسم الملف بس عشان يفتكره المرة الجاية — البيانات نفسها كلها هتفضل في الملف.</div>' +
        "</div>";
      document.body.appendChild(overlay);
      const errEl = overlay.querySelector("#fx-connect-err");

      overlay.querySelector("#fx-open-existing").addEventListener("click", async () => {
        errEl.textContent = "";
        try {
          const [handle] = await global.showOpenFilePicker({
            types: [{ description: "ملف بيانات JSON", accept: { "application/json": [".json"] } }],
            excludeAcceptAllOption: false,
            multiple: false,
          });
          const ok = await verifyPermission(handle, "readwrite");
          if (!ok) { errEl.textContent = "لازم تسمح بالوصول للملف عشان يشتغل النظام."; return; }
          fileHandle = handle;
          await readFileIntoData();
          await saveHandleRef(handle);
          overlay.remove();
          resolve();
        } catch (e) {
          if (e && e.name === "AbortError") return;
          errEl.textContent = "حصل خطأ في فتح الملف، جرب تاني.";
        }
      });

      overlay.querySelector("#fx-create-new").addEventListener("click", async () => {
        errEl.textContent = "";
        try {
          const handle = await global.showSaveFilePicker({
            suggestedName: SUGGESTED_FILE_NAME,
            types: [{ description: "ملف بيانات JSON", accept: { "application/json": [".json"] } }],
          });
          const ok = await verifyPermission(handle, "readwrite");
          if (!ok) { errEl.textContent = "لازم تسمح بالوصول للملف عشان يشتغل النظام."; return; }
          fileHandle = handle;
          DATA = emptyData();
          await writeDataToFile();
          await saveHandleRef(handle);
          overlay.remove();
          resolve();
        } catch (e) {
          if (e && e.name === "AbortError") return;
          errEl.textContent = "حصل خطأ في إنشاء الملف، جرب تاني.";
        }
      });
    });
  }

  function showReconnectOverlay(savedHandle) {
    injectStyles();
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.id = "fx-connect-overlay";
      overlay.innerHTML =
        '<div class="fx-box">' +
        '<div class="fx-icon"><i class="fa-solid fa-rotate"></i></div>' +
        "<h2>إعادة الاتصال بملف البيانات</h2>" +
        "<p>المتصفح محتاج تأكيد منك تاني عشان يقدر يوصل لملف البيانات المحفوظ (" +
        (savedHandle && savedHandle.name ? "<b>" + savedHandle.name + "</b>" : "الملف") + ").</p>" +
        '<button class="fx-btn-primary" id="fx-reconnect">السماح والمتابعة</button>' +
        '<button class="fx-btn-outline" id="fx-pick-other">اختيار ملف تاني</button>' +
        '<div class="fx-err" id="fx-connect-err"></div>' +
        "</div>";
      document.body.appendChild(overlay);
      const errEl = overlay.querySelector("#fx-connect-err");

      overlay.querySelector("#fx-reconnect").addEventListener("click", async () => {
        errEl.textContent = "";
        const ok = await verifyPermission(savedHandle, "readwrite");
        if (!ok) { errEl.textContent = "لازم تسمح بالوصول عشان يشتغل النظام."; return; }
        try {
          fileHandle = savedHandle;
          await readFileIntoData();
          overlay.remove();
          resolve();
        } catch (e) {
          errEl.textContent = "الملف مش موجود أو اتنقل مكانه، اختار ملف تاني.";
        }
      });

      overlay.querySelector("#fx-pick-other").addEventListener("click", async () => {
        overlay.remove();
        await showConnectOverlay();
        resolve();
      });
    });
  }

  // ---------- فتح الاتصال بملف البيانات (بديل openDB القديمة) ----------
  function openDB() {
    if (openPromise) return openPromise;
    openPromise = (async () => {
      if (!isSupported()) {
        await showUnsupportedOverlay();
        return;
      }
      const saved = await loadSavedHandle();
      if (saved) {
        try {
          if ((await saved.queryPermission({ mode: "readwrite" })) === "granted") {
            fileHandle = saved;
            await readFileIntoData();
            return;
          }
        } catch (e) { /* الملف/المرجع بايظ، هنعرض شاشة إعادة الاتصال برضه */ }
        await showReconnectOverlay(saved);
        return;
      }
      await showConnectOverlay();
    })();
    return openPromise;
  }

  // ---------- الواجهة العامة (نفس شكل idb.js القديم بالظبط) ----------
  async function getAll(storeName) {
    await openDB();
    const map = DATA[storeName] || {};
    return decodeBlobsDeep(Object.values(map));
  }
  async function get(storeName, id) {
    await openDB();
    const rec = (DATA[storeName] || {})[id];
    return rec ? decodeBlobsDeep(rec) : null;
  }
  async function put(storeName, obj) {
    await openDB();
    if (!DATA[storeName]) DATA[storeName] = {};
    const encoded = await encodeBlobsDeep(obj);
    DATA[storeName][obj.id] = encoded;
    await scheduleSave();
    return obj;
  }
  async function del(storeName, id) {
    await openDB();
    if (DATA[storeName]) delete DATA[storeName][id];
    await scheduleSave();
    return true;
  }
  async function clearStore(storeName) {
    await openDB();
    DATA[storeName] = {};
    await scheduleSave();
    return true;
  }

  global.IDB = {
    openDB, getAll, get, put, delete: del, clear: clearStore, uid, STORES,
    // إضافات جديدة تسمح لصفحة الإعدادات بمعرفة/تغيير ملف البيانات المتصل
    isFileStorageSupported: isSupported,
    getConnectedFileName() { return fileHandle ? fileHandle.name : ""; },
    async switchDataFile() {
      await clearHandleRef();
      fileHandle = null; DATA = null; openPromise = null;
      await openDB();
    },
  };
})(window);
