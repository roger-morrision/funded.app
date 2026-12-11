"""Create and restore-test a quiesced Devnet backup. Never restore into live data.

Run on the existing Linux Docker host with an explicit private Compose JSON file
and a new private output directory. Credentials and database contents are never
printed. The app/workers pause briefly so the database, reward ledger and signer
journal describe the same stopped state. Services restart even on failure.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import time
import traceback
import uuid

sys.dont_write_bytecode = True
tunnel_spec = importlib.util.spec_from_file_location('devnet_backup_tunnel', Path(__file__).with_name('devnet_backup_tunnel.py'))
devnet_backup_tunnel = importlib.util.module_from_spec(tunnel_spec)
tunnel_spec.loader.exec_module(devnet_backup_tunnel)

PROJECT = 'funded-vip-devnet'
DEVNET_ROOT = Path('/opt/funded-vip-devnet')
APP_ROLES = ['fee-collector', 'buyback-worker', 'agency-buyback-worker', 'app']
WRITERS = [*APP_ROLES, 'price-signer']
RUNNING_ROLES = {*WRITERS, 'db', 'rpc-cache', 'rpc-gateway', 'tunnel'}
FINANCIAL_MOUNTS = {'app': '/app/data', 'price-signer': '/state', 'db': '/var/lib/postgresql/data'}
REWARD_LEDGER = 'automatic-rewards.json'
PRICE_JOURNAL = 'reservations.jsonl'
IMAGE = re.compile(r'sha256:[0-9a-f]{64}')
SHA = re.compile(r'[0-9a-f]{64}')
REVISION = re.compile(r'[0-9a-f]{40}')
ACTIVE_REWARD_WRITE = re.compile(r'automatic-rewards\.json\.(?:lock|[0-9a-f-]{36}\.tmp)')
RESTORE_BYTES = 384 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(args, **kwargs):
    return subprocess.check_output(args, stderr=subprocess.PIPE, **kwargs)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def tree_files(root, active_reward=False):
    if not root.is_dir() or root.is_symlink():
        raise ValueError('Backup root must be a regular directory')
    for path in sorted(root.rglob('*')):
        if path.is_symlink():
            raise ValueError('Backup input contains a symbolic link')
        if active_reward and path.parent == root and ACTIVE_REWARD_WRITE.fullmatch(path.name):
            # The stopped snapshot still refuses both active writer names.
            if path.is_dir():
                raise ValueError('Unexpected reward in-flight directory')
            continue
        if path.name.endswith(('.lock', '.tmp')):
            raise ValueError('Unresolved ledger lock or temporary write; investigate before backup')
        if path.is_file():
            yield path
        elif not path.is_dir():
            raise ValueError('Backup input contains a non-regular file')


def tree_manifest(root):
    return {path.relative_to(root).as_posix(): digest(path) for path in tree_files(root)}


def safe_extract(archive, target):
    with tarfile.open(archive) as source:
        seen = set()
        for item in source.getmembers():
            name = PurePosixPath(item.name)
            # Distinct tar spellings (./ledger, dir//ledger) can restore to
            # the same file. Compare destinations, including platform casing,
            # before extracting anything rather than silently overwriting it.
            destination = os.path.normcase(name.as_posix())
            if (name.is_absolute() or '..' in name.parts or '\\' in item.name
                    or ':' in item.name or destination in seen or not (item.isfile() or item.isdir())):
                raise ValueError('Unsafe backup archive member')
            seen.add(destination)
        source.extractall(target, filter='data')


def inspect(name, kind='container'):
    return json.loads(run(['docker', kind, 'inspect', name], timeout=20))[0]


def compose_input(path):
    require(path.is_absolute() and path.is_relative_to(DEVNET_ROOT) and path.name == 'compose.json'
            and path == path.resolve(strict=True), 'Use the exact current Devnet Compose file')
    raw = json.loads(path.read_bytes())
    require(raw.get('name') == PROJECT and raw.get('services', {}).get('app', {}).get('environment', {}).get('SOLANA_CLUSTER') == 'devnet',
            'Compose must explicitly identify the funded-vip-devnet project and Devnet application')
    return raw


def service_environment(value):
    entries = [tuple(item.split('=', 1)) for item in value]
    require(all(len(item) == 2 for item in entries) and len(dict(entries)) == len(entries), 'Ambiguous running environment')
    return dict(entries)


def identity(path):
    info = path.stat(follow_symlinks=False)
    require(not stat.S_ISLNK(info.st_mode) and path == path.resolve(strict=True), 'Backup path contains a symbolic link')
    return info.st_dev, info.st_ino


def runtime_mounts(service, row, settings, config):
    expected = {}
    for volume in settings.get('volumes', []):
        require(volume.get('type') == 'volume' and service in FINANCIAL_MOUNTS and volume.get('target') == FINANCIAL_MOUNTS[service]
                and not volume.get('read_only') and not expected and not volume.get('volume'), 'Unreviewed Compose financial mount')
        name = config['volumes'][volume['source']]['name']
        require(name.startswith('funded_vip_devnet_'), 'Financial volumes must belong to Devnet')
        defined = inspect(name, 'volume')
        require(defined['Name'] == name and defined['Driver'] == 'local' and not defined.get('Options'), 'Unexpected named volume driver or alias')
        expected[volume['target']] = ('volume', Path(defined['Mountpoint']), True, name)
    for secret in settings.get('secrets', []):
        definition = config['secrets'][secret['source']]
        source = Path(definition['file'])
        target = PurePosixPath('/run/secrets') / secret.get('target', secret['source'])
        require(source.is_relative_to(DEVNET_ROOT) and target.parent == PurePosixPath('/run/secrets')
                and str(target) not in expected, 'Unreviewed Devnet secret mount')
        expected[str(target)] = ('bind', source, False, None)
    actual = {m['Destination']: (m['Type'], Path(m['Source']), m['RW'], m.get('Name')) for m in row['Mounts']}
    require(len(actual) == len(row['Mounts']) and expected == actual, 'Running mounts do not match the resolved Devnet Compose')
    if service in FINANCIAL_MOUNTS:
        require(FINANCIAL_MOUNTS[service] in actual and actual[FINANCIAL_MOUNTS[service]][1].is_dir(), 'Financial data directory missing')
    return actual


def database_query(container, sql, restored=False, timeout=30):
    prefix = ['docker', 'exec', container]
    args = ['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'restore', '-At', '-c', sql] if restored else [
        'sh', '-c', 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -c "$1"', 'sh', sql]
    return run(prefix + args, text=True, timeout=timeout).strip()


def fingerprints(container, restored=False):
    tables = database_query(container, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename", restored).splitlines()
    require(tables, 'PostgreSQL restore has no public tables')
    return {table: database_query(container,
        "SELECT count(*)::text || ':' || md5(COALESCE(string_agg(row_to_json(r)::text, E'\\n' "
        "ORDER BY row_to_json(r)::text),'')) FROM public.\"" + table.replace('"', '""') + '" AS r', restored) for table in tables}


def inspect_target(compose_path, output):
    compose_input(compose_path)
    compose_stamp = (identity(compose_path), digest(compose_path))
    require(os.name != 'posix' or compose_path.stat().st_mode & 0o077 == 0, 'Resolved Compose must be private')
    require(output.is_absolute() and output == output.resolve() and not output.exists()
            and output.parent.is_dir(), 'Select a new output directory')
    command = ['docker', 'compose', '--project-name', PROJECT, '-f', str(compose_path), 'config']
    cfg = json.loads(run(command + ['--format', 'json'], timeout=30))
    require(cfg.get('name') == PROJECT and RUNNING_ROLES <= cfg['services'].keys(), 'Unreviewed Devnet Compose topology')
    hashes = dict(line.split() for line in run(command + ['--hash', '*'], text=True, timeout=30).splitlines())
    names = {service: f'{PROJECT}-{service}-1' for service in RUNNING_ROLES}
    running = run(['docker', 'ps', '--filter', 'label=com.docker.compose.project=' + PROJECT,
                   '--format', '{{.Names}}'], text=True, timeout=20).splitlines()
    require(set(running) == set(names.values()), 'Unreviewed running Devnet writers or missing services')
    roles = {service: inspect(names[service]) for service in sorted(names)}
    require(cfg['services']['tunnel']['network_mode'] == 'service:app', 'Compose tunnel must share its app network namespace')
    require(SHA.fullmatch(roles['app']['Id']), 'Unexpected running Devnet app identity')
    hashes['tunnel'] = devnet_backup_tunnel.runtime_config_hash(command[:-1], roles['app'], roles['tunnel'], run)
    revision = cfg['services']['app']['environment']['FUNDED_BUILD_ID']
    app_image = cfg['services']['app']['image']
    signer = cfg['services']['price-signer']
    signer_revision = signer['labels']['org.opencontainers.image.revision']
    require(REVISION.fullmatch(revision) and REVISION.fullmatch(signer_revision)
            and signer['image'] != app_image, 'Separate immutable application and price-signer identities required')
    for image, configured_revision in [(app_image, revision), (signer['image'], signer_revision)]:
        require(IMAGE.fullmatch(image), 'Service must use a local immutable image')
        pinned = inspect(image, 'image')
        require(pinned['Id'] == image and pinned['Config']['Labels']['org.opencontainers.image.revision'] == configured_revision
                and service_environment(pinned['Config']['Env']).get('FUNDED_BUILD_ID') == configured_revision,
                'Immutable image has a different approved build')
    database_image = cfg['services']['db']['image']
    require(IMAGE.fullmatch(database_image), 'PostgreSQL must use a local immutable image')
    db_image = inspect(database_image, 'image')
    require(db_image['Id'] == database_image and set(db_image['Config']['Volumes'] or []) == {FINANCIAL_MOUNTS['db']},
            'PostgreSQL image needs an unreviewed data mount')
    ids, endpoints, stamps = {}, {}, {}
    for service, row in roles.items():
        settings = cfg['services'][service]
        labels = row['Config']['Labels']
        require(labels.get('com.docker.compose.project') == PROJECT and labels.get('com.docker.compose.service') == service
                and SHA.fullmatch(row['Id']) and row['State']['Running'], 'Unexpected running Devnet container identity')
        if service not in {*WRITERS, 'db', 'tunnel'}:
            continue
        config_file = Path(labels['com.docker.compose.project.config_files'])
        require(config_file.is_relative_to(DEVNET_ROOT) and config_file.name == 'compose.json'
                and (service not in {*APP_ROLES, 'tunnel'} or config_file == compose_path), 'Runtime is detached from the current Devnet Compose')
        health = row['State'].get('Health')
        require(SHA.fullmatch(hashes[service]) and labels.get('com.docker.compose.config-hash') == hashes[service]
                and ((health or {}).get('Status') == 'healthy' or service == 'tunnel' and health is None), 'Devnet service config or health differs')
        image = settings['image']
        require(IMAGE.fullmatch(image) and row['Image'] == row['Config']['Image'] == image, 'Service must use the exact local immutable image')
        env = service_environment(row['Config']['Env'])
        expected_env = settings.get('environment', {})
        require(all(env.get(name) == str(value).replace('$$', '$') for name, value in expected_env.items())
                and env.get('SOLANA_CLUSTER', 'devnet') == 'devnet' and env.get('VITE_ALLOW_MAINNET', 'false') == 'false',
                'Runtime environment differs from the reviewed Devnet Compose')
        if service in WRITERS:
            expected_revision = signer_revision if service == 'price-signer' else revision
            require(labels.get('org.opencontainers.image.revision') == expected_revision
                    and env.get('FUNDED_BUILD_ID') == expected_revision
                    and (service == 'price-signer' or image == app_image and env.get('SOLANA_CLUSTER') == 'devnet'),
                    'Application/worker or independent signer build differs')
        mounts = runtime_mounts(service, row, settings, cfg)
        if service in FINANCIAL_MOUNTS:
            endpoints[service] = mounts[FINANCIAL_MOUNTS[service]]
        ids[service] = row['Id']
        stamps[service] = devnet_backup_tunnel.service_stamp(row, identity)
    tunnel_namespace = devnet_backup_tunnel.shared_namespace(roles['app'], roles['tunnel'])
    require(len({entry[3] for entry in endpoints.values()}) == len(FINANCIAL_MOUNTS)
            and len({identity(entry[1]) for entry in endpoints.values()}) == len(FINANCIAL_MOUNTS), 'Financial volumes alias')
    other_mounts = [Path(mount['Source']).resolve() for service in RUNNING_ROLES - {*WRITERS, 'db'}
                    for mount in roles[service]['Mounts']]
    require(not any(path.is_relative_to(value[1]) or value[1].is_relative_to(path)
                    for path in other_mounts for value in endpoints.values()), 'Another Devnet service shares financial storage')
    frontend = json.loads(run(['docker', 'exec', ids['app'], 'cat', '/app/dist/build-settings.json'], timeout=20))
    require(frontend.get('cluster') == 'devnet' and frontend.get('mainnetEnabled') is False, 'Active frontend is not Devnet-only')
    require(cfg['services']['app']['environment']['AUTOMATIC_REWARD_STORE_PATH'] == '/app/data/' + REWARD_LEDGER
            and signer['environment']['PRICE_SIGNER_JOURNAL'] == '/state/' + PRICE_JOURNAL, 'Reward or signer journal path differs')
    files = {name: endpoints[name][1] for name in ('app', 'price-signer')}
    require((files['app'] / REWARD_LEDGER).is_file(), 'Reward ledger is missing')
    require(all(not output.is_relative_to(item[1]) for item in endpoints.values()), 'Backup output cannot be inside a financial volume')
    sizes = sum(path.stat().st_size for name, root in files.items() for path in tree_files(root, active_reward=name == 'app'))
    db_size = int(database_query(ids['db'], 'SELECT pg_database_size(current_database())'))
    require(0 < db_size < RESTORE_BYTES and shutil.disk_usage(output.parent).free > 2 * (db_size + sizes),
            'Insufficient existing restore capacity; do not stop writers')
    require((identity(compose_path), digest(compose_path)) == compose_stamp, 'Compose changed during backup admission')
    return {'revision': revision, 'appImage': app_image, 'priceSignerRevision': signer_revision,
            'priceSignerImage': signer['image'], 'databaseImage': database_image, 'databaseBytes': db_size,
            'financialFileBytes': sizes, 'ids': ids, 'stamps': stamps, 'files': files, 'composeStamp': compose_stamp,
            'tunnelNamespace': tunnel_namespace}


def lock_file(path, create=False):
    fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT if create else 0), 0o600)
    return os.fdopen(fd, 'r+')


def verify_lock(path, stream):
    handle = os.fstat(stream.fileno())
    require(stat.S_ISREG(handle.st_mode) and identity(path) == (handle.st_dev, handle.st_ino), 'Devnet lock identity changed')


def admitted_identity(target):
    return target['ids'], target['stamps'], target['composeStamp'], target['tunnelNamespace']


def error_record(error):
    frames = traceback.extract_tb(error.__traceback__)
    return {'errorType': type(error).__name__, 'line': frames[-1].lineno if frames else None,
            'exitCode': getattr(error, 'returncode', None)}


def failure_info(error):
    result = error_record(error)
    previous = error.__cause__ or error.__context__
    if previous is not None and previous is not error:
        result['previousError'] = error_record(previous)
    return result


def stop_writers(ids):
    for roles in (APP_ROLES[:3], ['app'], ['price-signer']):
        run(['docker', 'stop', '--timeout', '60', *(ids[role] for role in roles)], timeout=120)
        for role in roles:
            row = inspect(ids[role])
            state = row['State']
            require(row['Id'] == ids[role] and not state['Running'] and not state.get('OOMKilled')
                    and state['ExitCode'] in (0, 143), 'A writer did not stop cleanly; preserve its originals')


def resume_writers(ids):
    errors = {}
    for role in reversed(WRITERS):
        try:
            # Start the reviewed container by ID without recreating it.
            run(['docker', 'start', ids[role]], timeout=30)
        except Exception as error:
            errors[role] = failure_info(error)
    expires = time.monotonic() + 180
    pending = set(WRITERS)
    while pending and time.monotonic() < expires:
        for role in list(pending):
            try:
                row = inspect(ids[role])
                if row['Id'] == ids[role] and row['State']['Running'] and row['State'].get('Health', {}).get('Status') == 'healthy':
                    pending.remove(role)
            except Exception as error:
                errors.setdefault(role, failure_info(error))
        if pending:
            time.sleep(1)
    return errors, sorted(pending)


def create_backup(compose_path, output):
    compose_input(compose_path)
    first = inspect_target(compose_path, output)
    import fcntl  # Host operation is Linux-only; pure archive checks are portable.
    os.umask(0o077)
    release_lock = DEVNET_ROOT / 'release.lock'
    backup_lock = DEVNET_ROOT / 'backup.lock'
    with lock_file(release_lock) as release:
        verify_lock(release_lock, release)
        fcntl.flock(release, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with lock_file(backup_lock, create=True) as guard:
            verify_lock(backup_lock, guard)
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
            target = inspect_target(compose_path, output)
            require(admitted_identity(first) == admitted_identity(target), 'Devnet identities changed before backup')
            verify_lock(release_lock, release)
            verify_lock(backup_lock, guard)
            output.mkdir(mode=0o700, parents=False, exist_ok=False)
            return execute_backup(target, output)


def save_report(output, report):
    temp = output / ('.verification-' + uuid.uuid4().hex + '.tmp')
    with temp.open('x') as stream:
        json.dump(report, stream, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    temp.replace(output / 'verification.json')
    if os.name == 'posix':
        fd = os.open(output, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def write_snapshot(target, output, report):
    ids = target['ids']
    stop_writers(ids)
    manifests = {name: tree_manifest(path) for name, path in target['files'].items()}
    require(REWARD_LEDGER in manifests['app'], 'Reward ledger is missing from stopped snapshot')
    with (output / 'database.dump').open('xb') as stream:
        subprocess.run(['docker', 'exec', ids['db'], 'sh', '-c',
                        'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom'],
                       stdout=stream, stderr=subprocess.PIPE, check=True, timeout=90)
    counts = fingerprints(ids['db'])
    for service, source in target['files'].items():
        files = manifests[service]
        archive = output / (service + '.tar.gz')
        with tarfile.open(archive, 'x:gz') as tar:
            for name in files:
                tar.add(source / name, arcname=name, recursive=False)
        require(tree_manifest(source) == files, 'Paused data changed during backup')
        report['filesystem'][service] = {'files': len(files), 'manifest': files}
    report.update(consistentStoppedSnapshot=True, databaseFingerprints=counts)
    return counts


def restore_database(target, output, counts):
    restore_name = f'{PROJECT}-restore-{uuid.uuid4().hex}'
    label = 'funded.devnet-restore=' + restore_name
    restore_id = None
    try:
        restore_id = run(['docker', 'create', '--pull', 'never', '--name', restore_name, '--label', label,
             '--network', 'none', '--read-only', '--memory', '512m', '--cpus', '1',
             '--memory-swap', '512m', '--tmpfs', FINANCIAL_MOUNTS['db'] + ':rw,size=384m',
             '--tmpfs', '/var/run/postgresql:rw', '--tmpfs', '/tmp:rw', '-e', 'PGDATA=' + FINANCIAL_MOUNTS['db'],
             '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=restore', target['databaseImage']], text=True, timeout=30).strip()
        require(SHA.fullmatch(restore_id), 'Isolated restore registration returned an invalid ID')
        row = inspect(restore_id)
        host = row['HostConfig']
        require(row['Config']['Labels']['funded.devnet-restore'] == restore_name and row['Image'] == target['databaseImage']
                and host['NetworkMode'] == 'none' and not host['PortBindings'] and host['ReadonlyRootfs']
                and host['Memory'] == host['MemorySwap'] == 512 * 1024 * 1024 and host['NanoCpus'] == 1_000_000_000
                and host['Tmpfs'][FINANCIAL_MOUNTS['db']] == 'rw,size=384m' and all(m['Type'] == 'tmpfs' for m in row['Mounts']),
                'Restore database must use only bounded isolated storage')
        run(['docker', 'start', restore_id], timeout=30)
        ready_by = time.monotonic() + 30
        remaining = lambda: max(0, ready_by - time.monotonic())
        while remaining() > 0:
            try:
                ready = subprocess.run(['docker', 'exec', restore_id, 'pg_isready', '-U', 'postgres', '-d', 'restore'],
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=min(5, remaining())).returncode == 0
                # The temporary init postmaster also answers over its socket.
                if (ready and run(['docker', 'exec', restore_id, 'cat', '/proc/1/comm'], text=True, timeout=min(5, remaining())).strip() == 'postgres'
                        and database_query(restore_id, 'SELECT current_database()', True, timeout=min(5, remaining())) == 'restore'):
                    break
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                pass
            time.sleep(min(1, remaining()))
        else:
            raise ValueError('Isolated restore database did not start')
        with (output / 'database.dump').open('rb') as stream:
            subprocess.run(['docker', 'exec', '-i', restore_id, 'pg_restore', '-U', 'postgres', '-d', 'restore',
                            '--no-owner', '--no-privileges', '--exit-on-error'], stdin=stream,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=90)
        require(fingerprints(restore_id, True) == counts, 'Restored database row fingerprints differ')
    finally:
        matches = run(['docker', 'ps', '--all', '--quiet', '--no-trunc', '--filter', 'label=' + label], text=True, timeout=20).splitlines()
        require(len(matches) <= 1, 'Ambiguous isolated restore cleanup identities')
        if matches:
            row = inspect(matches[0])
            require(row['Config']['Labels']['funded.devnet-restore'] == restore_name, 'Isolated restore identity changed')
            require(restore_id is None or row['Id'] == restore_id, 'Isolated restore container ID changed')
            run(['docker', 'rm', '--force', '--volumes', row['Id']], timeout=30)


def public_target(target):
    return {key: target[key] for key in ('revision', 'appImage', 'priceSignerRevision', 'priceSignerImage', 'databaseImage',
                                          'databaseBytes', 'financialFileBytes')}


def execute_backup(target, output):
    report = {'schemaVersion': 2, 'cluster': 'devnet', 'project': PROJECT, **public_target(target),
              'status': 'quiescence-pending', 'writerIds': {role: target['ids'][role] for role in WRITERS},
              'startedAt': int(time.time()), 'artifacts': {}, 'filesystem': {}}
    try:
        save_report(output, report)
        try:
            counts = write_snapshot(target, output, report)
        except BaseException as error:
            report['snapshotError'] = failure_info(error)
            raise
        finally:
            resume_errors, pending = resume_writers(target['ids'])
            report.update(writersResumed=not pending, resumeErrors=resume_errors, unhealthyWriters=pending)
            try:
                report['tunnelRefreshed'] = devnet_backup_tunnel.refresh_tunnel(target, inspect, run, identity)
                report['tunnelNamespaceVerified'] = True
            except Exception as error:
                report.update(tunnelNamespaceVerified=False, tunnelError=failure_info(error))
            save_report(output, report)
        require(report['writersResumed'] and not report['resumeErrors'], 'One or more writers did not resume cleanly')
        require(report['tunnelNamespaceVerified'], 'Devnet tunnel namespace verification failed')
        for name in ('database.dump', 'app.tar.gz', 'price-signer.tar.gz'):
            path = output / name
            report['artifacts'][name] = {'sha256': digest(path), 'bytes': path.stat().st_size}
        for service in target['files']:
            restored = output / ('restored-' + service)
            restored.mkdir(mode=0o700)
            safe_extract(output / (service + '.tar.gz'), restored)
            require(tree_manifest(restored) == report['filesystem'][service]['manifest'], 'Restored file hashes differ')
        restore_database(target, output, counts)
        report.update(status='passed-isolated-restore', tables=len(counts), rows=sum(int(n.split(':')[0]) for n in counts.values()),
                      filesystemHashesMatched=True, databaseRowsMatched=True, noPublicRestorePorts=True, finishedAt=int(time.time()))
        save_report(output, report)
    except BaseException as error:
        report.update(status='failed', failure=failure_info(error), finishedAt=int(time.time()))
        save_report(output, report)
        raise
    return {k: v for k, v in report.items() if k not in ('databaseFingerprints', 'filesystem')}


def interrupt(signum, _frame):
    raise InterruptedError(f'Backup interrupted by signal {signum}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', choices=[PROJECT], default=PROJECT)
    parser.add_argument('--compose', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--preflight', action='store_true', help='Check the running Devnet backup target without locking, writing or stopping services')
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, interrupt)
    try:
        compose_path, output = args.compose.absolute(), args.output.absolute()
        if args.preflight:
            target = inspect_target(compose_path, output)
            print(json.dumps({'status': 'preflight-passed', 'project': PROJECT, **public_target(target)}))
        else:
            print(json.dumps(create_backup(compose_path, output)))
    except (Exception, KeyboardInterrupt) as error:
        # Subprocess errors and JSON contents can contain runtime credentials.
        failure = {'status': 'failed', **failure_info(error),
                   'action': 'Inspect private backup state and service health before retrying.'}
        print(json.dumps(failure))
        raise SystemExit(1)
