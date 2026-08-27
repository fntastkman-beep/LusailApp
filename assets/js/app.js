/* =========================================================
   app.js - سلوكيات مشتركة بين كل صفحات النظام
   ========================================================= */
(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", () => {
    setupProfessionalPrint();
    applyLusailBranding();
    setupNavigation();
    enhanceAccessibility();
    bindRipple();
    bindFilterToggles();
    bindBreakdownToggles();
    bindOpLogToggles();
    bindDropzones();
    animateCounters();
    checkBackupReminder();
  });

  // ---------- Periodic backup reminder ----------
  // Shows at most once per day, on any logged-in page, when the last
  // JSON backup export is older than the configured reminder interval
  // (or a backup was never made). Reads/writes localStorage only, so
  // it works even before Store.init()/IndexedDB have finished opening.
  function checkBackupReminder() {
    if (document.body.classList.contains("login-page")) return;
    if (!window.Store || !Store.Auth.isLoggedIn()) return;
    if (!Store.Backup.isReminderDue()) return;
    if (!window.Swal) return;

    const days = Store.Backup.daysSinceLastBackup();
    const msg = days === Infinity
      ? "لسه ما عملتش أي نسخة احتياطية للبيانات."
      : `آخر نسخة احتياطية كانت من ${days} يوم.`;

    Swal.fire({
      title: "تذكير بالنسخ الاحتياطي",
      text: `${msg} يُفضّل تصدير نسخة احتياطية إضافية الآن للاحتفاظ بها في مكان تاني.`,
      icon: "info",
      showCancelButton: true,
      confirmButtonText: "نسخ احتياطي الآن",
      cancelButtonText: "لاحقًا",
      reverseButtons: true,
    }).then(async (r) => {
      if (r.isConfirmed) {
        await IDB.openDB();
        await Store.Backup.exportAll();
        appToast("جاري تنزيل النسخة الاحتياطية", "success");
      } else {
        Store.Backup.snoozeReminderToday();
      }
    });
  }

  // ---------- Global navigation / information architecture ----------
  function setupNavigation() {
    if (document.body.classList.contains("login-page")) return;
    if (document.querySelector(".app-sidebar")) return;

    const page = (location.pathname.split("/").pop() || "index.html").split("?")[0] || "index.html";
    const nav = [
      {group:"الرئيسية", items:[
        ["dashboard.html","لوحة التحكم","fa-gauge-high"],
        ["index.html","المشروع الحالي","fa-building"],
        ["apartments.html","المشاريع","fa-building-circle-check"]
      ]},
      {group:"إدارة المشروع", items:[
        ["stages.html","بنود التنفيذ","fa-list-check"],
        ["change-orders.html","الإضافات والتغييرات","fa-file-circle-plus"],
        ["photos.html","صور الإنجاز","fa-images"],
        ["documents.html","المستندات","fa-folder-open"]
      ]},
      {group:"المالية", items:[
        ["expenses.html","المصروفات","fa-receipt"],
        ["payments.html","دفعات العملاء","fa-money-bill-transfer"],
        ["suppliers.html","الموردون والمقاولون","fa-users-gear"]
      ]},
      {group:"التقارير", items:[
        ["reports.html","التقارير الشاملة","fa-chart-pie"],
        ["apartment-report.html","التقرير التفصيلي","fa-file-invoice-dollar"],
        ["client-balance-report.html","حساب العميل","fa-file-invoice"],
        ["remaining-works-report.html","الأعمال المتبقية","fa-clipboard-check"]
      ]},
      {group:"الإدارة", items:[
        ["engineers.html","فريق العمل","fa-user-tie"],
        ["settings.html","الإعدادات","fa-sliders"]
      ]}
    ];

    const aside=document.createElement("aside");
    aside.className="app-sidebar";
    aside.setAttribute("aria-label","التنقل الرئيسي");
    aside.innerHTML=`
      <div class="sb-brand">
        <img class="lusail-logo" src="assets/brand/lusail-logo.png" alt="Lusail">
        <div class="sb-brand-copy"><div class="sb-name">إدارة مشاريع التشطيب</div><div class="sb-sub">للتطوير العقاري وإدارة الفنادق</div></div>
      </div>
      <div class="sb-scroll"></div>
      <div class="sb-footer"><a class="sb-link sb-footer-link" href="settings.html"><i class="fa-solid fa-circle-info"></i><span>الإعدادات والمساعدة</span></a></div>`;
    const scroll=aside.querySelector(".sb-scroll");
    nav.forEach(section=>{
      const g=document.createElement("div"); g.className="sb-group";
      g.innerHTML=`<div class="sb-label">${section.group}</div>`;
      section.items.forEach(([href,label,icon])=>{
        const a=document.createElement("a");
        a.className="sb-link"; a.href=href; a.dataset.page=href;
        a.innerHTML=`<i class="fa-solid ${icon}"></i><span>${label}</span>`;
        if(page===href) a.classList.add("active");
        g.appendChild(a);
      });
      scroll.appendChild(g);
    });
    document.body.appendChild(aside);

    const mobile=document.createElement("nav");
    mobile.className="app-mobile-nav";
    mobile.setAttribute("aria-label","تنقل سريع");
    const quick=[
      ["dashboard.html","الرئيسية","fa-house"],
      ["index.html","المشروع","fa-building"],
      ["expenses.html","المصروفات","fa-receipt"],
      ["payments.html","الدفعات","fa-money-bill"],
      ["reports.html","التقارير","fa-chart-pie"]
    ];
    quick.forEach(([href,label,icon])=>{
      const a=document.createElement("a"); a.href=href; a.dataset.page=href;
      a.innerHTML=`<i class="fa-solid ${icon}"></i><span>${label}</span>`;
      if(page===href) a.classList.add("active");
      mobile.appendChild(a);
    });
    document.body.appendChild(mobile);
  }

  // ---------- Accessibility polish without changing business logic ----------
  function enhanceAccessibility(){
    document.querySelectorAll(".tool-card,.apt-card,.action-row,.entity-card,.list-card,.media-tile").forEach(el=>{
      if(!el.hasAttribute("tabindex")) el.setAttribute("tabindex","0");
      if(!el.hasAttribute("role")) el.setAttribute("role","button");
      el.addEventListener("keydown",e=>{
        if((e.key==="Enter"||e.key===" ") && typeof el.click==="function"){
          e.preventDefault(); el.click();
        }
      });
    });
    document.querySelectorAll("input,select,textarea").forEach(el=>{
      if(el.required){
        const label=el.closest(".field")?.querySelector("label");
        if(label && !label.querySelector(".required-mark")){
          const mark=document.createElement("span"); mark.className="required-mark"; mark.textContent=" *"; mark.style.color="var(--red)"; label.appendChild(mark);
        }
      }
    });
  }

  // ---------- Professional print system ----------
  function setupProfessionalPrint() {
    if (document.body.classList.contains("login-page")) return;

    const shell = document.querySelector(".app-shell");
    if (!shell) return;

    const topbar = shell.querySelector(".topbar");
    const pageTitleRow = shell.querySelector(".page-title-row");
    const existingPrint = document.querySelector('[onclick*="window.print"], .js-print-btn');

    if (!existingPrint && (topbar || pageTitleRow)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "icon-btn ripple js-print-btn no-print";
      btn.title = "طباعة التقرير";
      btn.setAttribute("aria-label", "طباعة التقرير");
      btn.innerHTML = '<i class="fa-solid fa-print"></i>';
      btn.addEventListener("click", () => window.print());
      if (topbar) {
        const actions = topbar.querySelector(".topbar-actions");
        if (actions) actions.prepend(btn);
        else topbar.appendChild(btn);
      } else {
        pageTitleRow.appendChild(btn);
      }
    }

    if (!shell.querySelector(".print-header")) {
      const titleEl = shell.querySelector(".topbar h1, .topbar #pageH1, .page-title-row h1, .page-title-row h2");
      const title = (titleEl?.textContent || document.title || "تقرير").trim();
      const company = "نظام إدارة مشاريع التشطيب";
      const today = new Intl.DateTimeFormat("ar-EG", { year:"numeric", month:"long", day:"numeric" }).format(new Date());
      const header = document.createElement("div");
      header.className = "print-header";
      header.innerHTML = `
        <div class="brand app-brand-inline">
          <img class="print-brand-logo" src="assets/brand/lusail-logo.png" alt="Lusail">
          <div>
            <div class="company">لوسيل للتطوير العقاري وإدارة الفنادق</div>
            <div class="report-title" data-print-title></div>
          </div>
        </div>
        <div class="meta">
          <div><strong>تاريخ الطباعة:</strong> ${today}</div>
          <div><strong>المستند:</strong> نسخة للطباعة</div>
        </div>`;
      header.querySelector("[data-print-title]").textContent = title;
      shell.prepend(header);
    }

    if (!shell.querySelector(".print-footer")) {
      const footer = document.createElement("div");
      footer.className = "print-footer";
      footer.textContent = "نظام إدارة مشاريع التشطيب • مستند مطبوع";
      shell.appendChild(footer);
    }

    window.addEventListener("beforeprint", () => {
      const titleEl = shell.querySelector(".topbar h1, .topbar #pageH1, .page-title-row h1, .page-title-row h2");
      const title = (titleEl?.textContent || document.title || "تقرير").trim();
      const out = shell.querySelector("[data-print-title]");
      if (out) out.textContent = title;
      applyLusailBranding();
    });
  }


  // ---------- Lusail brand injection for all static print headers ----------
  function applyLusailBranding() {
    const logoSrc = "assets/brand/lusail-logo.png";
    document.querySelectorAll(".print-header .brand, .official-print-header .brand").forEach(brand => {
      if (brand.querySelector(".print-brand-logo")) return;
      const img = document.createElement("img");
      img.className = "print-brand-logo";
      img.src = logoSrc;
      img.alt = "Lusail";
      brand.classList.add("app-brand-inline");
      const oldMark = brand.querySelector(".brand-mark-print, .mark, .sb-mark");
      if (oldMark) oldMark.style.display = "none";
      brand.insertBefore(img, brand.firstChild);
    });
  }

  // ---------- Ripple effect on interactive cards ----------
  function bindRipple() {
    document.querySelectorAll(".ripple").forEach((el) => {
      el.addEventListener("click", function (e) {
        const rect = this.getBoundingClientRect();
        const circle = document.createElement("span");
        const size = Math.max(rect.width, rect.height);
        circle.className = "ripple-effect";
        circle.style.width = circle.style.height = size + "px";
        circle.style.left = e.clientX - rect.left - size / 2 + "px";
        circle.style.top = e.clientY - rect.top - size / 2 + "px";
        this.appendChild(circle);
        setTimeout(() => circle.remove(), 600);
      });
    });
  }

  // ---------- Filter panel toggle ----------
  function bindFilterToggles() {
    document.querySelectorAll("[data-toggle-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.querySelector(btn.getAttribute("data-toggle-filter"));
        if (target) target.classList.toggle("open");
        const icon = btn.querySelector(".chev");
        if (icon) icon.classList.toggle("fa-rotate-180");
      });
    });
  }

  // ---------- Breakdown (توزيع المصروفات) expandable rows ----------
  function bindBreakdownToggles() {
    document.querySelectorAll("[data-toggle-breakdown]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.querySelector(btn.getAttribute("data-toggle-breakdown"));
        if (target) target.classList.toggle("open");
        const icon = btn.querySelector(".chev");
        if (icon) icon.classList.toggle("fa-rotate-180");
      });
    });
  }

  // ---------- Operation log expand ----------
  function bindOpLogToggles() {
    document.querySelectorAll("[data-toggle-op]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.querySelector(btn.getAttribute("data-toggle-op"));
        if (target) target.classList.toggle("open");
        btn.classList.toggle("selected");
      });
    });
  }

  // ---------- Drag & drop zones ----------
  function bindDropzones() {
    document.querySelectorAll(".dropzone").forEach((zone) => {
      const input = zone.querySelector("input[type=file]");
      if (!input) return;
      zone.addEventListener("click", () => input.click());
      ["dragenter", "dragover"].forEach((evt) =>
        zone.addEventListener(evt, (e) => {
          e.preventDefault();
          zone.style.borderColor = "var(--primary)";
        })
      );
      ["dragleave", "drop"].forEach((evt) =>
        zone.addEventListener(evt, (e) => {
          e.preventDefault();
          zone.style.borderColor = "";
        })
      );
      zone.addEventListener("drop", (e) => {
        if (e.dataTransfer.files.length) {
          input.files = e.dataTransfer.files;
          handleFilePreview(input);
        }
      });
      input.addEventListener("change", () => handleFilePreview(input));
    });
  }

  function handleFilePreview(input) {
    const previewWrap = document.querySelector(input.getAttribute("data-preview"));
    if (!previewWrap) return;
    previewWrap.innerHTML = "";
    Array.from(input.files).forEach((file) => {
      const thumb = document.createElement("span");
      thumb.className = "preview-thumb";
      if (file.type.startsWith("image/")) {
        const img = document.createElement("img");
        img.src = URL.createObjectURL(file);
        thumb.appendChild(img);
      } else {
        thumb.innerHTML = '<i class="fa-solid fa-file-pdf" style="color:#FF4B57;font-size:1.3rem;"></i>';
      }
      const rm = document.createElement("span");
      rm.className = "rm";
      rm.innerHTML = '<i class="fa-solid fa-xmark"></i>';
      rm.addEventListener("click", (ev) => {
        ev.stopPropagation();
        thumb.remove();
      });
      thumb.appendChild(rm);
      previewWrap.appendChild(thumb);
    });
  }

  // ---------- Animate big numbers on load ----------
  function animateCounters() {
    document.querySelectorAll("[data-count]").forEach((el) => {
      const end = parseFloat(el.getAttribute("data-count"));
      const suffix = el.getAttribute("data-suffix") || "";
      const dur = 900;
      const start = performance.now();
      function tick(now) {
        const p = Math.min(1, (now - start) / dur);
        const eased = 1 - Math.pow(1 - p, 3);
        const val = end * eased;
        el.textContent = val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + suffix;
        if (p < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  }

  window.bindRipple = bindRipple;

  // ---------- Toast helper (SweetAlert2) ----------
  window.appToast = function (title, icon = "success") {
    if (window.Swal) {
      Swal.mixin({
        toast: true,
        position: "top",
        showConfirmButton: false,
        timer: 2200,
        timerProgressBar: true,
      }).fire({ icon, title });
    }
  };

  window.appConfirm = function (opts) {
    if (!window.Swal) return Promise.resolve(true);
    return Swal.fire({
      title: opts.title || "تأكيد",
      text: opts.text || "",
      icon: opts.icon || "warning",
      showCancelButton: true,
      confirmButtonText: opts.confirmText || "تأكيد",
      cancelButtonText: opts.cancelText || "إلغاء",
      reverseButtons: true,
    }).then((r) => r.isConfirmed);
  };
})();
