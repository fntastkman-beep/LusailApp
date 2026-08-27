/* =========================================================
   core.js - الطبقة الأساسية للبيانات
   الثوابت العامة + سجل تدقيق غير قابل للتعديل + نظام تراجع
   لمدة 5 ثوانٍ + طابور مزامنة يعمل بدون اتصال إنترنت.
   يتم تحميله بعد idb.js ومباشرة قبل store.js في كل صفحة،
   لأن store.js يعتمد عليه في كل عمليات الإضافة/التعديل/الحذف.
   ========================================================= */
(function (global) {
  "use strict";

  // ---------- Constants (single source of truth, no magic numbers) ----------
  const CONST = {
    UNDO_WINDOW_MS: 5000,
    DEBOUNCE_MS: 300,
    TOAST_TIMER_MS: 2200,
    IMAGE_MAX_DIM: 1200,
    IMAGE_QUALITY: 0.7,
    SYNC_RETRY_MS: 15000,
    Z_INDEX: { UNDO_TOAST: 2000, CONNECTIVITY_BADGE: 1900 },
  };

  // ---------- Immutable audit trail ----------
  // Append-only log: entries are written once and never edited or
  // deleted by the app itself. This is the source of truth for
  // "who changed what and when" across every entity in the system.
  const AuditLog = {
    async log(action, storeName, recordId, before, after, apartmentId) {
      const session = global.Store ? Store.Auth.getSession() : null;
      const entry = {
        id: IDB.uid("audit"),
        action, // "create" | "update" | "delete"
        storeName,
        recordId,
        before: before ? JSON.parse(JSON.stringify(before)) : null,
        after: after ? JSON.parse(JSON.stringify(after)) : null,
        apartmentId: apartmentId || (global.Store ? Store.getCurrentApartmentId() : ""),
        userId: session ? session.userId : null,
        username: session ? session.username : null,
        ts: Date.now(),
      };
      await IDB.put("audit_log", entry);
      return entry;
    },
    async list(apartmentId) {
      const all = await IDB.getAll("audit_log");
      const filtered = apartmentId ? all.filter((r) => r.apartmentId === apartmentId) : all;
      return filtered.sort((a, b) => b.ts - a.ts);
    },
    async forRecord(storeName, recordId) {
      const all = await IDB.getAll("audit_log");
      return all
        .filter((r) => r.storeName === storeName && r.recordId === recordId)
        .sort((a, b) => b.ts - a.ts);
    },
  };

  // ---------- 5-second Undo system ----------
  // Mutations apply immediately and optimistically (IndexedDB is always
  // the source of truth). A snackbar then offers a grace period to
  // reverse the change before it's considered final. Only one undo
  // offer is live at a time; a new one replaces the previous, which
  // simply stands as applied.
  const UndoManager = (function () {
    let pendingTimer = null;
    let toastEl = null;
    let activeHandler = null;

    function ensureToast() {
      if (toastEl) return toastEl;
      toastEl = document.createElement("div");
      toastEl.className = "undo-toast";
      toastEl.innerHTML = '<span class="undo-msg"></span><button type="button" class="undo-btn">تراجع</button>';
      document.body.appendChild(toastEl);
      toastEl.querySelector(".undo-btn").addEventListener("click", () => {
        if (activeHandler) activeHandler();
      });
      return toastEl;
    }

    function hide() {
      if (toastEl) toastEl.classList.remove("show");
      if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
      activeHandler = null;
    }

    function offer(message, undoFn) {
      const el = ensureToast();
      hide();
      el.querySelector(".undo-msg").textContent = message;
      activeHandler = async () => {
        hide();
        if (typeof undoFn === "function") await undoFn();
      };
      requestAnimationFrame(() => el.classList.add("show"));
      pendingTimer = setTimeout(hide, CONST.UNDO_WINDOW_MS);
    }

    return { offer };
  })();

  // ---------- Offline action queue ----------
  // IndexedDB writes always succeed locally, online or not. When the
  // device is offline we also drop a queue entry so a future
  // server-sync adapter can replay the change once connectivity
  // returns. The adapter is a no-op today; it can be plugged in later
  // without touching any calling code in store.js or the pages.
  let syncAdapter = null; // async (queueEntry) => void
  const SyncQueue = {
    setAdapter(fn) { syncAdapter = fn; },
    async enqueue(action, storeName, recordId, payload) {
      const entry = {
        id: IDB.uid("sync"),
        action, storeName, recordId, payload,
        queuedAt: Date.now(),
        synced: navigator.onLine,
      };
      await IDB.put("sync_queue", entry);
      if (navigator.onLine) await SyncQueue.processQueue();
      return entry;
    },
    async pending() {
      const all = await IDB.getAll("sync_queue");
      return all.filter((r) => !r.synced);
    },
    async processQueue() {
      const items = await SyncQueue.pending();
      for (const item of items) {
        try {
          if (syncAdapter) await syncAdapter(item);
          item.synced = true;
          await IDB.put("sync_queue", item);
        } catch (e) {
          break; // stop on first failure; the rest retry on next reconnect
        }
      }
    },
  };

  // ---------- Connectivity indicator ----------
  const Connectivity = {
    init() {
      updateBadge();
      window.addEventListener("online", () => { updateBadge(); SyncQueue.processQueue(); }, { passive: true });
      window.addEventListener("offline", updateBadge, { passive: true });
    },
  };
  function updateBadge() {
    let badge = document.querySelector(".connectivity-badge");
    if (!navigator.onLine) {
      if (!badge) {
        badge = document.createElement("div");
        badge.className = "connectivity-badge";
        badge.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> وضع عدم الاتصال - سيتم الحفظ تلقائياً';
        document.body.appendChild(badge);
      }
      requestAnimationFrame(() => badge.classList.add("show"));
    } else if (badge) {
      badge.classList.remove("show");
      setTimeout(() => badge.remove(), CONST.DEBOUNCE_MS);
    }
  }

  document.addEventListener("DOMContentLoaded", () => Connectivity.init());

  // ---------- Digit localization & number formatting (system-wide) ----------
  // The whole system displays and stores numbers using English (0-9)
  // digits with English (,) thousands separators, while still accepting
  // Arabic-Indic / Persian digit input from the user everywhere.
  const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
  const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
  function toEnglishDigits(str) {
    if (typeof str !== "string") return str;
    return str.replace(/[٠-٩۰-۹]/g, (d) => {
      let i = AR_DIGITS.indexOf(d);
      if (i > -1) return String(i);
      i = FA_DIGITS.indexOf(d);
      return i > -1 ? String(i) : d;
    });
  }
  // Recursively normalizes every string field of a plain object/array to
  // English digits, used as a safety net whenever data is persisted -
  // leaves Blob/File values (image data) untouched.
  function normalizeDigitsDeep(value) {
    if (typeof value === "string") return toEnglishDigits(value);
    if (Array.isArray(value)) return value.map(normalizeDigitsDeep);
    if (value && typeof value === "object" && !(value instanceof Blob) && !(value instanceof File) && !(value instanceof Date)) {
      const out = {};
      for (const k of Object.keys(value)) out[k] = normalizeDigitsDeep(value[k]);
      return out;
    }
    return value;
  }
  // Adds English thousands separators to a raw numeric string being
  // typed (keeps a single decimal point and up to 2 decimal digits).
  function formatThousandsInput(raw) {
    raw = toEnglishDigits(String(raw || "")).replace(/[^0-9.]/g, "");
    const firstDot = raw.indexOf(".");
    let intPart = firstDot === -1 ? raw : raw.slice(0, firstDot);
    let decPart = firstDot === -1 ? "" : raw.slice(firstDot + 1).replace(/\./g, "").slice(0, 2);
    intPart = intPart.replace(/^0+(?=\d)/, "");
    intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return firstDot === -1 ? intPart : intPart + "." + decPart;
  }
  // Strips formatting back down to a plain float for storage/calculation.
  function parseFormattedNumber(str) {
    const cleaned = toEnglishDigits(String(str || "")).replace(/,/g, "");
    const n = parseFloat(cleaned);
    return isNaN(n) ? 0 : n;
  }

  // Global, delegated input handling — works for elements added
  // dynamically after page load too, with no per-page wiring needed.
  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return;
    const skipTypes = ["date", "checkbox", "radio", "file", "color", "range", "hidden"];
    if (el instanceof HTMLInputElement && skipTypes.includes(el.type)) return;

    if (el.hasAttribute("data-numfmt")) {
      const before = el.value;
      const caretFromEnd = before.length - (el.selectionStart == null ? before.length : el.selectionStart);
      const formatted = formatThousandsInput(before);
      el.value = formatted;
      const pos = Math.max(0, formatted.length - caretFromEnd);
      try { el.setSelectionRange(pos, pos); } catch (err) { /* not all input types support this */ }
    } else {
      // plain digit normalization only (phone numbers, codes, IDs, etc.)
      const normalized = toEnglishDigits(el.value);
      if (normalized !== el.value) {
        const pos = el.selectionStart;
        el.value = normalized;
        try { el.setSelectionRange(pos, pos); } catch (err) { /* noop */ }
      }
    }
  }, true);

  global.CONST = CONST;
  global.AuditLog = AuditLog;
  global.UndoManager = UndoManager;
  global.SyncQueue = SyncQueue;
  global.toEnglishDigits = toEnglishDigits;
  global.normalizeDigitsDeep = normalizeDigitsDeep;
  global.formatThousandsInput = formatThousandsInput;
  global.parseFormattedNumber = parseFormattedNumber;
})(window);
