/* =========================================================
   charts.js - إعدادات موحدة للرسوم البيانية Chart.js
   ========================================================= */
(function (global) {
  "use strict";

  Chart.defaults.color = "#9AA0AC";
  Chart.defaults.font.family = "'IBM Plex Sans Arabic','Cairo',sans-serif";
  Chart.defaults.font.size = 11;

  const PALETTE = ["#5B6CFF", "#18C98D", "#FF8A00", "#FF4B57", "#8B5CF6", "#3AA0FF", "#FFD166", "#06D6A0", "#EF476F", "#118AB2"];

  function donut(ctx, labels, data) {
    return new Chart(ctx, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{ data, backgroundColor: PALETTE, borderColor: "#1A1D25", borderWidth: 3, hoverOffset: 8 }],
      },
      options: {
        cutout: "68%",
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 10, padding: 12 } },
        },
        maintainAspectRatio: false,
      },
    });
  }

  function bar(ctx, labels, data, color) {
    return new Chart(ctx, {
      type: "bar",
      data: {
        labels,
        datasets: [{ data, backgroundColor: color || "#5B6CFF", borderRadius: 8, maxBarThickness: 28 }],
      },
      options: {
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { color: "#6A7080" } },
          y: { grid: { color: "rgba(255,255,255,.05)" }, ticks: { color: "#6A7080" } },
        },
        maintainAspectRatio: false,
      },
    });
  }

  function line(ctx, labels, data, color) {
    return new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            data,
            borderColor: color || "#18C98D",
            backgroundColor: (color || "#18C98D") + "22",
            fill: true,
            tension: 0.4,
            pointRadius: 0,
            borderWidth: 2.5,
          },
        ],
      },
      options: {
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { color: "#6A7080", maxTicksLimit: 6 } },
          y: { grid: { color: "rgba(255,255,255,.05)" }, ticks: { color: "#6A7080" } },
        },
        maintainAspectRatio: false,
      },
    });
  }

  function pie(ctx, labels, data) {
    return new Chart(ctx, {
      type: "pie",
      data: { labels, datasets: [{ data, backgroundColor: PALETTE, borderColor: "#1A1D25", borderWidth: 3 }] },
      options: { plugins: { legend: { position: "bottom", labels: { boxWidth: 10, padding: 12 } } }, maintainAspectRatio: false },
    });
  }

  global.AppCharts = { donut, bar, line, pie, PALETTE };
})(window);
