"use strict";

async function exchange() {
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname);
  if (!params.has("state") || !params.has("code")) throw new Error();
  const response = await fetch("/auth/exchange", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state: params.get("state"), code: params.get("code") }),
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 503) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.detail || "Dịch vụ đăng nhập tạm gián đoạn. Vui lòng thử lại.");
  }
  if (!response.ok) throw new Error();
  location.replace("/dashboard#tong-quan");
}

exchange().catch((error) => {
  document.getElementById("login-result").textContent = error.message
    || "Không xác nhận được phiên. Vui lòng thử đăng nhập lại.";
  document.getElementById("login-back").hidden = false;
});
