// Name and navigation arrive with the authenticated HTML, before the first paint.
const da3WorkspaceProfile = (async () => {
  const body = document.body;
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
