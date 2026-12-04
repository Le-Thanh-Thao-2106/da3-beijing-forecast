(() => {
  const account = document.getElementById("account");
  const name = document.getElementById("account-name");
  if (!account || !name) return;
  fetch("/auth/me", { cache: "no-store", signal: AbortSignal.timeout(8000) })
    .then((response) => response.ok ? response.json() : null)
    .then((profile) => {
      if (!profile?.user) return;
      name.textContent = profile.user.display_name;
      name.hidden = false;
      account.hidden = false;
    }).catch(() => {});
})();
