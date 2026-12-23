(() => {
  if (location.pathname.split("/")[1] === "guest") return;
  const clickActions = [
    ["#station-export, #export:not([href='#'])", "download_csv"],
    ["#history-range button", "history_range"],
    ["#play", "replay_play"],
    ["#jump", "replay_jump"],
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
})();
