/* =========================================================
   store.js - طبقة الوصول للبيانات فوق IndexedDB
   كل صفحات النظام بتتعامل مع البيانات من هنا فقط
   ========================================================= */
(function (global) {
  "use strict";

  const LS_SESSION = "fx_session";
  const LS_CURRENT_APT = "fx_current_apartment";
  const LS_LAST_BACKUP = "fx_last_backup_at";
  const LS_LAST_REMINDER_SHOWN = "fx_last_backup_reminder_shown";
  const LS_BACKUP_REMINDER_DAYS = "fx_backup_reminder_days";
  const DEFAULT_REMINDER_DAYS = 7;

  const ENTITY_STORES = [
    "stages", "suppliers", "engineers",
    "expenses", "payments",
    "photos", "documents", "change_orders",
    "remaining_items",
  ];

  // ---------- Formatting helpers ----------
  // All numbers display with English (0-9) digits and English (,)
  // thousands separators throughout the system (dashboard, tables,
  // reports, PDF, print) regardless of how they were typed in.
  function fmtMoney(n) {
    n = Number(n) || 0;
    const sign = n < 0 ? "-" : "";
    return sign + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " ج.م";
  }
  // General-purpose number formatter (quantities, counts, percentages):
  // shows up to 2 decimal places only when the value actually has them.
  function fmtNumber(n, maxDecimals) {
    n = Number(n) || 0;
    maxDecimals = maxDecimals == null ? 2 : maxDecimals;
    const sign = n < 0 ? "-" : "";
    return sign + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: maxDecimals });
  }
  function fmtDate(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (isNaN(d)) return global.toEnglishDigits ? global.toEnglishDigits(isoStr) : isoStr;
    return d.toLocaleDateString("en-GB", { year: "numeric", month: "2-digit", day: "2-digit" });
  }
  function todayISO() {
    return new Date().toISOString().slice(0, 10);
  }

  // ---------- Current apartment ----------
  function getCurrentApartmentId() {
    return localStorage.getItem(LS_CURRENT_APT) || "";
  }
  function setCurrentApartmentId(id) {
    localStorage.setItem(LS_CURRENT_APT, id);
  }

  // ---------- Session (auth) ----------
  function getSession() {
    try { return JSON.parse(localStorage.getItem(LS_SESSION) || "null"); } catch (e) { return null; }
  }
  function setSession(obj) {
    localStorage.setItem(LS_SESSION, JSON.stringify(obj));
  }
  function clearSession() {
    localStorage.removeItem(LS_SESSION);
  }

  async function sha256(text) {
    const enc = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest("SHA-256", enc);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  const Auth = {
    getSession,
    isLoggedIn() { return !!getSession(); },
    async ensureDefaultAdmin() {
      const users = await IDB.getAll("users");
      if (users.length === 0) {
        const hash = await sha256("admin123");
        await IDB.put("users", { id: IDB.uid("user"), username: "admin", passwordHash: hash, role: "admin", createdAt: Date.now() });
      }
    },
    async login(username, password) {
      const users = await IDB.getAll("users");
      const hash = await sha256(password);
      const found = users.find((u) => u.username === username.trim() && u.passwordHash === hash);
      if (!found) return false;
      setSession({ userId: found.id, username: found.username, role: found.role });
      return true;
    },
    logout() {
      clearSession();
      location.href = "login.html";
    },
    async changePassword(oldPass, newPass) {
      const sess = getSession();
      if (!sess) return { ok: false, msg: "لا يوجد مستخدم مسجل دخول" };
      const user = await IDB.get("users", sess.userId);
      if (!user) return { ok: false, msg: "المستخدم غير موجود" };
      const oldHash = await sha256(oldPass);
      if (user.passwordHash !== oldHash) return { ok: false, msg: "كلمة المرور الحالية غير صحيحة" };
      user.passwordHash = await sha256(newPass);
      await IDB.put("users", user);
      return { ok: true };
    },
    // guard: call at top of every protected page
    guard() {
      if (!this.isLoggedIn()) {
        const next = encodeURIComponent(location.pathname.split("/").pop());
        location.href = "login.html?next=" + next;
        return false;
      }
      return true;
    },
  };

  // ---------- Apartments ----------
  const Apartments = {
    async list() {
      const list = await IDB.getAll("apartments");
      return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    async get(id) { return IDB.get("apartments", id); },
    async add(data) {
      const obj = normalizeDigitsDeep(Object.assign({
        id: IDB.uid("apt"),
        name: "شقة جديدة",
        contractValue: 0,
        discount: 0,
        additionsValue: 0,
        contractDate: "",
        startDate: "",
        expectedEndDate: "",
        clientName: "",
        unitNo: "",
        status: "شغال",
        supervisionEnabled: false,
        supervisionPct: 12,
        gpsSet: false,
        createdAt: Date.now(),
      }, data));
      await IDB.put("apartments", obj);
      await AuditLog.log("create", "apartments", obj.id, null, obj, obj.id);
      await SyncQueue.enqueue("create", "apartments", obj.id, obj);
      await ensureFixedStages(obj.id);
      return obj;
    },
    async update(id, patch) {
      const cur = await IDB.get("apartments", id);
      if (!cur) return null;
      const updated = normalizeDigitsDeep(Object.assign({}, cur, patch));
      await IDB.put("apartments", updated);
      await AuditLog.log("update", "apartments", id, cur, updated, id);
      await SyncQueue.enqueue("update", "apartments", id, updated);
      return updated;
    },
    async remove(id) {
      const apt = await IDB.get("apartments", id);
      // cascade delete all entity records belonging to this apartment
      for (const storeName of ENTITY_STORES) {
        const all = await IDB.getAll(storeName);
        const mine = all.filter((r) => r.apartmentId === id);
        for (const rec of mine) await IDB.delete(storeName, rec.id);
      }
      await IDB.delete("apartments", id);
      if (apt) await AuditLog.log("delete", "apartments", id, apt, null, id);
      await SyncQueue.enqueue("delete", "apartments", id, null);
      if (getCurrentApartmentId() === id) {
        const rest = await Apartments.list();
        setCurrentApartmentId(rest.length ? rest[0].id : "");
      }
      return apt;
    },
    // cascade-aware delete with a 5-second undo grace period: snapshots
    // the apartment AND every child record before removing them, so
    // clicking "تراجع" restores the whole thing exactly as it was.
    async removeWithUndo(id, label) {
      const apt = await IDB.get("apartments", id);
      if (!apt) return null;
      const snapshot = {};
      for (const storeName of ENTITY_STORES) {
        const all = await IDB.getAll(storeName);
        snapshot[storeName] = all.filter((r) => r.apartmentId === id);
      }
      await Apartments.remove(id);
      UndoManager.offer(`تم حذف ${label || apt.name}`, async () => {
        await IDB.put("apartments", apt);
        for (const storeName of ENTITY_STORES) {
          for (const rec of snapshot[storeName]) await IDB.put(storeName, rec);
        }
        await AuditLog.log("update", "apartments", id, null, apt, id);
        setCurrentApartmentId(id);
      });
      return apt;
    },
  };

  // ---------- Generic entity CRUD (scoped by apartmentId) ----------
  // Every entity type funnels through this one factory, so the audit
  // trail, offline sync queue, and undo grace period apply everywhere
  // automatically — no page has to remember to wire them in itself.
  function entity(storeName) {
    const api = {
      async list(apartmentId) {
        const all = await IDB.getAll(storeName);
        return all.filter((r) => r.apartmentId === (apartmentId || getCurrentApartmentId()));
      },
      async get(id) { return IDB.get(storeName, id); },
      async add(data, apartmentId) {
        const obj = normalizeDigitsDeep(Object.assign({ id: IDB.uid(storeName), apartmentId: apartmentId || getCurrentApartmentId(), createdAt: Date.now() }, data));
        await IDB.put(storeName, obj);
        await AuditLog.log("create", storeName, obj.id, null, obj, obj.apartmentId);
        await SyncQueue.enqueue("create", storeName, obj.id, obj);
        return obj;
      },
      async update(id, patch) {
        const cur = await IDB.get(storeName, id);
        if (!cur) return null;
        const updated = normalizeDigitsDeep(Object.assign({}, cur, patch, { id }));
        await IDB.put(storeName, updated);
        await AuditLog.log("update", storeName, id, cur, updated, updated.apartmentId);
        await SyncQueue.enqueue("update", storeName, id, updated);
        return updated;
      },
      // same as update(), but offers a 5-second "تراجع" snackbar that
      // reverts to the pre-edit snapshot if clicked in time.
      async updateWithUndo(id, patch, label) {
        const before = await IDB.get(storeName, id);
        const updated = await api.update(id, patch);
        if (updated && before) {
          UndoManager.offer(`تم تعديل ${label || "العنصر"}`, async () => {
            await IDB.put(storeName, before);
            await AuditLog.log("update", storeName, id, updated, before, before.apartmentId);
            await SyncQueue.enqueue("update", storeName, id, before);
          });
        }
        return updated;
      },
      async remove(id) {
        const cur = await IDB.get(storeName, id);
        await IDB.delete(storeName, id);
        if (cur) {
          await AuditLog.log("delete", storeName, id, cur, null, cur.apartmentId);
          await SyncQueue.enqueue("delete", storeName, id, null);
        }
        return cur;
      },
      // same as remove(), but offers a 5-second "تراجع" snackbar that
      // restores the exact record if clicked in time.
      async removeWithUndo(id, label) {
        const removed = await api.remove(id);
        if (removed) {
          UndoManager.offer(`تم حذف ${label || "العنصر"}`, async () => {
            await IDB.put(storeName, removed);
            await AuditLog.log("update", storeName, id, null, removed, removed.apartmentId);
            await SyncQueue.enqueue("update", storeName, id, removed);
          });
        }
        return removed;
      },
    };
    return api;
  }

  const Stages = entity("stages");
  const Suppliers = entity("suppliers");
  const Engineers = entity("engineers");
  const Expenses = entity("expenses");
  const Payments = entity("payments");
  const Photos = entity("photos");
  const Documents = entity("documents");
  const ChangeOrders = entity("change_orders");
  // Manually-entered remaining-work line items (title + optional note),
  // used only by the remaining-works report. Not linked to stages,
  // prices, or progress — the user types what's left by hand.
  const RemainingItems = entity("remaining_items");

  // ---------- Fixed execution stages & per-stage expense types ----------
  // This list is the single source of truth for every project's
  // execution stages. It mirrors the real order of finishing work,
  // it is FIXED (not user-editable, not reorderable, nothing can be
  // added to or removed from it), and every part of the system
  // (expenses, reports, progress %) reads from it via Store.STAGE_NAMES.
  const STAGE_NAMES = Object.freeze([
    "اعمال البناء والتعديل المعماري",
    "اعمال تأسيس كهرباء",
    "اعمال تأسيس سباكة",
    "اعمال تأسيس التكييفات",
    "اعمال اللياسة",
    "اعمال الجيبسيوم بورد",
    "اعمال تأسيس الدهانات",
    "اعمال السيراميك والرخام",
    "اعمال الأبواب والشبابيك",
    "اعمال التجاليد والديكور",
    "اعمال تشطيب الكهرباء",
    "اعمال تشطيب الدهانات",
    "اعمال تشطيب السباكة",
    "اعمال أخرى",
  ]);

  // Default expense-type / item list per fixed stage. When a stage is
  // selected while adding an expense, only these items load — the field
  // is never a free/open text box. Users can still append new items via
  // Store.CustomItems without ever mutating these defaults.
  const STAGE_ITEMS = Object.freeze({
    "اعمال البناء والتعديل المعماري": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال تأسيس كهرباء": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال تأسيس سباكة": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال تأسيس التكييفات": ["خامات", "مصنعيات", "دفعة تحت الحساب", "توريد وتركيب"],
    "اعمال اللياسة": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال الجيبسيوم بورد": ["خامات", "مصنعيات", "دفعة تحت الحساب", "توريد وتركيب"],
    "اعمال تأسيس الدهانات": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال السيراميك والرخام": ["خامات", "مصنعيات", "دفعة تحت الحساب"],
    "اعمال الأبواب والشبابيك": ["باب خشب", "باب مصفح", "شبابيك ألوميتال", "زجاج", "مفصلات", "إكسسوارات", "دفعة تحت الحساب", "دفعة استلام نهائي"],
    "اعمال التجاليد والديكور": ["خامات", "مصنعيات", "دفعة تحت الحساب", "دفعة استلام نهائي"],
    "اعمال تشطيب الكهرباء": ["خامات", "مصنعيات", "دفعة تحت الحساب", "دفعة استلام نهائي"],
    "اعمال تشطيب الدهانات": ["خامات", "مصنعيات", "دفعة تحت الحساب", "دفعة استلام نهائي"],
    "اعمال تشطيب السباكة": ["خلاطات", "أحواض", "كرسي", "بانيو", "شاور", "سخان", "إكسسوارات", "خامات", "مصنعيات", "دفعة تحت الحساب", "دفعة استلام نهائي"],
    "اعمال أخرى": ["نظافة", "نقل رتش", "حساب ونش", "تحميل", "حساب انتقالات", "إيجار معدات", "صيانة", "يوميات", "مشال"],
  });

  function getDefaultStageItems(stageName) {
    return (STAGE_ITEMS[stageName] || []).slice();
  }
  // kept for backward compatibility with any code still calling the old name
  function getRelatedItems(stageName) { return getDefaultStageItems(stageName); }

  // User-added items, appended under a fixed stage without ever touching
  // the defaults above. Stored globally (not per-apartment) since the
  // item taxonomy itself is shared across the whole system.
  const CustomItems = {
    async list(stageName) {
      const all = await IDB.getAll("custom_items");
      return all.filter((r) => r.stageName === stageName).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    },
    async add(stageName, name) {
      name = (name || "").trim();
      if (!name) return null;
      const obj = { id: IDB.uid("citem"), stageName, name, createdAt: Date.now() };
      await IDB.put("custom_items", obj);
      return obj;
    },
  };

  // Full item list for a stage = fixed defaults + any custom additions,
  // never mutating the defaults themselves.
  async function getStageItems(stageName) {
    const defaults = getDefaultStageItems(stageName);
    const custom = (await CustomItems.list(stageName)).map((r) => r.name);
    const seen = new Set(defaults);
    const merged = defaults.slice();
    custom.forEach((n) => { if (!seen.has(n)) { seen.add(n); merged.push(n); } });
    return merged;
  }

  // Keeps every apartment's "stages" records aligned with the fixed
  // STAGE_NAMES list/order: creates any missing stage, and fixes the
  // order field of ones that already exist. Never deletes a record, so
  // any historical stage data already on disk is preserved.
  async function ensureFixedStages(apartmentId) {
    const current = await Stages.list(apartmentId);
    const byName = {};
    current.forEach((s) => { byName[s.name] = s; });
    for (let i = 0; i < STAGE_NAMES.length; i++) {
      const name = STAGE_NAMES[i];
      const order = i + 1;
      const existing = byName[name];
      if (!existing) {
        await Stages.add({ name, order, color: STAGE_COLORS[i % STAGE_COLORS.length], progress: 0 }, apartmentId);
      } else if (existing.order !== order) {
        await Stages.update(existing.id, { order });
      }
    }
  }

  // ---------- Aggregate totals for dashboard/reports ----------
  async function computeTotals(apartmentId) {
    const apt = apartmentId || getCurrentApartmentId();
    const [expenses, payments] = await Promise.all([Expenses.list(apt), Payments.list(apt)]);
    const totalExpense = expenses.reduce((s, e) => s + (Number(e.total) || 0), 0);
    const totalCollected = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    return { totalExpense, totalCollected, remaining: totalCollected - totalExpense, expenseCount: expenses.length, paymentCount: payments.length };
  }

  // ---------- Stage pricing / remaining-works valuation ----------
  // Each fixed stage can carry an agreed price (Stages.update({price})
  // from stages.html). Together with its progress % this gives, per
  // stage: value of work already executed vs. value still owed for the
  // work remaining — and summed across stages, the project's total
  // agreed contract value.
  async function computeStageFinancials(apartmentId) {
    const apt = apartmentId || getCurrentApartmentId();
    const all = await Stages.list(apt);
    const stages = all
      .filter((s) => STAGE_NAMES.includes(s.name))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    let totalContract = 0, completedValue = 0, remainingValue = 0;
    const rows = stages.map((s) => {
      const price = Number(s.price) || 0;
      const progress = Math.max(0, Math.min(100, Number(s.progress) || 0));
      const doneValue = price * progress / 100;
      const dueValue = price - doneValue;
      totalContract += price; completedValue += doneValue; remainingValue += dueValue;
      return {
        id: s.id, name: s.name, order: s.order || 0,
        progress, price, doneValue, dueValue,
        finished: progress >= 100,
      };
    });
    return { stages: rows, totalContract, completedValue, remainingValue };
  }

  // ---------- Remaining works report, based on actual money only ----------
  // No stage price and no progress % are involved anywhere here. Two
  // simple, independent things feed this report:
  //  1) "collected from client" (Payments) minus "actual expenses" gives
  //     the money balance still held vs. spent.
  //  2) each stage is marked finished/not-finished by hand (the user
  //     telling the system "this stage is done") — never derived from a
  //     price or a percentage.
  // The remaining-work items themselves are entered manually by the user
  // (RemainingItems) rather than computed.
  async function computeRemainingWorks(apartmentId) {
    const apt = apartmentId || getCurrentApartmentId();
    const [all, expenses, payments, manualItems] = await Promise.all([
      Stages.list(apt), Expenses.list(apt), Payments.list(apt), RemainingItems.list(apt),
    ]);
    const stages = all
      .filter((s) => STAGE_NAMES.includes(s.name))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    const spentByStage = {};
    expenses.forEach((e) => {
      const k = e.stage || "بدون مرحلة";
      spentByStage[k] = (spentByStage[k] || 0) + (Number(e.total) || 0);
    });
    const totalCollected = payments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const totalExpense = expenses.reduce((s, e) => s + (Number(e.total) || 0), 0);
    const rows = stages.map((s) => {
      const spent = spentByStage[s.name] || 0;
      return {
        id: s.id, name: s.name, order: s.order || 0,
        spent,
        started: spent > 0,
        finished: !!s.finished,
      };
    });
    const finishedStages = rows.filter((r) => r.finished);
    const pendingStages = rows.filter((r) => !r.finished);
    return {
      stages: rows, finishedStages, pendingStages,
      totalCollected, totalExpense,
      balanceRemaining: totalCollected - totalExpense,
      manualItems: manualItems.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
    };
  }

  // ---------- Client balance: paid vs. expenses vs. owed ----------
  // "owed" is measured against the total agreed price of the fixed
  // stages (Store.computeStageFinancials), not against expenses — a
  // client owes the contract value minus what they've already paid,
  // regardless of how much of that money has been spent on site.
  async function computeClientBalance(apartmentId) {
    const apt = apartmentId || getCurrentApartmentId();
    const [totals, fin] = await Promise.all([computeTotals(apt), computeStageFinancials(apt)]);
    return {
      totalCollected: totals.totalCollected,
      totalExpense: totals.totalExpense,
      paymentCount: totals.paymentCount,
      totalContract: fin.totalContract,
      remainingDue: fin.totalContract - totals.totalCollected,
    };
  }

  // ---------- Project commercial overview ----------
  // Contract value is explicit at project level, while stage prices remain
  // useful for execution forecasting. Additions/discounts are kept separate
  // so the original contract amount is never lost.
  async function computeProjectOverview(apartmentId) {
    const apt = await Apartments.get(apartmentId || getCurrentApartmentId());
    if (!apt) return null;
    const [totals, stageFin, stages, changeOrders] = await Promise.all([
      computeTotals(apt.id),
      computeStageFinancials(apt.id),
      Stages.list(apt.id),
      ChangeOrders.list(apt.id),
    ]);
    const base = Number(apt.contractValue) || stageFin.totalContract || 0;
    const discount = Number(apt.discount) || 0;
    const approvedAdditions = (changeOrders || [])
      .filter(o => (o.status || "موافق عليه") === "موافق عليه")
      .reduce((s,o) => s + (Number(o.clientPrice) || 0), 0);
    const additions = Math.max(Number(apt.additionsValue) || 0, approvedAdditions);
    const finalContract = Math.max(0, base + additions - discount);
    const progress = stages.length ? stages.filter(s => STAGE_NAMES.includes(s.name)).reduce((s,x)=>s + Math.max(0,Math.min(100,Number(x.progress)||0)),0) / STAGE_NAMES.length : 0;
    const remainingClient = Math.max(0, finalContract - totals.totalCollected);
    const estimatedProfit = finalContract - totals.totalExpense;
    return {
      apt, totals, stageFin, stages, changeOrders, baseContract: base, discount, additions,
      finalContract, progress, remainingClient, estimatedProfit,
      profitMargin: finalContract ? (estimatedProfit / finalContract) * 100 : 0,
    };
  }

  function groupSum(list, keyFn, valFn) {
    const map = {};
    list.forEach((it) => {
      const k = keyFn(it) || "غير محدد";
      map[k] = (map[k] || 0) + (valFn ? valFn(it) : (Number(it.total) || 0));
    });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }

  // ---------- File helpers (store real Blobs in IndexedDB) ----------
  const Files = {
    objectURL(blob) { return blob ? URL.createObjectURL(blob) : ""; },
    async compressImage(file, maxDim, quality) {
      maxDim = maxDim || 1280; quality = quality || 0.75;
      if (!file.type || !file.type.startsWith("image/")) return file;
      try {
        const bitmap = await createImageBitmap(file);
        let { width, height } = bitmap;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        canvas.getContext("2d").drawImage(bitmap, 0, 0, width, height);
        return await new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), "image/jpeg", quality));
      } catch (e) {
        return file;
      }
    },
  };

  // ---------- Seed data (runs once, only if no apartments exist) ----------
  const STAGE_COLORS = ["#FF4B57", "#FF8A00", "#5B6CFF", "#8B5CF6", "#3AA0FF", "#18C98D"];
  const STAGES_SEED = STAGE_NAMES.map((name, i) => ({
    name, order: i + 1, color: STAGE_COLORS[i % STAGE_COLORS.length],
    // simulate a project roughly a third of the way through execution
    progress: i < 6 ? 100 : i < 8 ? 60 : 0,
  }));
  const SUPPLIER_NAMES_SEED = ["شركة النور للمقاولات", "مؤسسة الأمانة", "معرض الاتحاد للسيراميك", "شركة المتحدة للكهرباء", "مصنع الحديثة للأخشاب", "تجارة الرواد", "شركة الإتقان", "معرض بيت الديكور"];
  const ENGINEER_NAMES_SEED = [
    { name: "أسطى محمود حسن", specialty: "مقاول محارة وأعمال بناء" },
    { name: "أسطى خالد عبد الرحمن", specialty: "فني كهرباء" },
    { name: "أسطى يوسف فؤاد", specialty: "فني سباكة" },
    { name: "عم رمضان علي", specialty: "عامل يومية" },
  ];
  const PAYMENT_METHODS = ["كاش", "تحويل بنكي", "فودافون كاش", "شيك", "إنستاباي"];

  function rint(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
  function rpick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function daysAgoISO(d) { const dt = new Date(); dt.setDate(dt.getDate() - d); return dt.toISOString().slice(0, 10); }

  async function seedApartment(apartmentId) {
    const stages = [];
    for (const s of STAGES_SEED) stages.push(await Stages.add(s, apartmentId));

    const suppliers = [];
    for (const name of SUPPLIER_NAMES_SEED) {
      suppliers.push(await Suppliers.add({
        name, category: rpick(["مواد كهرباء", "مواد سباكة", "دهانات", "سيراميك ورخام", "أخشاب ونجارة"]),
        phone: "01" + rint(0, 2) + rint(10000000, 99999999),
        whatsapp: "01" + rint(0, 2) + rint(10000000, 99999999),
        address: rpick(["القاهرة", "الجيزة", "الإسكندرية", "الإسماعيلية"]) + " - " + rpick(["شارع الملك", "المنطقة الصناعية", "شارع النصر"]),
        bank: rpick(["البنك الأهلي", "بنك مصر", "CIB"]) + " - " + rint(1000, 9999) + "****",
      }, apartmentId));
    }

    const engineers = [];
    for (const e of ENGINEER_NAMES_SEED) {
      engineers.push(await Engineers.add({
        name: e.name, specialty: e.specialty,
        phone: "01" + rint(0, 2) + rint(10000000, 99999999),
      }, apartmentId));
    }

    const expenses = [];
    for (let i = 0; i < 32; i++) {
      const stage = rpick(stages.slice(0, 10)); // bias toward already-active stages
      const items = getDefaultStageItems(stage.name);
      const item = items.length ? rpick(items) : "بند عام";
      const useSupplier = Math.random() < 0.55;
      const supplier = useSupplier ? rpick(suppliers) : null;
      const worker = !useSupplier ? rpick(engineers) : null;
      const date = daysAgoISO(rint(0, 120));
      const qty = rint(1, 20);
      const unitPrice = rint(20, 1200);
      const total = rint(200, 15000);
      expenses.push(await Expenses.add({
        date,
        stageId: stage.id, stage: stage.name,
        item, expenseType: item, expenseGroup: stage.name,
        quantity: qty, unitPrice: unitPrice,
        paymentMethod: rpick(PAYMENT_METHODS),
        supplierId: supplier ? supplier.id : "", supplier: supplier ? supplier.name : "",
        workerId: worker ? worker.id : "", worker: worker ? worker.name : "",
        total, description: item,
        invoiceNo: Math.random() < 0.6 ? "INV-" + rint(10000, 99999) : "",
        hasInvoice: Math.random() < 0.5,
        images: [],
        status: rpick(["معتمد", "قيد المراجعة"]), notes: "",
      }, apartmentId));
    }

    for (let i = 0; i < 8; i++) {
      await Payments.add({
        amount: rint(3000, 40000), date: daysAgoISO(rint(0, 130)),
        method: rpick(PAYMENT_METHODS), receiptNo: "R-" + rint(1000, 9999), notes: "",
      }, apartmentId);
    }
  }

  async function ensureSeeded() {
    const apts = await Apartments.list();
    if (apts.length === 0) {
      const apt = await Apartments.add({ name: "شقة المقطم", status: "شغال", clientName: "أحمد السيد", unitNo: "12" });
      await seedApartment(apt.id);
      setCurrentApartmentId(apt.id);
    } else if (!getCurrentApartmentId()) {
      setCurrentApartmentId(apts[0].id);
    }
    // Every project — new or already existing — must run on the same
    // fixed stage structure. This aligns (and never deletes) each
    // apartment's stages against STAGE_NAMES on every load.
    const allApts = await Apartments.list();
    for (const a of allApts) await ensureFixedStages(a.id);
  }

  // ---------- Backup / Restore (full JSON export/import) ----------
  const Backup = {
    async exportAll() {
      const dump = { version: DB_VERSION_TAG(), exportedAt: new Date().toISOString(), users: await IDB.getAll("users"), apartments: await IDB.getAll("apartments") };
      for (const s of ENTITY_STORES) {
        // skip binary-heavy stores' blobs in JSON export (not JSON-serializable); export metadata only
        const all = await IDB.getAll(s);
        dump[s] = all.map((r) => {
          const clone = Object.assign({}, r);
          if (clone.fileBlob) clone.fileBlob = null; // blobs are excluded from JSON backup
          if (clone.hasFile) clone.hasFile = clone.hasFile; // keep flag
          return clone;
        });
      }
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "نسخة-احتياطية-" + todayISO() + ".json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      Backup.markBackupDone();
    },
    async importAll(jsonObj) {
      if (jsonObj.apartments) for (const r of jsonObj.apartments) await IDB.put("apartments", r);
      if (jsonObj.users) for (const r of jsonObj.users) await IDB.put("users", r);
      for (const s of ENTITY_STORES) {
        if (Array.isArray(jsonObj[s])) for (const r of jsonObj[s]) await IDB.put(s, r);
      }
    },

    // ---------- Backup reminder tracking ----------
    // Records the moment a backup export actually happened, so the
    // reminder banner can tell how many days it's been since.
    markBackupDone() {
      localStorage.setItem(LS_LAST_BACKUP, new Date().toISOString());
      localStorage.setItem(LS_LAST_REMINDER_SHOWN, todayISO());
    },
    getLastBackupAt() {
      return localStorage.getItem(LS_LAST_BACKUP) || null;
    },
    daysSinceLastBackup() {
      const last = Backup.getLastBackupAt();
      if (!last) return Infinity;
      const diffMs = Date.now() - new Date(last).getTime();
      return Math.floor(diffMs / 86400000);
    },
    getReminderIntervalDays() {
      const v = parseInt(localStorage.getItem(LS_BACKUP_REMINDER_DAYS), 10);
      return Number.isFinite(v) && v > 0 ? v : DEFAULT_REMINDER_DAYS;
    },
    setReminderIntervalDays(days) {
      localStorage.setItem(LS_BACKUP_REMINDER_DAYS, String(Math.max(1, parseInt(days, 10) || DEFAULT_REMINDER_DAYS)));
    },
    // True when a backup is overdue AND we haven't already nagged the
    // user today (so the reminder shows at most once per day, on any
    // page, rather than on every single page load).
    isReminderDue() {
      const days = Backup.daysSinceLastBackup();
      if (days < Backup.getReminderIntervalDays()) return false;
      const shownToday = localStorage.getItem(LS_LAST_REMINDER_SHOWN);
      return shownToday !== todayISO();
    },
    snoozeReminderToday() {
      localStorage.setItem(LS_LAST_REMINDER_SHOWN, todayISO());
    },
  };
  function DB_VERSION_TAG() { return "1.0"; }

  // ---------- Global (cross-apartment) dashboard stats ----------
  async function computeGlobalStats() {
    const apts = await Apartments.list();
    const [allExpenses, allPayments] = await Promise.all([IDB.getAll("expenses"), IDB.getAll("payments")]);
    const active = apts.filter((a) => (a.status || "شغال") === "شغال").length;
    const completed = apts.filter((a) => a.status === "مسلم").length;
    const totalExpense = allExpenses.reduce((s, e) => s + (Number(e.total) || 0), 0);
    const totalCollected = allPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const aptById = {};
    apts.forEach((a) => (aptById[a.id] = a));
    return {
      totalApartments: apts.length, active, completed,
      totalExpense, totalCollected, remaining: totalCollected - totalExpense,
      aptById, apartments: apts,
    };
  }

  global.Store = {
    Auth, Apartments, Stages, Suppliers, Engineers, Expenses, Payments,
    Photos, Documents, ChangeOrders, CustomItems, RemainingItems,
    STAGE_NAMES, STAGE_ITEMS, getRelatedItems, getDefaultStageItems, getStageItems,
    ensureFixedStages, PAYMENT_METHODS,
    Files, Backup, AuditLog,
    computeTotals, computeGlobalStats, computeStageFinancials, computeRemainingWorks, computeClientBalance, computeProjectOverview, groupSum,
    getCurrentApartmentId, setCurrentApartmentId,
    fmtMoney, fmtNumber, fmtDate, todayISO,
    rint, rpick,
    async init() {
      await IDB.openDB();
      await Auth.ensureDefaultAdmin();
      await ensureSeeded();
    },
  };
})(window);
