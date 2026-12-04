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
  if (!response.ok) throw new Error();
  location.replace("/dashboard#tong-quan");
}

exchange().catch(() => {
  document.getElementById("login-result").textContent = "Không xác nhận được phiên. Vui lòng thử đăng nhập lại.";
  document.getElementById("login-back").hidden = false;
});
