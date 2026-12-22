"""Offline static release operations for a single writer and a fixed Caddy bind mount."""

import hashlib
import ntpath
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import tarfile
import tempfile

from release_assets import validate_index
from release_evidence import frontend_inventory

MIME = {".html": {"text/html"}, ".svg": {"image/svg+xml"}, ".css": {"text/css"},
        ".js": {"text/javascript", "application/javascript"}}
MUTABLE = ("favicon.svg", "index.html")


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _names(names):
    _require(len({n.casefold() for n in names}) == len(names), "Static name collision")
    for name in names:
        # Apply Windows device-name rules on Linux too. Python 3.11 and 3.12 need pathlib.
        reserved = ntpath.isreserved(name) if hasattr(ntpath, "isreserved") else PureWindowsPath(name).is_reserved()
        _require((name in MUTABLE or re.fullmatch(r"assets/[\w-][\w.-]*\.(?:js|css)", name))
                 and not reserved, "Unsafe static name")


def _inventory(assets):
    _require(isinstance(assets, dict) and "index.html" in assets
             and all(isinstance(k, str) and isinstance(v, str) and re.fullmatch("[a-f0-9]{64}", v)
                     for k, v in assets.items()), "Invalid static inventory")
    _names(assets)


def _safe(path, directory=False):
    """Reject aliases, special files and linked ancestors, including Windows junctions."""
    _require(".." not in path.parts, "Unsafe static path")
    for part in (path, *path.absolute().parents):
        info = part.lstat()
        _require(not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                 and (stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                      if part == path and not directory else stat.S_ISDIR(info.st_mode)), "Unsafe static file")


def _digest(data):
    _require(isinstance(data, bytes) and 0 < len(data) <= 2_097_152, "Invalid static size")
    return hashlib.sha256(data).hexdigest()


def _read(path):
    _safe(path)
    with path.open("rb") as stream:
        return stream.read(2_097_153)


def archive_bytes(archive: Path, assets: dict[str, str]) -> dict[str, bytes]:
    _inventory(assets)
    _safe(archive)
    _require(frontend_inventory(archive) == assets, "Static archive differs from inventory")
    data = {}
    with tarfile.open(archive, "r:") as tar:
        for entry in tar:
            _require(entry.isfile() and entry.name in assets and entry.name not in data
                     and 0 < entry.size <= 2_097_152, "Unexpected static archive member")
            with tar.extractfile(entry) as stream:
                data[entry.name] = stream.read()
    _require({k: _digest(v) for k, v in data.items()} == assets, "Static archive changed")
    return data


def _disk(root, previous, candidate, *, backup=False, restoring=False):
    """Read managed files only. Older immutable assets may remain for open tabs."""
    _inventory(previous)
    _inventory(candidate)
    _safe(root, True)
    _safe(root / "assets", True)
    paths = [p for p in root.iterdir() if p.name != "assets"] + list((root / "assets").iterdir())
    present = {p.relative_to(root).as_posix() for p in paths}
    _names(present | previous.keys() | candidate.keys())
    if backup:
        _require(present == previous.keys(), "Unexpected backup inventory")
    for path in paths:
        _safe(path)
    # Rollback leaves candidate-only chunks untouched. Validate their paths above,
    # but only require bytes needed by the previous release and mutable-file guards.
    data = {name: _read(root / name) for name in present
            if name in MUTABLE or name in previous or (not restoring and name in candidate)}
    for name, expected in (previous | candidate).items():
        if name not in MUTABLE:
            _require(previous.get(name, expected) == expected
                     and (name not in data or _digest(data[name]) == expected), "Immutable asset collision")
    return data


def _verify(data, assets):
    _require(all(name in data and _digest(data[name]) == digest for name, digest in assets.items())
             and all((name in data) == (name in assets) for name in MUTABLE), "Static content drift")
    validate_index(data["index.html"], assets)


def _write(path, data, before=None):
    """Publish in the same directory. New names must never overwrite an existing file."""
    fd, filename = tempfile.mkstemp(dir=path.parent)
    tmp = Path(filename)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        tmp.chmod(0o644)
        if before is None:
            os.link(tmp, path)
        else:
            _require(_read(path) == before, "Static file changed during switch")
            os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def stage(root: Path, archive: Path, assets: dict, previous: dict, backup: Path) -> None:
    new = archive_bytes(archive, assets)
    old = _disk(root, previous, assets)
    _verify(old, previous)
    _safe(backup.parent, True)
    _require(not os.path.lexists(backup) and not backup.resolve().is_relative_to(root.resolve()),
             "Unsafe or existing backup")
    backup.mkdir(mode=0o700)
    (backup / "assets").mkdir(mode=0o700)
    for name in previous:
        with (backup / name).open("xb") as stream:
            stream.write(old[name])
            stream.flush()
            os.fsync(stream.fileno())
    _verify(_disk(backup, previous, previous, backup=True), previous)
    for name in assets.keys() - old.keys() - set(MUTABLE):
        _write(root / name, new[name])
    _verify(_disk(root, previous, assets), previous)


def _promote(root, before, desired, assets):
    for name in MUTABLE:  # The HTML entry point commits the change last.
        if before.get(name) == desired.get(name):
            continue
        path = root / name
        if name in desired:
            _write(path, desired[name], before.get(name))
        else:
            _require(_read(path) == before[name], "Static file changed before removal")
            path.unlink()
    _verify(_disk(root, assets, assets), assets)


def switch(root: Path, archive: Path, assets: dict, *, previous: dict) -> None:
    desired = archive_bytes(archive, assets)
    before = _disk(root, previous, assets)
    _verify(before, previous)
    _require(all(name in before for name in assets if name not in MUTABLE), "Missing staged asset")
    _promote(root, before, desired, assets)


def restore(root: Path, backup: Path, previous: dict, *, candidate: dict) -> None:
    _require(not backup.resolve().is_relative_to(root.resolve()), "Unsafe backup")
    desired = _disk(backup, previous, previous, backup=True)
    _verify(desired, previous)
    before = _disk(root, previous, candidate, restoring=True)
    for name in MUTABLE:
        current = _digest(before[name]) if name in before else None
        _require(current in (previous.get(name), candidate.get(name)), "Unexpected mutable content")
    for name in previous.keys() - before.keys() - set(MUTABLE):
        _write(root / name, desired[name])
    _promote(root, before, desired, previous)


def verify_served(assets: dict, fetch) -> None:
    _inventory(assets)
    for name, digest in assets.items():
        status, content_type, body = fetch(name)
        _require(status == 200 and isinstance(content_type, str)
                 and content_type.partition(";")[0].strip().lower() in MIME[Path(name).suffix],
                 "Unexpected static status or MIME type")
        _require(_digest(body) == digest, "Served content differs from inventory")
        if name == "index.html":
            validate_index(body, assets)
