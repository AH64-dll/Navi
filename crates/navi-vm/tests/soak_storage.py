"""Storage checks shared by the offline pilot and its evidence verifier."""


def entry_present(path):
    # exists() can hide I/O errors and follows dangling symlinks.
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True


def has_guest_media(session):
    return any(
        entry_present(session / name)
        for name in ("run.qcow2", "guest.iso", "guest", "host")
    )
