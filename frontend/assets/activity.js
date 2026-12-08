(() => {
  const routes = {
    "/dashboard": { default: "overview", "#cac-tram": "stations" },
    "/nghien-cuu": { default: "replay", "#phat-hien-dinh": "peaks", "#mo-hinh": "models" },
    "/tai-khoan": { default: "profile" },
    "/tac-gia": { default: "guide" },
  };
  const clickActions = [
    ["#station-export, #export:not([href='#'])", "download_csv"],
    ["#map-observed, #map-forecast", "map_layer"],
    ["#history-range button", "history_range"],
    ["#play", "replay_play"],
    ["#jump", "replay_jump"],
    ["#previous, #next", "replay_step"],
    ["#model-test, #model-realtime", "model_filter"],
  ];

  function record(action) {
    void fetch("/api/v1/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
      keepalive: true,
    }).catch(() => {});
  }

  let currentPage;
  function recordPage() {
    const route = routes[location.pathname];
    const page = route?.[location.hash] || route?.default;
    if (page && page !== currentPage) record(page);
    currentPage = page;
  }

  window.addEventListener("hashchange", recordPage);
  document.addEventListener("click", event => {
    const control = event.target.closest("button, a");
    if (!control || control.disabled) return;
    const action = clickActions.find(([selector]) => control.matches(selector));
    if (action) record(action[1]);
  });
  document.addEventListener("change", event => {
    if (event.target.matches("#station, #replay-station")) record("select_station");
  });
  document.addEventListener("submit", event => {
    if (event.target.id === "peak-form") record("evaluate_peaks");
  });
  recordPage();
})();
