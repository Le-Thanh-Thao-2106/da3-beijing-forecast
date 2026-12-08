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
    setAvatar(data.profile);
  } catch (error) { status.textContent = error.message; }
}

function tableRows(id, rows, empty, columns) {
  const table = byId(id);
  table.replaceChildren();
  for (const values of rows) {
    const row = table.insertRow();
    for (const value of values) row.insertCell().textContent = value || "—";
  }
  if (!rows.length) {
    const cell = table.insertRow().insertCell();
    cell.colSpan = columns;
    cell.textContent = empty;
  }
}

function showAdmin() {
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
      tableRows("member-rows", data.users.map(user => [user.full_name, user.email,
        user.is_admin ? "Quản trị viên" : "Người dùng", dateLabel(user.created_at)]), "Không tìm thấy tài khoản.", 4);
      tableRows("experiment-rows", data.experiments.map(run => [run.title, dateLabel(run.recorded_at),
        metric(run.metrics?.mae), metric(run.metrics?.rmse), metric(run.metrics?.r2)]), "Chưa có kết quả đánh giá.", 5);
      status.textContent = "";
      back.disabled = offset === 0;
      next.disabled = !data.has_more || offset >= 10000;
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

if (byId("profile-card")) void showProfile();
if (byId("admin-search")) showAdmin();
