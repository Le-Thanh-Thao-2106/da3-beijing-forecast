const dashboardApi = location.pathname === "/guest" ? "/guest" : "/api/v1";
"use strict";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const hour = 3600000;
const time = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Shanghai", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit",
  minute: "2-digit", hourCycle: "h23",
});
const format = (value) => Number.isFinite(value) ? number.format(value) : "—";
const at = (value) => {
  if (value == null || !Number.isFinite(new Date(value).getTime())) return "—";
  const parts = Object.fromEntries(time.formatToParts(new Date(value)).map(({ type, value }) => [type, value]));
  return `${parts.hour}:${parts.minute} ${parts.day}/${parts.month}/${parts.year}`;
};
const splitDateTime = (value) => at(value).split(" ");
const levels = { low: "Thấp", mid: "Vừa phải", high: "Xấu", missing: "Thiếu số đo" };
const colors = { low: "#168875", mid: "#d59925", high: "#c55342", missing: "#85978e" };
const selector = $("station");
let snapshot;
let chart;
let refreshing = false;
let renderId = 0;
let historyLimit = 24;
let historyRows = [];
let historyResult;
let overviewResult;
let preferredStation;
let highlightedStation;
let focusStationHeading = false;
const map = window.mountBeijingMap(openStation);
let mapLayer = "observed";
let overviewChart;
let overviewKey;
let overviewRequest;

async function get(url, signal = AbortSignal.timeout(8000)) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (response.status === 401) throw new Error("Không tải được dữ liệu với phiên hiện tại.");
  if (response.status === 503) throw new Error("Dữ liệu dự báo tạm thời không khả dụng.");
  if (!response.ok) throw new Error("Không tải được dữ liệu dự báo.");
  return response.json();
}

function table(body, values, empty, columns = 4) {
  body.replaceChildren();
  if (!values.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = empty;
  }
  for (const valuesRow of values) {
    const row = body.insertRow();
    for (const value of valuesRow) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
    }
  }
}

function drawChart(rows) {
  const placeholder = $("chart-empty");
  placeholder.hidden = Boolean(rows.length && window.Chart);
  if (!rows.length) placeholder.textContent = "Biểu đồ sẽ xuất hiện khi có dữ liệu từ nguồn quan trắc.";
  else if (!window.Chart) placeholder.textContent = "Không tải được thư viện biểu đồ.";
  if (!window.Chart) return;
  const config = {
    datasets: [
      { label: "Quan trắc", data: rows.map((row) => ({ x: Date.parse(row.source_time), y: row.observed })),
        borderColor: "#176b59", borderWidth: 2, spanGaps: hour },
      { label: "Dự báo", data: rows.filter((row) => row.target_time).map((row) => ({ x: Date.parse(row.target_time), y: row.predicted })),
        borderColor: "#a45a24", borderWidth: 2, borderDash: [5, 4], spanGaps: hour },
    ],
  };
  if (chart) {
    chart.data = config;
    chart.update("none");
    return;
  }
  if (!rows.length) return;
  chart = new Chart($("chart"), {
    type: "line", data: config,
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      elements: { point: { radius: 0, hitRadius: 10 } },
      interaction: { mode: "nearest", axis: "x", intersect: false },
      plugins: {
        legend: { align: "start" },
        tooltip: { callbacks: {
          title: (items) => at(items[0]?.parsed.x),
          footer(items) {
            const timestamp = items[0]?.parsed.x;
            const match = historyRows.find(({ target_time }) => Date.parse(target_time) === timestamp);
            return Number.isFinite(match?.absolute_error) ? `Sai số tuyệt đối: ${format(match.absolute_error)} µg/m³` : "";
          },
        } },
      },
      scales: {
        y: { beginAtZero: true },
        x: {
          type: "linear",
          bounds: "data",
          afterBuildTicks(scale) {
            const slots = scale.width < 480 ? 3 : 6;
            const step = hour * Math.max(1, Math.ceil((scale.max - scale.min) / (hour * slots)));
            scale.ticks = [];
            for (let value = Math.ceil(scale.min / step) * step; value <= scale.max; value += step) {
              scale.ticks.push({ value });
            }
          },
          ticks: { maxTicksLimit: 8, maxRotation: 0, callback: splitDateTime, font: { size: 10 } },
          grid: { display: false },
        },
      },
    },
  });
}

async function renderStation() {
  if (!snapshot) return;
  const id = ++renderId;
  const station = selector.value;
  const observation = snapshot.observations.find((row) => row.station === station);
  const forecast = snapshot.forecasts.find((row) => row.station === station);
  $("stations-title").textContent = station ? `Trạm ${station}` : "Chi tiết trạm";
  const site = map.stationInfo(station);
  $("station-location").textContent = site
    ? `Quận ${site.district} · ${site.coordinates[1].toFixed(3)}°B, ${site.coordinates[0].toFixed(3)}°Đ · Giờ Bắc Kinh (UTC+8)`
    : "Quan trắc, dự báo trước 1 giờ và sai số tại giờ đích.";
  $("observed").textContent = format(observation?.pm25);
  $("predicted").textContent = format(forecast?.predicted);
  $("observed-time").textContent = observation ? at(observation.source_datetime) : "Chờ dữ liệu";
  $("forecast-time").textContent = forecast ? `Giờ đích ${at(forecast.target_time)}` : "Chờ đủ dữ liệu";
  if (!station) {
    $("error").textContent = "—";
    $("error-time").textContent = "Chờ quan trắc tại giờ đích";
    drawChart([]);
    return;
  }
  const key = JSON.stringify([station, historyLimit]);
  try {
    const { rows } = await get(`${dashboardApi}/history/${encodeURIComponent(station)}?limit=${historyLimit}`);
    if (id !== renderId) return;
    historyRows = rows;
    historyResult = { key, time: snapshot.status.source_datetime };
    $("station-retry").hidden = true;
    $("station-export").disabled = !rows.length;
    const compared = rows.filter((row) => Number.isFinite(row.absolute_error));
    const matched = compared.at(-1);
    $("error").textContent = format(matched?.absolute_error);
    $("error-time").textContent = matched ? `Giờ đối chiếu ${at(matched.target_time)}` : "Chờ quan trắc tại giờ đích";
    table($("matched-rows"), compared.slice(-6).reverse().map((row) => [
      at(row.target_time), format(row.actual_for_forecast), format(row.predicted), format(row.absolute_error),
    ]), "Chưa có dự báo đã đối chiếu trong khoảng thời gian này.");
    drawChart(rows);
  } catch {
    if (id !== renderId) return;
    $("station-retry").hidden = false;
    if (historyResult?.key === key && historyRows.length) {
      $("error-time").textContent = `Lịch sử tạm gián đoạn · Dữ liệu đã tải ở giờ nguồn ${at(historyResult.time)}`;
      return;
    }
    $("error").textContent = "—";
    $("error-time").textContent = "Chưa tải được lịch sử";
    historyRows = [];
    $("station-export").disabled = true;
    table($("matched-rows"), [], "Chưa tải được lịch sử của trạm.");
    drawChart([]);
    $("chart-empty").textContent = "Chưa tải được lịch sử của trạm.";
  }
}

function drawOverviewChart(rows, forecast, source) {
  const canvas = $("overview-chart");
  const status = $("overview-chart-status");
  const end = Date.parse(source);
  if (!window.Chart || !Number.isFinite(end)) {
    status.hidden = false;
    return;
  }
  const stamps = Array.from({ length: 25 }, (_, index) => end + (index - 23) * hour);
  const samples = new Map(rows.map((row) => [Date.parse(row.source_time), row.observed]));
  const data = stamps.map((timestamp, index) => index === 24
    ? (Date.parse(forecast?.target_time) === timestamp ? forecast.predicted : null)
    : samples.get(timestamp) ?? null);
  const hasValues = data.some(Number.isFinite);
  status.hidden = hasValues;
  canvas.hidden = !hasValues;
  if (!hasValues) return;
  const background = data.map((value) => colors[window.stationPmLevel(value)]);
  const hatch = document.createElement("canvas");
  hatch.width = hatch.height = 5;
  const pencil = hatch.getContext("2d");
  pencil.fillStyle = background.at(-1);
  pencil.fillRect(0, 0, 1, 5);
  pencil.fillStyle = "#fff";
  pencil.fillRect(1, 0, 4, 5);
  const border = background.map((color, index) => index === 24 ? color : "transparent");
  background[24] = canvas.getContext("2d").createPattern(hatch, "repeat");
  const config = { labels: stamps, datasets: [{
    data, backgroundColor: background, borderColor: border, borderWidth: 1, borderRadius: 2,
  }] };
  if (overviewChart) {
    overviewChart.data = config;
    overviewChart.update("none");
    return;
  }
  overviewChart = new Chart(canvas, {
    type: "bar", data: config,
    options: {
      responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: {
          title: ([item]) => at(item.chart.data.labels[item.dataIndex]),
          label: ({ dataIndex, raw }) => `${dataIndex === 24 ? "Dự báo" : "Quan trắc"} · ${format(raw)} µg/m³ · ${levels[window.stationPmLevel(raw)]}`,
        } },
      },
      scales: {
        y: { beginAtZero: true, ticks: { maxTicksLimit: 4, font: { size: 10 } } },
        x: {
          grid: { display: false },
          ticks: { maxTicksLimit: 5, maxRotation: 0, font: { size: 9 },
            callback(value) { return splitDateTime(this.getLabelForValue(value)); },
          },
        },
      },
    },
  });
}

function updateOverview() {
  const observations = new Map((snapshot?.observations ?? []).map((row) => [row.station, row]));
  const forecasts = new Map((snapshot?.forecasts ?? []).map((row) => [row.station, row]));
  const names = [...new Set([...map.stationNames(), ...observations.keys(), ...forecasts.keys()])].sort();
  const known = [...observations.values()].filter((row) => Number.isFinite(row.pm25));
  const highest = known.reduce((best, row) => !best || row.pm25 > best.pm25 ? row : best, null);
  if (!highlightedStation && highest) highlightedStation = highest.station;
  if (highlightedStation) map.select(highlightedStation);
  $("station-count").textContent = `${known.length}/${names.length || 12}`;
  $("average").textContent = format(known.length
    ? known.reduce((total, row) => total + row.pm25, 0) / known.length : null);
  $("highest").textContent = highest?.station ?? "—";
  $("highest-value").textContent = highest ? `${format(highest.pm25)} µg/m³` : "";
  const selectedLayer = names.map((station) => ({
    station, pm25: (mapLayer === "forecast" ? forecasts.get(station)?.predicted : observations.get(station)?.pm25) ?? null,
  }));
  map.update(selectedLayer);
  $("station-list-mode").textContent = mapLayer === "forecast" ? "Dự báo +1 giờ · µg/m³" : "Quan trắc · µg/m³";
  const list = $("rank-list");
  if (!selectedLayer.length) return;
  list.querySelector(".rank-empty")?.remove();
  const existing = new Map([...list.children].map((row) => [row.dataset.station, row]));
  const focusStation = list.contains(document.activeElement) ? document.activeElement.dataset.station : null;
  const ordered = selectedLayer.map((row, index) => {
    const site = map.stationInfo(row.station);
    let button = existing.get(row.station);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "rank-row";
      button.dataset.station = row.station;
      for (const className of ["rank-index", "rank-station", "rank-reading"]) {
        const span = document.createElement("span");
        span.className = className;
        button.append(span);
      }
      button.children[1].append(document.createElement("span"), document.createElement("small"));
      button.addEventListener("click", () => selectOverviewStation(row.station));
    }
    const [position, name, value] = button.children;
    position.textContent = site?.number ?? index + 1;
    position.className = `rank-index level ${window.stationPmLevel(row.pm25)}`;
    name.firstChild.textContent = row.station;
    name.lastChild.textContent = site?.district ?? "";
    value.textContent = format(row.pm25);
    button.classList.toggle("is-selected", row.station === highlightedStation);
    button.setAttribute("aria-pressed", String(row.station === highlightedStation));
    return button;
  });
  if (ordered.some((row, index) => row !== list.children[index]) || ordered.length !== list.children.length) {
    list.replaceChildren(...ordered);
    if (focusStation) ordered.find((item) => item.dataset.station === focusStation)?.focus({ preventScroll: true });
  }
}

async function renderOverviewStation() {
  const station = highlightedStation;
  const site = map.stationInfo(station);
  $("overview-station-location").textContent = site
    ? `${station} · Quận ${site.district} · ${site.coordinates[1].toFixed(3)}°B, ${site.coordinates[0].toFixed(3)}°Đ`
    : station ?? "Chọn một trạm để xem chi tiết";
  $("overview-detail").disabled = !station;
  const observation = snapshot?.observations.find((row) => row.station === station);
  const forecast = snapshot?.forecasts.find((row) => row.station === station);
  const items = [["observed", observation?.pm25, observation?.source_datetime], ["predicted", forecast?.predicted, forecast?.target_time]];
  for (const [id, value, date] of items) {
    const level = window.stationPmLevel(value);
    $(`overview-${id}`).textContent = Number.isFinite(value) ? `${format(value)} µg/m³` : "—";
    const badge = $(`overview-${id}-level`);
    badge.className = `overview-level ${level}`;
    badge.textContent = levels[level];
    const timeLabel = $(`overview-${id}-time`);
    timeLabel.textContent = date ? at(date) : "Chờ dữ liệu";
    if (date) timeLabel.dateTime = date;
    else timeLabel.removeAttribute("datetime");
  }
  const state = snapshot?.status;
  if (!station || !state?.source_datetime) {
    overviewRequest?.abort();
    overviewRequest = null;
    overviewKey = undefined;
    $("overview-chart").hidden = true;
    $("overview-chart-status").textContent = "Chờ dữ liệu quan trắc.";
    $("overview-chart-status").hidden = false;
    return;
  }
  const key = JSON.stringify([station, state.source_session_id, state.last_sequence, state.source_datetime]);
  if (key === overviewKey) return;
  overviewKey = key;
  overviewRequest?.abort();
  const request = new AbortController();
  overviewRequest = request;
  const status = $("overview-chart-status");
  status.textContent = "Đang tải diễn biến theo giờ…";
  status.hidden = false;
  if (overviewResult?.station !== station) $("overview-chart").hidden = true;
  try {
    const { rows } = await get(`${dashboardApi}/history/${encodeURIComponent(station)}?limit=24`,
      AbortSignal.any([request.signal, AbortSignal.timeout(8000)]));
    if (request !== overviewRequest) return;
    status.textContent = "Chưa có số đo trong khoảng này.";
    overviewResult = { station, time: state.source_datetime };
    $("overview-history-retry").hidden = true;
    drawOverviewChart(rows, forecast, state.source_datetime);
  } catch {
    if (request !== overviewRequest) return;
    overviewKey = undefined;
    status.textContent = overviewResult?.station === station && !$("overview-chart").hidden
      ? `Lịch sử tạm gián đoạn · Dữ liệu đã tải ở giờ nguồn ${at(overviewResult.time)}`
      : "Chưa tải được diễn biến theo giờ.";
    $("overview-history-retry").hidden = false;
  }
}

function selectOverviewStation(station) {
  highlightedStation = station;
  updateOverview();
  void renderOverviewStation();
}

async function update() {
  if (refreshing) return;
  refreshing = true;
  try {
    snapshot = await get(dashboardApi + "/dashboard");
    const state = snapshot.status;
    const names = snapshot.observations.map((row) => row.station);
    if (names.join("|") !== [...selector.options].map((option) => option.value).join("|")) {
      const previous = selector.value;
      selector.replaceChildren(...(names.length ? names.map((name) => new Option(name, name)) : [new Option("Đang tải các trạm…", "")]));
      if (names.includes(preferredStation)) selector.value = preferredStation;
      else if (names.includes(previous)) selector.value = previous;
      selector.disabled = !names.length;
    }
    const live = state.consumer_connected;
    const status = {
      connecting: "Đang kết nối", backfilling: "Đang bù dữ liệu", reconnecting: "Đang kết nối lại",
      live: state.model_loaded ? "Chờ đủ dữ liệu" : "Chưa nạp mô hình",
    };
    $("status").textContent = live ? "Đang nhận trực tiếp" : (status[state.consumer_state] ?? "Chờ kết nối");
    $("status").classList.toggle("live", live);
    $("dashboard-retry").hidden = true;
    $("source-time").textContent = state.source_datetime ? `Giờ nguồn ${at(state.source_datetime)} · UTC+8` : "Chờ dữ liệu quan trắc";
    updateOverview();
    if ($("stations-view").hidden) void renderOverviewStation();
    else await renderStation();
  } catch {
    $("status").textContent = "Dữ liệu dự báo tạm gián đoạn";
    $("status").classList.remove("live");
    $("source-time").textContent = snapshot?.status.source_datetime
      ? `Đang hiển thị dữ liệu đã tải ở giờ nguồn ${at(snapshot.status.source_datetime)} · UTC+8`
      : "Chưa tải được dữ liệu quan trắc";
    $("dashboard-retry").hidden = false;
  } finally {
    refreshing = false;
  }
}

function openStation(name) {
  preferredStation = name;
  historyRows = [];
  $("station-export").disabled = true;
  if ([...selector.options].some((option) => option.value === name)) selector.value = name;
  focusStationHeading = true;
  if (location.hash === "#cac-tram") showRoute();
  else location.hash = "cac-tram";
}

function showRoute() {
  if (location.hash === "#main") return;
  if (location.hash === "#evaluation") {
    location.replace("/nghien-cuu#mo-hinh");
    return;
  }
  const showStations = ["#cac-tram", "#stations"].includes(location.hash);
  $("stations-view").hidden = !showStations;
  $("overview-view").hidden = showStations;
  for (const link of document.querySelectorAll(".workspace-nav a")) {
    if (link.dataset.page === (showStations ? "stations" : "overview")) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (showStations) {
    chart?.resize();
    void renderStation();
    if (focusStationHeading) {
      $("stations-title").setAttribute("tabindex", "-1");
      $("stations-title").focus({ preventScroll: true });
      focusStationHeading = false;
    }
  } else {
    ++renderId;
    overviewChart?.resize();
    void renderOverviewStation();
  }
}

const rangeButtons = $("history-range").querySelectorAll("button");
for (const button of rangeButtons) {
  button.addEventListener("click", () => {
    historyLimit = Number(button.dataset.limit);
    $("station-export").disabled = true;
    for (const item of rangeButtons) item.setAttribute("aria-pressed", String(item === button));
    void renderStation();
  });
}

$("station-export").addEventListener("click", () => {
  const headers = ["source_time", "observed", "target_time", "predicted", "actual_for_forecast", "absolute_error"];
  const records = historyRows.map((row) => headers.map((field) => row[field] ?? "").join(","));
  const file = new Blob([[headers.join(","), ...records].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const href = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = href;
  link.download = `da3-${selector.value}-${historyLimit}h.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
});

$("beijing-map").addEventListener("station-selected", (event) => selectOverviewStation(event.detail));
$("overview-detail").addEventListener("click", () => {
  if (highlightedStation) openStation(highlightedStation);
});
for (const [id, layer] of [["map-observed", "observed"], ["map-forecast", "forecast"]]) {
  $(id).addEventListener("click", () => {
    mapLayer = layer;
    $("map-observed").setAttribute("aria-pressed", String(layer === "observed"));
    $("map-forecast").setAttribute("aria-pressed", String(layer === "forecast"));
    updateOverview();
  });
}
selector.addEventListener("change", () => {
  preferredStation = selector.value;
  historyRows = [];
  $("station-export").disabled = true;
  void renderStation();
});
window.addEventListener("hashchange", showRoute);
void map.ready.then(() => {
  updateOverview();
  if ($("stations-view").hidden) void renderOverviewStation();
  else void renderStation();
});
$("dashboard-retry").addEventListener("click", update);
$("station-retry").addEventListener("click", renderStation);
$("overview-history-retry").addEventListener("click", renderOverviewStation);
showRoute();
void update();
setInterval(update, 5000);
