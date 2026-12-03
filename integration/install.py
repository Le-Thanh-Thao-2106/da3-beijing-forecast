"""Apply the DA3 bridge to adjacent Identity Center and BreastCare checkouts."""

import argparse
from pathlib import Path


HERE = Path(__file__).resolve().parent


def replace(source, before, after):
    if source.count(before) != 1:
        raise ValueError(f"Expected one occurrence of {before!r}")
    return source.replace(before, after)


def portal_files(root, da3_origin):
    config = (root / "js/config.js").read_text(encoding="utf-8")
    if "DA3_WEB" in config:
        raise ValueError("Identity Center already has a DA3 integration")
    config += f'\nconst DA3_WEB = "{da3_origin}";\nconst DA3_LOCAL_WEB = "http://127.0.0.1:8100";\n'
    client = (root / "js/portal-client.js").read_text(encoding="utf-8")
    client = replace(client, "function breastCareHandoff()", "function appHandoff()")
    client = replace(client, '''    if (app !== "breastcare" || !HANDOFF_VALUE.test(state) || !HANDOFF_VALUE.test(codeChallenge)) {
        return null;
    }
    return { app, state, codeChallenge };''', '''    if (!state || !codeChallenge || !HANDOFF_VALUE.test(state) || !HANDOFF_VALUE.test(codeChallenge)) return null;
    if (app === "breastcare") return { app, state, codeChallenge };
    const origin = params.get("origin");
    if (app === "da3" && [DA3_WEB, DA3_LOCAL_WEB].includes(origin)) return { app, state, codeChallenge, origin };
    return null;''')
    client = replace(client, "        code_challenge: attempt.codeChallenge,", """        code_challenge: attempt.codeChallenge,
        ...(attempt.origin ? { origin: attempt.origin } : {}),""")

    auth = (root / "js/auth.js").read_text(encoding="utf-8").replace("breastCareHandoff()", "appHandoff()")
    hub = (root / "js/hub.js").read_text(encoding="utf-8").replace("breastCareHandoff()", "appHandoff()")
    hub = replace(hub, 'const consentButtons = [...consent.querySelectorAll("button[data-decision]")];',
                  'const consentButtons = [...consent.querySelectorAll("button[data-decision]")];\n'
                  'const openDa3 = document.getElementById("openDa3");\n'
                  'openDa3.href = DA3_WEB;')
    hub = replace(hub, '    if (!consent.open) showHubMessage("Đang mở BreastCare…");', '''
    const isDa3 = attempt.app === "da3";
    const appName = isDa3 ? "DA3" : "BreastCare";
    document.getElementById("consentTitle").textContent = `Cho phép ${appName} truy cập?`;
    document.getElementById("consentDescription").textContent = `${appName} cần mã tài khoản và tên hiển thị của bạn.`;
    if (!consent.open) showHubMessage(`Đang mở ${appName}…`);'''.lstrip("\n"))
    hub = replace(hub, '''        const data = await portalRequest("portal/launch", {
            token,
            body: { app: attempt.app, code_challenge: attempt.codeChallenge, decision },
        });''', '''        const data = await portalRequest(isDa3 ? "portal/da3/launch" : "portal/launch", {
            token,
            body: isDa3
                ? { code_challenge: attempt.codeChallenge, decision }
                : { app: attempt.app, code_challenge: attempt.codeChallenge, decision },
        });''')
    hub = replace(hub, "            const profile = data.profile || readPortalProfile();",
                  "            const profile = data.profile || (isDa3 ? null : readPortalProfile());")
    hub = replace(hub, '            location.replace(`${BREASTCARE_WEB}/launch.html#${result}`);',
                  '            const callback = isDa3 ? `${attempt.origin}/auth/callback` : `${BREASTCARE_WEB}/launch.html`;\n'
                  '            location.replace(`${callback}#${result}`);')
    hub = replace(hub, '        if (decision === "deny") {\n            profile.permissions',
                  '        if (decision === "deny" && !isDa3) {\n            profile.permissions')
    hub = replace(hub, '            showHubMessage("Bạn đã từ chối quyền truy cập của BreastCare.");\n            openBreastCare.focus();',
                  '            showHubMessage(`Bạn đã từ chối quyền truy cập của ${appName}.`);\n'
                  '            (isDa3 ? openDa3 : openBreastCare).focus();')
    index = (root / "index.html").read_text(encoding="utf-8")
    index = replace(index, """                        <span class="project-code">DA3</span>
                        <h3>Đồ án 3</h3>
                        <p>Thông tin và ứng dụng sẽ được bổ sung.</p>""", """                        <span class="project-code">DA3</span>
                        <h3>Dự báo PM2.5</h3>
                        <p>Quan trắc 12 trạm Bắc Kinh và dự báo PM2.5 trước 1 giờ.</p>
                        <a id="openDa3" class="project-button project-button-solid">Mở DA3</a>""")
    index = replace(index, "<p>BreastCare cần thông tin sau để nhận diện tài khoản của bạn.</p>",
                    '<p id="consentDescription">BreastCare cần thông tin để nhận diện tài khoản của bạn.</p>')
    index = replace(index, "<li>Họ tên và email</li>", '<li id="consentProfile">Họ tên và email</li>')
    hub = replace(hub, '    if (!consent.open) showHubMessage(`Đang mở ${appName}…`);',
                  '    document.getElementById("consentProfile").textContent = isDa3 ? "Tên hiển thị" : "Họ tên và email";\n'
                  '    if (!consent.open) showHubMessage(`Đang mở ${appName}…`);')
    return {
        root / "index.html": index,
        root / "js/config.js": config,
        root / "js/portal-client.js": client,
        root / "js/auth.js": auth,
        root / "js/hub.js": hub,
    }


def backend_files(root):
    main_file = root / "backend/app/main.py"
    bridge_file = root / "backend/app/da3_identity.py"
    migration_file = root / "backend/supabase_da3_identity.sql"
    if bridge_file.exists() or migration_file.exists():
        raise ValueError("BreastCare backend already has a DA3 integration")
    main = replace(main_file.read_text(encoding="utf-8"), "from .accounts import (",
                   "from .da3_identity import router as da3_identity_router\nfrom .accounts import (")
    main = replace(main, "app.include_router(account_router)",
                   "app.include_router(account_router)\napp.include_router(da3_identity_router)")
    return {
        main_file: main, bridge_file: (HERE / "da3_identity.py").read_text(encoding="utf-8"),
        migration_file: (HERE / "da3_identity.sql").read_text(encoding="utf-8"),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--portal", type=Path, required=True)
    parser.add_argument("--authority", type=Path, required=True)
    parser.add_argument("--da3-origin", default="https://da3-beijing-forecast.onrender.com")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    import re

    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", args.da3_origin):
        parser.error("--da3-origin must be an HTTPS origin with no path")
    files = {**portal_files(args.portal.resolve(), args.da3_origin), **backend_files(args.authority.resolve())}
    for target, contents in files.items():
        print(target)
        if args.apply:
            target.write_text(contents, encoding="utf-8")
