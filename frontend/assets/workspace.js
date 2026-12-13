const da3WorkspaceProfile = (async () => {
  const account = document.getElementById("account");
  const name = document.getElementById("account-name");
  if (!account || !name) return null;
  try {
    const response = await fetch("/auth/me", { cache: "no-store", signal: AbortSignal.timeout(8000) });
    const session = response.ok ? await response.json() : null;
    if (!session?.user) return null;
    name.textContent = session.user.display_name;
    name.hidden = false;
    account.hidden = false;
    document.querySelectorAll("[data-account-link]").forEach(link => { link.hidden = false; });
    const result = await fetch("/api/v1/profile", { cache: "no-store", signal: AbortSignal.timeout(25000) });
    const data = result.ok ? await result.json() : null;
    window.ltOwner=data?.site_owner===true;
    if (data?.is_admin) {
      document.querySelectorAll("[data-admin-link]").forEach(link => { link.hidden = false; });
    }
    return data;
  } catch {
    return null;
  }
})();
