"use strict";

const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const metric = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rSquared = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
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

async function get(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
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
        borderColor: "#9c5135", borderWidth: 2, borderDash: [5, 4], spanGaps: hour },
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
        tooltip: { callbacks: { title: (items) => at(items[0]?.parsed.x) } },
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
  const forecasts = new Map(snapshot.forecasts.map((row) => [row.station, row]));
  const observation = snapshot.observations.find((row) => row.station === station);
  const forecast = forecasts.get(station);
  $("observed").textContent = format(observation?.pm25);
  $("predicted").textContent = format(forecast?.predicted);
  $("observed-time").textContent = observation ? at(observation.source_datetime) : "Chờ dữ liệu";
  $("forecast-time").textContent = forecast ? `Giờ đích ${at(forecast.target_time)}` : "Chờ đủ dữ liệu";
  table($("stations-table"), snapshot.observations.map((row) => {
    const button = document.createElement("button");
    button.className = "station-link";
    button.textContent = row.station;
    button.addEventListener("click", () => { selector.value = row.station; void renderStation(); });
    const prediction = forecasts.get(row.station);
    return [button, format(row.pm25), format(prediction?.predicted), at(prediction?.target_time)];
  }), "Đang chờ dữ liệu quan trắc");
  for (const row of $("stations-table").rows) {
    row.classList.toggle("selected", Boolean(station) && row.cells[0].textContent === station);
  }
  if (!station) {
    $("error").textContent = "—";
    $("error-time").textContent = "Chờ quan trắc tại giờ đích";
    drawChart([]);
    return;
  }
  try {
    const { rows } = await get(`/api/v1/history/${encodeURIComponent(station)}`);
    if (id !== renderId) return;
    const matched = rows.findLast((row) => row.absolute_error !== null);
    $("error").textContent = format(matched?.absolute_error);
    $("error-time").textContent = matched ? `Giờ đối chiếu ${at(matched.target_time)}` : "Chờ quan trắc tại giờ đích";
    drawChart(rows);
  } catch {
    if (id !== renderId) return;
    $("error").textContent = "—";
    $("error-time").textContent = "Chưa tải được lịch sử";
    drawChart([]);
    $("chart-empty").textContent = "Chưa tải được lịch sử của trạm.";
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
      if (names.includes(previous)) selector.value = previous;
      selector.disabled = !names.length;
    }
    const live = state.consumer_connected && state.buffer_ready_stations > 0;
    const status = {
      connecting: "Đang kết nối", backfilling: "Đang bù dữ liệu", reconnecting: "Đang kết nối lại",
      live: state.model_loaded ? "Chờ đủ dữ liệu" : "Chưa nạp mô hình",
    };
    $("status").textContent = live ? "Đang nhận trực tiếp" : (status[state.consumer_state] ?? "Chờ kết nối");
    $("status").classList.toggle("live", live);
    $("source-time").textContent = state.source_datetime ? `Giờ nguồn ${at(state.source_datetime)} · UTC+8` : "Chờ dữ liệu quan trắc";
    await renderStation();
  } catch {
    $("status").textContent = "Mất kết nối Forecast API";
    $("status").classList.remove("live");
  } finally {
    refreshing = false;
  }
}

async function showModel() {
  try {
    const metadata = await get("/api/v1/model");
    const names = { baseline_lag_1: "Baseline lag 1", random_forest: "Random Forest", voting: "Voting", stacking: "Stacking" };
    $("model-caption").textContent = metadata.selected_model
      ? `Tập test · Đang dùng ${names[metadata.serving_model ?? metadata.selected_model]} · ${metadata.version}`
      : "Chưa có kết quả đánh giá.";
    table($("models-table"), Object.entries(metadata.test ?? {}).map(([name, result]) => [
      names[name], metric.format(result.overall.mae), metric.format(result.overall.rmse), rSquared.format(result.overall.r2),
    ]), "Chưa nạp mô hình");
  } catch {
    $("model-caption").textContent = "Không kết nối được Forecast API.";
  }
}

selector.addEventListener("change", () => void renderStation());
get("/auth/me").then(({ user }) => {
  if (user) {
    const account = $("account");
    account.hidden = false;
    account.title = user.display_name;
  }
}).catch(() => {});
void update();
void showModel();
setInterval(update, 5000);
