"use strict";

const $ = (id) => document.getElementById(id);
const guestResearch = location.pathname.startsWith("/guest/");
const api = guestResearch ? "/guest/data/research" : "/api/v1/research";
const hour = 3600000;
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fraction = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const modelLabels = {
  baseline_lag_1: "Baseline lag 1", persistence: "Giữ nguyên PM2.5 hiện tại",
  random_forest: "Random Forest", extra_trees: "Extra Trees",
  hist_gradient_boosting: "HistGradientBoosting", voting: "Voting", stacking: "Stacking",
};
const featureLabels = {
  pm25: "PM2.5 đầu vào (µg/m³)", pm25_lag_1: "PM2.5 trước 1 giờ (µg/m³)",
  pm25_lag_24: "PM2.5 trước 24 giờ (µg/m³)", pm25_roll_mean_3: "Trung bình 3 giờ trước (µg/m³)",
  pm25_roll_mean_24: "Trung bình 24 giờ trước (µg/m³)", temperature: "Nhiệt độ (°C)",
  pressure: "Áp suất (hPa)", rain: "Mưa (mm)", wind_speed: "Tốc độ gió (m/s)",
};
const format = (value) => Number.isFinite(value) ? number.format(value) : "—";
// Treat the naive Beijing clock as an arithmetic timeline. Formatting never uses the browser timezone.
const timestamp = (clock) => Date.parse(clock + "Z");
const clock = (milliseconds) => new Date(milliseconds).toISOString().slice(0, 19);
const displayDate = (value) => value.slice(0, 10).split("-").reverse().join("/");
const display = (value) => value ? `${value.slice(11, 16)} ${displayDate(value)}` : "—";
const timeline = $("timeline");
let research, chart, bounds, range, replayRequest, timer;
let activeView = "replay";
let liveMetricsRequest = 0;
const views = { replay: "phat-lai", peaks: "phat-hien-dinh", models: "mo-hinh" };
const headings = { replay: "Phát lại đợt PM2.5", peaks: "Phát hiện đỉnh PM2.5", models: "Đánh giá mô hình" };

async function get(path, signal) {
  const response = await fetch(path, { cache: "no-store", signal: signal ?? AbortSignal.timeout(10000) });
  if (!response.ok) {
    if (response.status === 401) {
      if (!guestResearch) location.reload();
      throw new Error("Phiên đăng nhập đã hết hạn.");
    }
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : "Chưa lấy được dữ liệu nghiên cứu.");
  }
  return response.json();
}

function setStatus(text = "") {
  $("study-status").textContent = text;
}

function populateTable(target, rows, empty, columns) {
  target.replaceChildren();
  for (const entries of rows) {
    const row = target.insertRow();
    for (const value of entries) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    }
  }
  if (!rows.length) {
    const cell = target.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = empty;
  }
}

function facts(target, pairs) {
  target.replaceChildren();
  for (const [label, value] of pairs) {
    const group = document.createElement("div");
    const title = document.createElement("dt");
    const detail = document.createElement("dd");
    title.textContent = label;
    detail.textContent = value;
    group.append(title, detail);
    target.append(group);
  }
}

function selectView(view) {
  pause();
  activeView = view;
  $("study-title").textContent = headings[view];
  for (const button of document.querySelectorAll("[data-view]")) {
    const active = button.dataset.view === view;
    button.setAttribute("aria-pressed", active);
    $(button.dataset.view).hidden = !active;
  }
  for (const link of document.querySelectorAll(".workspace-nav a")) {
    const active = link.dataset.page === (view === "replay" ? "replay" : "models");
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (view === "replay") chart?.resize();
  setStatus();
}

function setRoute() {
  const hash = location.hash.slice(1);
  if (hash === "main") return;
  const view = Object.keys(views).find((key) => views[key] === hash) ?? "replay";
  selectView(view);
  if (research && view === "peaks") void showPeaks();
  if (research && view === "models" && !$("model-realtime-body").hidden) void showRealtime();
}

function drawReplay(data) {
  if (!window.Chart) return;
  const end = timestamp(data.cutoff) + hour;
  const ticks = Array.from({ length: 25 }, (_, i) => clock(end - hour * (24 - i)));
  const forecasts = new Map(data.forecasts.map((row) => [row.target_time, row.prediction]));
  const datasets = [
    { label: "Quan trắc", data: ticks.map((key) => data.observations[key] ?? null),
      borderColor: "#176b59", pointRadius: ticks.map((key) => key === data.cutoff ? 5 : 1) },
    { label: "Dự báo Stacking", data: ticks.map((key) => forecasts.get(key) ?? null),
      borderColor: "#a45a24", borderDash: [5, 4], pointRadius: ticks.map((_, i) => i === 24 ? 5 : 1) },
  ];
  const next = { labels: ticks, datasets };
  if (chart) {
    chart.data = next;
    chart.update("none");
    return;
  }
  chart = new Chart($("replay-chart"), {
    type: "line", data: next,
    options: { responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: { tooltip: { callbacks: { title: ([item]) => display(item.label) } } },
      scales: { x: { ticks: { maxTicksLimit: 6, maxRotation: 0, font: { size: 10 },
        callback(value) { return display(this.getLabelForValue(value)).split(" "); },
      } },
        y: { beginAtZero: true, title: { display: true, text: "PM2.5 (µg/m³)" } } },
    },
  });
}

function showEvidence(details) {
  facts($("replay-features"), Object.entries(details?.features ?? {}).map(([name, value]) => [featureLabels[name], format(value)]));
  facts($("component-predictions"), details ? [
    ...Object.entries(details.components).map(([name, value]) => [modelLabels[name], `${format(value)} µg/m³`]),
    ["Voting", `${format(details.voting)} µg/m³`], ["Stacking", `${format(details.stacking)} µg/m³`],
  ] : []);
  const weights = research.voting_weights.map((weight) => format(weight * 100) + "%").join(" / ");
  const ridge = research.stacking_weights.map((weight) => fraction.format(weight)).join(" / ");
  $("ensemble-formula").textContent = details
    ? `Trọng số Voting theo thứ tự trên là ${weights}. Hệ số Ridge là ${ridge}, với hệ số chặn ${fraction.format(research.stacking_intercept)}. Dự báo âm được đặt về 0.`
    : "Giờ này thiếu đầu vào hợp lệ để tạo dự báo.";
  if (!details) facts($("replay-features"), [["Dữ liệu đầu vào", "Chưa đủ dữ liệu"]]);
}

function configureRange(center) {
  const start = Math.max(bounds.first, center - 12 * hour);
  const end = Math.min(bounds.last, center + 12 * hour);
  range = { start, end };
  timeline.max = String((end - start) / hour);
  timeline.value = String((center - start) / hour);
}

function renderReplay(data, recenter) {
  bounds = { first: timestamp(data.first), last: timestamp(data.last) };
  const current = timestamp(data.cutoff);
  if (!range || recenter) configureRange(current);
  timeline.value = String((current - range.start) / hour);
  $("replay-date").min = data.first.slice(0, 16);
  $("replay-date").max = data.last.slice(0, 16);
  $("replay-date").value = data.cutoff.slice(0, 16);
  $("current-hour").textContent = display(data.cutoff);
  $("replay-heading").textContent = `Diễn biến tại ${data.station}`;
  $("export").href = `${api}/export/${encodeURIComponent(data.station)}`;
  $("previous").disabled = current <= bounds.first;
  $("next").disabled = current >= bounds.last;
  $("play").disabled = current >= bounds.last && !timer;
  if (current >= bounds.last) pause();
  const issued = data.forecasts.find((item) => item.origin === data.cutoff);
  const matched = data.forecasts.findLast((item) => item.absolute_error !== null);
  $("replay-observed").textContent = format(data.observations[data.cutoff]);
  $("replay-observed-time").textContent = display(data.cutoff);
  $("replay-predicted").textContent = format(issued?.prediction);
  $("replay-target-time").textContent = issued ? `Giờ đích ${display(issued.target_time)} · Chờ quan trắc` : "Giờ này chưa có dự báo";
  $("replay-error").textContent = format(matched?.absolute_error);
  $("replay-error-time").textContent = matched
    ? `${display(matched.target_time)} · Thực ${format(matched.actual)} · Dự báo ${format(matched.prediction)}`
    : "Chờ số đo thực";
  showEvidence(data.explanation);
  drawReplay(data);
}

async function loadReplay(value, recenter = false) {
  replayRequest?.abort();
  const controller = new AbortController();
  replayRequest = controller;
  const station = $("replay-station").value;
  const params = value ? "?" + new URLSearchParams({ cutoff: value }) : "";
  try {
    const data = await get(`${api}/replay/${encodeURIComponent(station)}${params}`,
      AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
    if (controller !== replayRequest) return;
    renderReplay(data, recenter);
    setStatus();
  } catch (error) {
    if (controller === replayRequest) {
      pause();
      setStatus(error.message);
    }
  } finally {
    if (controller === replayRequest) replayRequest = null;
  }
}

function step(direction) {
  if (!bounds || !$("replay-date").value) return;
  const requested = Math.min(bounds.last, Math.max(bounds.first,
    timestamp($("replay-date").value) + direction * hour));
  void loadReplay(clock(requested), requested < range.start || requested > range.end);
}

function pause() {
  if (timer) clearInterval(timer);
  timer = null;
  $("play").textContent = "Phát";
}

async function showPeaks() {
  try {
    const filter = $("peak-station").value;
    const query = new URLSearchParams({ threshold: $("threshold").value });
    if (filter) query.set("station", filter);
    const report = await get(`${api}/peaks?${query}`);
    $("peak-caption").textContent = `${format(report.hot_hours)} giờ có quan trắc ≥ ${format(report.threshold)} µg/m³ trên ${format(report.total)} mẫu test.`;
    populateTable($("peak-table"), Object.entries(report.models).map(([name, result]) =>
      [modelLabels[name], format(result.correct), format(result.missed), format(result.false_alarm)]), "", 4);
    populateTable($("peak-cases"), report.cases.map((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Mở trong phát lại";
      button.addEventListener("click", () => {
        history.pushState(null, "", "#phat-lai");
        selectView("replay");
        $("replay-station").value = item.station;
        void loadReplay(item.origin, true);
        $("replay-station").focus();
      });
      return [item.station, display(item.target_time), format(item.actual), format(item.stacking), button];
    }), "Không có giờ bỏ sót ở ngưỡng và trạm này.", 5);
    setStatus();
  } catch (error) {
    setStatus(error.message);
  }
}

function showMetrics() {
  const station = $("model-station").value;
  const sample = (model) => station ? research.test[model].stations[station] : research.test[model].overall;
  const row = (model, label = modelLabels[model]) => {
    const result = sample(model);
    return [label, format(result.count), decimal.format(result.mae), decimal.format(result.rmse), fraction.format(result.r2)];
  };
  const names = Object.keys(research.test).filter((name) => name !== "rf_without_weather");
  const max = Math.max(...names.map((name) => sample(name).rmse));
  populateTable($("benchmark-table"), names.map((name) => row(name)), "", 5);
  $("model-bars").replaceChildren(...names.map((name) => {
    const item = document.createElement("div");
    const label = document.createElement("div");
    label.className = "model-bar-label";
    const model = document.createElement("span");
    model.textContent = modelLabels[name];
    const value = document.createElement("strong");
    value.textContent = decimal.format(sample(name).rmse);
    label.append(model, value);
    const track = document.createElement("div");
    track.className = "model-bar-track";
    const bar = document.createElement("span");
    bar.className = "model-bar-fill";
    bar.classList.toggle("is-serving", name === research.serving_model);
    bar.style.width = `${max ? sample(name).rmse / max * 100 : 0}%`;
    track.append(bar);
    item.append(label, track);
    return item;
  }));
  if (research.serving_model) {
    const serving = names.indexOf(research.serving_model);
    if (serving >= 0) $("benchmark-table").rows[serving].classList.add("selected");
  }
  populateTable($("ablation-table"), [row("random_forest", "Random Forest có khí tượng"),
    row("rf_without_weather", "Random Forest bỏ khí tượng")], "", 5);
  const difference = sample("rf_without_weather").rmse - sample("random_forest").rmse;
  const direction = difference >= 0 ? "cao hơn" : "thấp hơn";
  $("ablation-summary").textContent = Math.abs(difference) < 0.005
    ? "RMSE của hai phiên bản xấp xỉ nhau trên các mẫu đã chọn."
    : `Khi bỏ nhóm khí tượng, RMSE ${direction} ${decimal.format(Math.abs(difference))} µg/m³ trên các mẫu đã chọn.`;
}

async function showRealtime() {
  const request = ++liveMetricsRequest;
  const station = $("realtime-station").value;
  if (!station) return;
  $("realtime-caption").textContent = "Đang tải các dự báo đã đối chiếu.";
  try {
    const payload = await get(`${guestResearch ? "/guest" : "/api/v1"}/history/${encodeURIComponent(station)}?limit=168`);
    if (request !== liveMetricsRequest) return;
    const errors = payload.rows.map((row) => row.absolute_error).filter(Number.isFinite);
    const count = errors.length;
    const mae = count ? errors.reduce((total, error) => total + error, 0) / count : null;
    const rmse = count ? Math.sqrt(errors.reduce((total, error) => total + error ** 2, 0) / count) : null;
    populateTable($("realtime-table"), [[station, format(count), format(mae), format(rmse)]], "", 4);
    $("realtime-caption").textContent = count
      ? "Tính từ các dự báo đã có quan trắc tại giờ đích, tối đa 168 mốc gần nhất của phiên đang phát."
      : "Chưa có cặp dự báo và quan trắc đã khớp trong phiên đang phát.";
  } catch (error) {
    if (request !== liveMetricsRequest) return;
    populateTable($("realtime-table"), [], error.message, 4);
    $("realtime-caption").textContent = "Chưa có kết quả từ luồng realtime.";
  }
}

async function initialize() {
  try {
    research = await get(api);
    $("study-dates").textContent = `Tập kiểm thử ${research.test_period.map(displayDate).join(" đến ")} · ${format(research.test_samples)} mẫu · Giờ Bắc Kinh (UTC+8)`;
    for (const id of ["replay-station", "peak-station", "model-station", "realtime-station"]) {
      const select = $(id);
      if (id === "peak-station" || id === "model-station") select.append(new Option("Tất cả trạm", ""));
      for (const station of research.stations) select.append(new Option(station, station));
    }
    const defaultStation = research.stations.includes("Dongsi") ? "Dongsi" : research.stations[0];
    $("replay-station").value = defaultStation;
    $("realtime-station").value = defaultStation;
    showMetrics();
    void get(guestResearch ? "/guest/data/model" : "/api/v1/model").then((meta) => {
      research.serving_model = meta.serving_model;
      showMetrics();
    }).catch(() => {});
    setRoute();
    if (activeView === "replay") await loadReplay(null, true);
  } catch (error) {
    setStatus(error.message);
  }
}

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => {
    location.hash = views[button.dataset.view];
  });
}
window.addEventListener("hashchange", () => {
  setRoute();
  if (research && activeView === "replay" && !bounds) void loadReplay(null, true);
});
$("replay-station").addEventListener("change", () => { pause(); void loadReplay(null, true); });
$("jump").addEventListener("click", () => {
  pause();
  if ($("replay-date").value && $("replay-date").reportValidity()) void loadReplay($("replay-date").value, true);
});
timeline.addEventListener("input", () => {
  pause();
  if (range) void loadReplay(clock(range.start + Number(timeline.value) * hour));
});
$("previous").addEventListener("click", () => { pause(); step(-1); });
$("next").addEventListener("click", () => { pause(); step(1); });
$("play").addEventListener("click", () => {
  if (timer) return pause();
  $("play").textContent = "Tạm dừng";
  timer = setInterval(() => { if (!replayRequest) step(1); }, 1200);
});
$("peak-form").addEventListener("submit", (event) => { event.preventDefault(); void showPeaks(); });
$("model-station").addEventListener("change", () => { if (research) showMetrics(); });
for (const button of [$("model-test"), $("model-realtime")]) {
  button.addEventListener("click", () => {
    const realtime = button.id === "model-realtime";
    $("model-test").setAttribute("aria-pressed", String(!realtime));
    $("model-realtime").setAttribute("aria-pressed", String(realtime));
    $("model-test-body").hidden = realtime;
    $("model-realtime-body").hidden = !realtime;
    if (realtime && research) void showRealtime();
  });
}
$("realtime-station").addEventListener("change", () => void showRealtime());
$("refresh-realtime").addEventListener("click", () => void showRealtime());
setRoute();
void initialize();
