import pathlib
import stat
import sys
import zipfile

archive = pathlib.Path(sys.argv[1]).resolve(strict=True)
destination = pathlib.Path(sys.argv[2]).resolve()
destination.mkdir(parents=True, exist_ok=False)
seen = set()
total = 0
with zipfile.ZipFile(archive) as source:
    entries = source.infolist()
    if len(entries) > 1000:
        raise RuntimeError('Artifact entry limit exceeded')
    for entry in entries:
        name = entry.filename.replace('\\', '/')
        parts = pathlib.PurePosixPath(name).parts
        if not parts or name.startswith('/') or any(p in ('..', '.') or ':' in p for p in parts):
            raise RuntimeError('Unsafe archive member')
        if stat.S_ISLNK(entry.external_attr >> 16):
            raise RuntimeError('Archive symlinks are forbidden')
        normalized = '/'.join(parts).casefold()
        if normalized in seen:
            raise RuntimeError('Duplicate archive destination')
        seen.add(normalized)
        target = destination.joinpath(*parts).resolve()
        if not target.is_relative_to(destination):
            raise RuntimeError('Archive member escaped destination')
        total += entry.file_size
        if entry.file_size > 1024**3 or total > 2 * 1024**3:
            raise RuntimeError('Artifact expansion limit exceeded')
        if entry.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            with source.open(entry) as incoming, target.open('xb') as outgoing:
                while chunk := incoming.read(1024 * 1024):
                    outgoing.write(chunk)
