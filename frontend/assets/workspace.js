// Name and navigation arrive with the authenticated HTML, before the first paint.
const da3WorkspaceProfile = (async () => {
  const body = document.body;
  if (location.pathname.split("/")[1] === "guest") {
    const name = document.getElementById("account-name");
    name.hidden = false;
    name.textContent = "Chế độ khách";
    const routes = {"/dashboard":"/guest", "/nghien-cuu":"/guest/page/research",
      "/tai-khoan":"/guest/page/profile", "/tac-gia":"/guest/page/author", "/quan-tri":"/guest/page/admin"};
    for (const link of document.querySelectorAll('a[href^="/"]')) {
      if (routes[link.pathname]) { link.href = routes[link.pathname] + link.hash; link.hidden = false; }
    }
    if (["/guest/page/admin","/guest/page/profile"].includes(location.pathname)) {
      document.querySelectorAll("main input,main select,main button,main textarea").forEach(el => el.disabled = true);
      const note = document.createElement("p");
      note.textContent = "Xem trước · Đăng nhập với quyền phù hợp để sử dụng dữ liệu tài khoản.";
      document.querySelector("main").prepend(note);
    }
    const login = document.createElement("a");
    login.href = "/auth/start";
    login.textContent = "Đăng nhập";
    name.after(login);
    return null;
  }
  const profile = document.getElementById("profile-card");
  window.ltOwner = body.dataset.owner === "1";
  if (!body.dataset.member || (!profile && !body.dataset.refreshMenu)) return null;
  try {
    const response = await fetch("/api/v1/profile", { cache: "no-store", signal: AbortSignal.timeout(25000) });
    if (!response.ok) return null;
    const data = await response.json();
    window.ltOwner = data.site_owner === true;
    window.dispatchEvent(new Event("lt-role"));
    document.querySelectorAll("[data-admin-link]").forEach(link => { link.hidden = !data.is_admin; });
    return data;
  } catch {
    return null;
  }
})();
