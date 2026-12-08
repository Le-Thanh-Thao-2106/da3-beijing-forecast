const byId = id => document.getElementById(id);
const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium" });
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 });
const dateLabel = value => value ? date.format(new Date(value)) : "—";
const metric = value => Number.isFinite(value) ? number.format(value) : "—";

function setAvatar(profile) {
  const key = "da3_avatar_" + profile.id;
  const image = byId("profile-avatar");
  const fileInput = byId("avatar-file");
  const remove = byId("avatar-remove");
  const status = byId("profile-status");
  const initial = Array.from(profile.full_name || "Người dùng")[0].toLocaleUpperCase("vi");
  function render() {
    const data = localStorage.getItem(key);
    image.textContent = initial;
    remove.disabled = !data;
    if (/^data:image\/(jpeg|png|webp);base64,/.test(data || "")) {
      const avatar = document.createElement("img");
      avatar.src = data;
      avatar.alt = "";
      image.replaceChildren(avatar);
    }
  }
  try { render(); } catch {
    status.textContent = "Trình duyệt đang chặn lưu ảnh.";
    fileInput.disabled = true;
    return;
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 1024 * 1024) {
      status.textContent = "Chọn ảnh JPG, PNG hoặc WebP có dung lượng tối đa 1 MB.";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        localStorage.setItem(key, reader.result);
        render();
        status.textContent = "Đã lưu ảnh trên trình duyệt này.";
      } catch { status.textContent = "Không thể lưu ảnh."; }
    };
    reader.onerror = () => { status.textContent = "Không đọc được ảnh đã chọn."; };
    reader.readAsDataURL(file);
  });
  remove.addEventListener("click", () => {
    try {
      localStorage.removeItem(key);
      render();
      status.textContent = "Đã xóa ảnh trên trình duyệt này.";
    } catch { status.textContent = "Không thể xóa ảnh."; }
  });
}

async function showProfile() {
  const status = byId("profile-status");
  try {
    const data = await da3WorkspaceProfile;
    if (!data?.profile) throw new Error("Không thể tải hồ sơ. Vui lòng thử lại.");
    byId("profile-name").textContent = data.profile.full_name || "Người dùng";
    byId("profile-email").textContent = data.profile.email;
    byId("profile-role").textContent = data.is_admin ? "Quản trị viên DA3" : "Người dùng DA3";
    byId("profile-card").hidden = false;
    status.textContent = "";
    byId("profile-session").textContent = "Đang hoạt động";
    setupPasswordForm();
    setAvatar(data.profile);
    void loadActivity("profile-activity", "/api/v1/activity");
  } catch (error) { status.textContent = error.message; }
}

function tableRows(id, rows, empty, columns) {
  const table = byId(id);
  table.replaceChildren();
  for (const values of rows) {
    const row = table.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value || "—";
    }
  }
  if (!rows.length) {
    const cell = table.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = empty;
  }
}

function userNameCell(user, openActivity) {
  const entry = document.createDocumentFragment();
  const name = document.createElement(user.id ? "button" : "strong");
  if (user.id) {
    name.type = "button";
    name.className = "activity-account-link";
    name.addEventListener("click", () => openActivity(user));
  }
  const email = document.createElement("span");
  name.textContent = user.full_name || "Người dùng";
  email.textContent = user.email || "—";
  email.className = "account-name-subtitle";
  entry.append(name, email);
  return entry;
}

function roleCell(isAdmin) {
  const element = document.createElement("span");
  element.className = "account-pill";
  element.textContent = isAdmin ? "Quản trị viên" : "Người dùng";
  return element;
}

function showAdmin() {
  adminSections();
  const activityBack = byId("admin-activity-back");
  const activityNext = byId("admin-activity-next");
  const activityTab = byId("admin-activity-tab");
  const clearFilter = byId("activity-clear-filter");
  let activityOffset = 0;
  let selectedAccount;
  let activityRequest;
  function setActivityAccount(user) {
    selectedAccount = user;
    byId("activity-account").textContent = user ? user.full_name || user.email : "Tất cả";
    clearFilter.hidden = !user;
    activityTab.click();
    activityTab.focus();
  }
  clearFilter.addEventListener("click", () => setActivityAccount(undefined));
  async function loadAdminActivity(page) {
    activityBack.disabled = activityNext.disabled = true;
    activityRequest?.abort();
    const request = new AbortController();
    activityRequest = request;
    const result = await loadActivity("admin-activity", "/api/v1/admin/activity", page, selectedAccount?.id, request.signal);
    if (request.signal.aborted) return;
    if (result) activityOffset = page;
    activityBack.disabled = activityOffset === 0;
    activityNext.disabled = !result?.has_more || activityOffset >= 10000;
  }
  byId("admin-activity-tab").addEventListener("click", () => void loadAdminActivity(0));
  activityBack.addEventListener("click", () => void loadAdminActivity(Math.max(0, activityOffset - 50)));
  activityNext.addEventListener("click", () => void loadAdminActivity(activityOffset + 50));
  const status = byId("admin-status");
  const next = byId("members-next");
  const back = byId("members-back");
  let search = "";
  let offset = 0;
  let pending;
  async function load(page) {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    back.disabled = next.disabled = true;
    status.textContent = "Đang tải dữ liệu DA3…";
    try {
      const params = new URLSearchParams({ search, offset: String(page) });
      const response = await fetch("/api/v1/admin?" + params, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
      });
      if (response.status === 401) throw new Error("Phiên đã hết hạn. Vui lòng đăng nhập lại.");
      if (response.status === 403) throw new Error("Tài khoản không có quyền quản trị DA3.");
      if (!response.ok) throw new Error("Không thể tải dữ liệu DA3.");
      const data = await response.json();
      if (pending !== controller) return;
      offset = page;
      byId("member-count").textContent = metric(data.user_count);
      byId("experiment-count").textContent = metric(data.experiment_count);
      byId("session-count").textContent = metric(data.activity_totals?.sessions);
      byId("action-count").textContent = metric(data.activity_totals?.actions);
      tableRows("member-rows", data.users.map(user => [
        userNameCell(user, setActivityAccount), roleCell(user.is_admin), dateLabel(user.created_at), metric(user.sessions), metric(user.actions),
      ]), "Không tìm thấy tài khoản.", 5);
      tableRows("experiment-rows", data.experiments.map(run => [run.title, dateLabel(run.recorded_at),
        metric(run.metrics?.mae), metric(run.metrics?.rmse), metric(run.metrics?.r2)]), "Chưa có kết quả đánh giá.", 5);
      status.textContent = "";
      back.disabled = offset === 0;
      next.disabled = !data.has_more || offset >= 10000;
      byId("admin-pagination").hidden = !data.has_more && offset === 0;
    } catch (error) {
      if (pending === controller) {
        status.textContent = error.message;
        back.disabled = offset === 0;
      }
    }
  }
  byId("admin-search").addEventListener("submit", event => {
    event.preventDefault();
    search = byId("member-search").value.trim();
    void load(0);
  });
  next.addEventListener("click", () => void load(offset + 25));
  back.addEventListener("click", () => void load(Math.max(0, offset - 25)));
  void load(0);
}

const activityLabels = {
  overview: "Mở tổng quan",
  stations: "Mở danh sách trạm",
  replay: "Mở trang phát lại",
  peaks: "Mở trang phát hiện đỉnh",
  models: "Mở trang mô hình",
  profile: "Mở hồ sơ",
  guide: "Mở hướng dẫn",
  select_station: "Chọn trạm quan trắc",
  history_range: "Đổi khoảng thời gian",
  download_csv: "Yêu cầu tải CSV",
  map_layer: "Đổi lớp dữ liệu trên bản đồ",
  replay_play: "Phát hoặc tạm dừng dữ liệu",
  replay_jump: "Chọn mốc giờ phát lại",
  replay_step: "Chuyển giờ phát lại",
  evaluate_peaks: "Gửi yêu cầu đánh giá đỉnh PM2.5",
  model_filter: "Đổi chế độ xem kết quả mô hình",
};
const activityDate = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", dateStyle: "short", timeStyle: "medium",
});

async function loadActivity(prefix, endpoint, offset = 0, accountId, signal) {
  const notice = byId(prefix + "-status");
  notice.textContent = "Đang tải lịch sử…";
  try {
    const query = new URLSearchParams({ offset: String(offset) });
    if (accountId) query.set("account_id", accountId);
    const timeout = AbortSignal.timeout(25000);
    const result = await fetch(endpoint + "?" + query, {
      cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!result.ok) throw new Error();
    const data = await result.json();
    if (signal?.aborted) return null;
    tableRows(prefix + "-rows", data.events.map(event => [
      event.display_name, activityDate.format(new Date(event.recorded_at)),
      activityLabels[event.action] || "Thao tác DA3",
    ]), "Chưa có hoạt động được ghi nhận.", 3);
    notice.textContent = "";
    return data;
  } catch {
    if (!signal?.aborted) notice.textContent = "Chưa tải được lịch sử hoạt động.";
    return null;
  }
}

if (byId("profile-card")) void showProfile();
if (byId("admin-search")) showAdmin();

function setupPasswordForm() {
  const form = byId("password-form");
  const fields = byId("password-fields");
  const status = byId("password-status");
  const current = byId("current-password");
  const password = byId("new-password");
  const confirm = byId("confirm-password");
  const toggles = [...form.querySelectorAll("[data-password-toggle]")];
  function passwordVisibility(button, show) {
    const input = byId(button.dataset.passwordToggle);
    input.type = show ? "text" : "password";
    button.textContent = show ? "Ẩn" : "Hiện";
    button.setAttribute("aria-pressed", String(show));
    button.setAttribute("aria-label", (show ? "Ẩn " : "Hiện ") + input.labels[0].textContent.toLowerCase());
  }
  toggles.forEach(button => {
    passwordVisibility(button, false);
    button.addEventListener("click", () => passwordVisibility(button, button.getAttribute("aria-pressed") !== "true"));
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (fields.disabled) return;
    status.dataset.error = "false";
    if (password.value !== confirm.value) {
      status.textContent = "Hai ô mật khẩu mới chưa khớp.";
      status.dataset.error = "true";
      confirm.focus();
      return;
    }
    fields.disabled = true;
    status.textContent = "Đang lưu mật khẩu…";
    const body = JSON.stringify({ current_password: current.value, password: password.value });
    form.reset();
    toggles.forEach(button => passwordVisibility(button, false));
    let endSession = false;
    try {
      const response = await fetch(form.action, {
        method: "POST", body, headers: { "Content-Type": "application/json" },
        cache: "no-store", signal: AbortSignal.timeout(25000),
      });
      if (response.status === 204 || response.status === 401) {
        endSession = true;
        status.textContent = response.status === 204
          ? "Đã đổi mật khẩu. Hãy đăng nhập lại bằng mật khẩu mới."
          : "Phiên đã hết hạn. Vui lòng đăng nhập lại.";
        byId("profile-session").textContent = "Đã kết thúc";
        const login = byId("password-relogin");
        login.hidden = false;
        login.focus();
        return;
      }
      const error = await response.json().catch(() => null);
      throw new Error(typeof error?.detail === "string" ? error.detail : "Không thể lưu mật khẩu. Vui lòng thử lại.");
    } catch (error) {
      status.dataset.error = "true";
      status.textContent = error.name === "TimeoutError" || error instanceof TypeError
        ? "Chưa nhận được phản hồi. Hãy kiểm tra kết nối và thử đăng nhập lại nếu cần."
        : error.message;
    } finally {
      if (!endSession) fields.disabled = false;
    }
  });
  fields.disabled = false;
}

function adminSections() {
  const choices = [...document.querySelectorAll("[data-admin-view]")];
  choices.forEach(button => {
    button.addEventListener("click", () => {
      choices.forEach(choice => {
        const current = choice === button;
        choice.setAttribute("aria-pressed", String(current));
        byId(choice.getAttribute("aria-controls")).hidden = !current;
      });
    });
  });
}
