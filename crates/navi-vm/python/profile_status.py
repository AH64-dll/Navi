import os
import shutil
import stat


def profile_status():
    p = os.path.expanduser(
        "~/.local/share/navi-opencode-profile/data/opencode/auth.json"
    )
    meta = {
        "path": p,
        "exists": False,
        "is_symlink": False,
        "owner_only_permissions": False,
    }
    try:
        st = os.lstat(p)
    except OSError:
        pass
    else:
        meta["exists"] = True
        meta["is_symlink"] = stat.S_ISLNK(st.st_mode)
        meta["owner_only_permissions"] = (
            stat.S_ISREG(st.st_mode)
            and st.st_uid == os.getuid()
            and (st.st_mode & 0o077) == 0
        )
    return {
        "codex": shutil.which("codex"),
        "opencode": shutil.which("opencode"),
        "opencode_go_auth_file": meta,
    }
