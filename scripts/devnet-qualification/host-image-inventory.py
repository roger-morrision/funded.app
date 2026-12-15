"""Stream a stopped image's /app tar without extracting files or executing it."""
import hashlib
import json
import re
import subprocess
import sys
import tarfile


# The one immutable client configuration object in devnet-metadata.js.
# Older metadata hosts also occur as historical URL allowlist entries.
METADATA_LITERAL = re.compile(
    rb"""Object\.freeze\(\s*\{\s*fundedDevnetMetadataOrigin\s*:\s*(["'\x60])([^"'\x60\\\s]+)\1\s*\}\s*\)""")


def inventory(stream):
    files, seen, settings, index = [], set(), None, False
    origins = []
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for member in archive:
            name = member.name.removeprefix('./')
            if name == 'app' and member.isdir():
                continue
            if not name.startswith('app/') or '\\' in name or any(p in ('', '.', '..') for p in name.split('/')):
                raise ValueError('Invalid image path')
            path = name[4:]
            if path in seen:
                raise ValueError('Duplicate image path')
            seen.add(path)
            top = path.split('/', 1)[0]
            if top in ('node_modules', 'data') and '/' not in path:
                if not member.isdir():
                    raise ValueError('Invalid runtime directory')
            if member.isdir():
                continue
            if top in ('node_modules', 'data'):
                continue
            if top in ('.secrets', 'secrets', 'credentials') or top.startswith('.env'):
                raise ValueError('Unexpected private image input')
            if top == 'dist':
                if not member.isfile():
                    raise ValueError('Browser files must be regular files')
                if path == 'dist/index.html':
                    index = member.size > 0
                elif path == 'dist/build-settings.json':
                    if member.size > 8192:
                        raise ValueError('Invalid settings length')
                    settings = json.loads(archive.extractfile(member).read())
                elif path.startswith('dist/assets/') and path.endswith('.js'):
                    if member.size > 16 * 1024 * 1024:
                        raise ValueError('Invalid JavaScript chunk length')
                    code = archive.extractfile(member).read()
                    origins.extend(match[2].decode('ascii') for match in METADATA_LITERAL.finditer(code))
                continue
            relevant = top in ('scripts', 'server', 'db', 'vendor', 'config', 'src', 'styles', 'public')
            if '/' not in path:
                relevant = path in ('Dockerfile', '.dockerignore') or re.fullmatch(
                    r'.+\.(?:[cm]?js|json|ts|wasm|node|sh|py|css|html|png|webp|svg|avif|jpe?g)', path)
            if not relevant:
                continue
            if not member.isfile():
                raise ValueError('Runtime files must be regular files')
            source = archive.extractfile(member)
            digest = hashlib.sha256()
            while chunk := source.read(1024 * 1024):
                digest.update(chunk)
            files.append(dict(path=path, bytes=member.size, sha256=digest.hexdigest()))
    # Consume tar padding before waiting for the producer.
    while stream.read(1024 * 1024):
        pass
    return dict(files=files, settings=settings, distIndex=index, compiledMetadataOrigins=origins)


def inspect(image):
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', image):
        raise ValueError('Exact local image ID required')
    command = ['docker', 'create', '--pull=never', '--network=none', '--entrypoint=/bin/false', image]
    container = subprocess.check_output(command, text=True).strip()
    if not re.fullmatch(r'[a-f0-9]{64}', container):
        raise ValueError('Invalid container identity')
    try:
        with subprocess.Popen(['docker', 'cp', container + ':/app', '-'], stdout=subprocess.PIPE) as cp:
            try:
                result = inventory(cp.stdout)
            except BaseException:
                cp.kill()
                raise
            if cp.wait() != 0:
                raise ValueError('Image archive incomplete')
            return result
    finally:
        subprocess.run(['docker', 'rm', '-v', container], check=True, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    print(json.dumps(inspect(sys.argv[1]), separators=(',', ':')))
