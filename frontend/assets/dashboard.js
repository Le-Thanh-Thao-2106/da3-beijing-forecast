"use strict";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const hour = 3600000;
const time = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Shanghai", day: "2-digit", month: "2-digit", hour: "2-digit",
  minute: "2-digit", hourCycle: "h23",
});
const format = (value) => Number.isFinite(value) ? number.format(value) : "—";
const at = (value) => value ? time.format(new Date(value)) : "—";
const selector = $("station");
let snapshot;
let chart;
let refreshing = false;
let renderId = 0;
let historyLimit = 24;
let historyRows = [];
let preferredStation;
let highlightedStation;
let focusStationHeading = false;
const map = window.mountBeijingMap(openStation);

async function get(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (response.status === 401) location.reload();
  if (!response.ok) throw new Error(response.statusText);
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
            const step = hour * Math.max(1, Math.ceil((scale.max - scale.min) / (hour * 6)));
            scale.ticks = [];
            for (let value = Math.ceil(scale.min / step) * step; value <= scale.max; value += step) {
              scale.ticks.push({ value });
            }
          },
          ticks: { maxTicksLimit: 8, maxRotation: 0, callback: at },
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
  try {
    const { rows } = await get(`/api/v1/history/${encodeURIComponent(station)}?limit=${historyLimit}`);
    if (id !== renderId) return;
    historyRows = rows;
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
    $("error").textContent = "—";
    $("error-time").textContent = "Chưa tải được lịch sử";
    historyRows = [];
    $("station-export").disabled = true;
    table($("matched-rows"), [], "Chưa tải được lịch sử của trạm.");
    drawChart([]);
    $("chart-empty").textContent = "Chưa tải được lịch sử của trạm.";
  }
}

function updateOverview(observations) {
  const known = observations.filter((row) => Number.isFinite(row.pm25));
  const ranked = [...observations].sort((a, b) =>
    (b.pm25 ?? -Infinity) - (a.pm25 ?? -Infinity) || a.station.localeCompare(b.station));
  const highest = ranked.find((row) => Number.isFinite(row.pm25));
  $("station-count").textContent = `${known.length}/12`;
  $("average").textContent = format(known.length
    ? known.reduce((total, row) => total + row.pm25, 0) / known.length : null);
  $("highest").textContent = highest?.station ?? "—";
  $("highest-value").textContent = highest ? `${format(highest.pm25)} µg/m³` : "";
  const list = $("rank-list");
  if (!ranked.length) return;
  list.querySelector(".rank-empty")?.remove();
  const existing = new Map([...list.children].map((row) => [row.dataset.station, row]));
  const focusStation = list.contains(document.activeElement) ? document.activeElement.dataset.station : null;
  const ordered = ranked.map((row, index) => {
    let button = existing.get(row.station);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "rank-row";
      button.dataset.station = row.station;
      for (const className of ["rank-index", "level", "rank-station", "rank-reading"]) {
        const span = document.createElement("span");
        span.className = className;
        button.append(span);
      }
      button.addEventListener("click", () => openStation(row.station));
    }
    const [position, dot, name, value] = button.children;
    position.textContent = String(index + 1);
    dot.className = `level ${window.stationPmLevel(row.pm25)}`;
    name.textContent = row.station;
    value.textContent = format(row.pm25);
    button.classList.toggle("is-selected", row.station === highlightedStation);
    return button;
  });
  if (ordered.some((row, index) => row !== list.children[index]) || ordered.length !== list.children.length) {
    list.replaceChildren(...ordered);
    if (focusStation) ordered.find((item) => item.dataset.station === focusStation)?.focus({ preventScroll: true });
  }
}

async function update() {
  if (refreshing) return;
  refreshing = true;
  try {
    snapshot = await get("/api/v1/dashboard");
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
    $("source-time").textContent = state.source_datetime ? `Giờ nguồn ${at(state.source_datetime)} · UTC+8` : "Chờ dữ liệu quan trắc";
    map.update(snapshot.observations);
    if (!highlightedStation) {
      highlightedStation = snapshot.observations.filter((row) => Number.isFinite(row.pm25))
        .reduce((best, row) => !best || row.pm25 > best.pm25 ? row : best, null)?.station;
      if (highlightedStation) map.select(highlightedStation);
    }
    updateOverview(snapshot.observations);
    if (!$("stations-view").hidden) await renderStation();
  } catch {
    $("status").textContent = "Mất kết nối Forecast API";
    $("status").classList.remove("live");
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

$("beijing-map").addEventListener("station-selected", (event) => {
  highlightedStation = event.detail;
  if (snapshot) updateOverview(snapshot.observations);
});
selector.addEventListener("change", () => {
  preferredStation = selector.value;
  historyRows = [];
  $("station-export").disabled = true;
  void renderStation();
});
window.addEventListener("hashchange", showRoute);
showRoute();
void update();
setInterval(update, 5000);
