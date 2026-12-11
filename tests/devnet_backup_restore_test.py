import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('backup', Path(__file__).parents[1] / 'scripts/devnet-backup-restore.py')
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class BackupArchiveTests(unittest.TestCase):
    def test_destination_casing_matches_the_restore_platform(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                for name, data in [('Ledger.json', b'upper'), ('ledger.json', b'lower')]:
                    item = tarfile.TarInfo(name)
                    item.size = len(data)
                    stream.addfile(item, io.BytesIO(data))
            target = root / 'restored'
            if os.path.normcase('Ledger.json') == os.path.normcase('ledger.json'):
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, target)
                self.assertFalse(target.exists())
            else:
                backup.safe_extract(archive, target)
                self.assertEqual((target / 'Ledger.json').read_bytes(), b'upper')
                self.assertEqual((target / 'ledger.json').read_bytes(), b'lower')

    def test_alias_members_cannot_overwrite_one_restored_destination(self):
        for names in [('ledger.json', './ledger.json'), ('dir/ledger.json', 'dir//ledger.json')]:
            with self.subTest(names=names), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'copy.tar'
                target = root / 'restored'
                with tarfile.open(archive, 'w') as stream:
                    for name, data in zip(names, [b'original-synthetic-attempt', b'older-synthetic-copy']):
                        item = tarfile.TarInfo(name)
                        item.size = len(data)
                        stream.addfile(item, io.BytesIO(data))
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, target)
                self.assertFalse(target.exists(), 'Reject the entire archive before extracting its first file')

    def test_docker_style_root_and_dot_prefixed_member_remain_valid(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                item = tarfile.TarInfo('.')
                item.type = tarfile.DIRTYPE
                stream.addfile(item)
                item = tarfile.TarInfo('./ledger.json')
                data = b'{"version":2}'
                item.size = len(data)
                stream.addfile(item, io.BytesIO(data))
            target = root / 'restored'
            backup.safe_extract(archive, target)
            self.assertEqual((target / 'ledger.json').read_bytes(), data)

    def test_exact_duplicate_members_are_rejected_before_any_extraction(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            archive = root / 'copy.tar'
            with tarfile.open(archive, 'w') as stream:
                for _ in range(2):
                    item = tarfile.TarInfo('ledger.json')
                    item.size = 2
                    stream.addfile(item, io.BytesIO(b'{}'))
            target = root / 'restored'
            with self.assertRaises(ValueError):
                backup.safe_extract(archive, target)
            self.assertFalse(target.exists())

    def test_archives_cannot_escape_or_link_to_live_data(self):
        for name, kind in [('../outside', tarfile.REGTYPE), ('/absolute', tarfile.REGTYPE),
                           ('..\\outside', tarfile.REGTYPE), ('C:/outside', tarfile.REGTYPE),
                           ('ledger', tarfile.SYMTYPE), ('ledger', tarfile.LNKTYPE)]:
            with self.subTest(name=name, kind=kind), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                archive = root / 'test.tar'
                with tarfile.open(archive, 'w') as stream:
                    item = tarfile.TarInfo(name)
                    item.type = kind
                    item.linkname = '/live'
                    stream.addfile(item)
                with self.assertRaises(ValueError):
                    backup.safe_extract(archive, root / 'restored')

    def test_hashes_match_restored_files_and_refuse_unfinished_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / 'source'
            source.mkdir()
            (source / 'ledger.json').write_text('{"version":2}')
            archive = root / 'test.tar'
            with tarfile.open(archive, 'w') as stream:
                stream.add(source / 'ledger.json', arcname='ledger.json')
            target = root / 'restore'
            backup.safe_extract(archive, target)
            self.assertEqual(backup.tree_manifest(source), backup.tree_manifest(target))
            (source / 'ledger.json.lock').touch()
            with self.assertRaises(ValueError):
                backup.tree_manifest(source)


class BackupAdmissionTests(unittest.TestCase):
    def runtime(self, root):
        project = 'funded-vip-devnet'
        path = root / 'current' / 'compose.json'
        path.parent.mkdir()
        old_path = root / 'older' / 'compose.json'
        output = root / 'new-backup'
        roles = ['app', 'fee-collector', 'buyback-worker', 'agency-buyback-worker', 'price-signer', 'db',
                 'rpc-cache', 'rpc-gateway', 'tunnel']
        mounts = {'app': '/app/data', 'price-signer': '/state', 'db': '/var/lib/postgresql/data'}
        app_rev, signer_rev = '1' * 40, '2' * 40
        app_image, signer_image, db_image = ('sha256:' + char * 64 for char in 'abc')
        rows, volumes, hashes = {}, {}, {}
        cfg = {'name': project, 'services': {}, 'volumes': {}, 'secrets': {}}
        for index, role in enumerate(roles):
            revision = signer_rev if role == 'price-signer' else app_rev
            image = {'price-signer': signer_image, 'db': db_image}.get(role, app_image)
            name = f'{project}-{role}-1'
            hashes[role] = str(index + 1) * 64
            labels = {'org.opencontainers.image.revision': revision, 'com.docker.compose.project': project,
                      'com.docker.compose.service': role, 'com.docker.compose.config-hash': hashes[role],
                      'com.docker.compose.project.config_files': str(old_path if role in ('db', 'price-signer') else path)}
            env = {'SOLANA_CLUSTER': 'devnet', 'FUNDED_BUILD_ID': revision}
            if role == 'app':
                env['AUTOMATIC_REWARD_STORE_PATH'] = '/app/data/automatic-rewards.json'
            if role == 'price-signer':
                env = {'PRICE_SIGNER_JOURNAL': '/state/reservations.jsonl'}
            spec = {'image': image, 'labels': {'org.opencontainers.image.revision': revision},
                    'environment': env, 'volumes': []}
            row = {'Id': hashes[role], 'Image': image, 'Config': {'Image': image, 'Labels': labels,
                   'Env': [key + '=' + value for key, value in env.items()]},
                   'State': {'Running': True, 'Health': {'Status': 'healthy'}, 'StartedAt': '2026-12-11T02:45:00Z'}, 'Mounts': []}
            if role == 'price-signer':
                row['Config']['Env'].append('FUNDED_BUILD_ID=' + signer_rev)
            if role in mounts:
                volume = 'funded_vip_devnet_' + role
                destination = root / volume
                destination.mkdir()
                volumes[volume] = {'Name': volume, 'Driver': 'local', 'Options': None, 'Mountpoint': str(destination)}
                cfg['volumes'][role] = {'name': volume}
                spec['volumes'] = [{'source': role, 'type': 'volume', 'target': mounts[role], 'volume': {}}]
                row['Mounts'] = [{'Name': volume, 'Type': 'volume', 'Source': str(destination),
                                  'Destination': mounts[role], 'RW': True}]
            cfg['services'][role] = spec
            rows[name] = row
        cfg['services']['tunnel']['network_mode'] = 'service:app'
        active_tunnel_hash = 'c' * 64
        tunnel = rows[project + '-tunnel-1']
        tunnel['HostConfig'] = {'NetworkMode': 'container:' + rows[project + '-app-1']['Id']}
        tunnel['Config']['Labels']['com.docker.compose.config-hash'] = active_tunnel_hash
        del tunnel['State']['Health']
        ledger = root / 'funded_vip_devnet_app' / 'automatic-rewards.json'
        ledger.write_text('{}')
        path.write_text(json.dumps(cfg))
        path.chmod(0o600)
        images = {image: {'Id': image, 'Config': {'Labels': {'org.opencontainers.image.revision': revision},
                   'Env': ['FUNDED_BUILD_ID=' + revision]}} for image, revision in [(app_image, app_rev), (signer_image, signer_rev)]}
        images[db_image] = {'Id': db_image, 'Config': {'Volumes': {mounts['db']: {}}}}

        def run(args, **options):
            if args[-2:] == ['--format', 'json']:
                return json.dumps(cfg)
            if args[-2:] == ['--hash', '*']:
                return '\n'.join(f'{role} {value}' for role, value in hashes.items())
            if args[-5:] == ['-f', '-', 'config', '--hash', 'tunnel']:
                self.assertEqual(json.loads(options['input']), {'services': {'tunnel': {
                    'network_mode': 'container:' + rows[project + '-app-1']['Id']}}})
                return 'tunnel ' + active_tunnel_hash
            if args[1] == 'ps':
                return '\n'.join(rows)
            if args[-1] == '/app/dist/build-settings.json':
                return json.dumps({'cluster': 'devnet', 'mainnetEnabled': False})
            if args[-1] == 'SELECT pg_database_size(current_database())':
                return '8388608'
            self.fail('Unexpected non-read-only Docker command: ' + str(args[:3]))

        def inspect(name, kind='container'):
            return {'image': images, 'volume': volumes, 'container': rows}[kind][name]

        def probe(target=output):
            with patch.object(backup, 'DEVNET_ROOT', root), patch.object(backup, 'run', side_effect=run), \
                 patch.object(backup, 'inspect', side_effect=inspect), \
                 patch.object(backup.devnet_backup_tunnel, 'network_namespace', return_value=(1, 10)):
                return backup.inspect_target(path, target)

        return cfg, rows, images, path, output, ledger, probe

    def test_current_devnet_project_reaches_read_only_runtime_preflight_without_creating_output(self):
        class ReachedRuntimePreflight(Exception):
            pass

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / 'release' / 'compose.json'
            path.parent.mkdir()
            path.write_text(json.dumps({'name': 'funded-vip-devnet', 'services': {'app': {
                'environment': {'SOLANA_CLUSTER': 'devnet'}
            }}}))
            output = root / 'new-backup'
            with patch.object(backup, 'DEVNET_ROOT', root, create=True), \
                 patch.object(backup, 'inspect_target', side_effect=ReachedRuntimePreflight, create=True), \
                 patch.dict(sys.modules, {'fcntl': object()}):
                with self.assertRaises(ReachedRuntimePreflight):
                    backup.create_backup(path, output)
            self.assertFalse(output.exists())

    def test_current_devnet_admits_the_distinct_signer_and_database_ancestry(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            _, _, _, _, output, ledger, probe = self.runtime(root)
            active = ledger.with_suffix('.json.lock')
            active.write_text('still held')
            found = probe()
            self.assertEqual((found['revision'], found['priceSignerRevision']), ('1' * 40, '2' * 40))
            self.assertEqual(found['files']['app'], ledger.parent)
            self.assertEqual(found['tunnelNamespace'], (1, 10))
            self.assertFalse(output.exists())
            self.assertEqual(active.read_text(), 'still held')
            with self.assertRaisesRegex(ValueError, 'Unresolved ledger lock'):
                backup.tree_manifest(ledger.parent)

    def test_mismatched_runtime_identity_or_storage_refuses_before_output(self):
        for change, message in [
            ('signer-revision', 'independent signer build'), ('mutable-image', 'immutable image'),
            ('runtime-hash', 'config or health'), ('db-mount', 'Running mounts'),
            ('db-output', 'inside a financial volume'), ('older-case-lock', 'Unresolved ledger lock'),
            ('mainnet', 'explicitly identify'), ('foreign-runtime', 'Unexpected running Devnet'),
            ('db-image-volume', 'unreviewed data mount'), ('missing-tunnel', 'missing services'),
            ('tunnel-wrong-app', 'not bound to the exact app'), ('tunnel-wrong-mode', 'must share its app'),
            ('tunnel-hash', 'config or health'), ('tunnel-unhealthy', 'config or health'), ('missing-app-health', 'config or health'),
        ]:
            with self.subTest(change=change), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                cfg, rows, images, path, output, ledger, probe = self.runtime(root)
                signer = rows['funded-vip-devnet-price-signer-1']
                app = rows['funded-vip-devnet-app-1']
                db = rows['funded-vip-devnet-db-1']
                if change == 'signer-revision':
                    signer['Config']['Labels']['org.opencontainers.image.revision'] = '1' * 40
                if change == 'mutable-image':
                    cfg['services']['price-signer']['image'] = 'price-signer:latest'
                if change == 'runtime-hash':
                    signer['Config']['Labels']['com.docker.compose.config-hash'] = '9' * 64
                if change == 'db-mount':
                    db['Mounts'][0]['Source'] = str(ledger.parent)
                if change == 'db-output':
                    output = Path(db['Mounts'][0]['Source']) / 'backup'
                if change == 'older-case-lock':
                    (ledger.parent / 'retained-case-ledger.json.lock').touch()
                if change == 'mainnet':
                    cfg['name'] = 'richpad-mainnet'
                    path.write_text(json.dumps(cfg))
                if change == 'foreign-runtime':
                    app['Config']['Labels']['com.docker.compose.project'] = 'richpad-mainnet'
                if change == 'db-image-volume':
                    images[db['Image']]['Config']['Volumes']['/var/lib/postgresql/other'] = {}
                if change == 'missing-tunnel':
                    del rows['funded-vip-devnet-tunnel-1']
                if change == 'tunnel-wrong-app':
                    rows['funded-vip-devnet-tunnel-1']['HostConfig']['NetworkMode'] = 'container:' + db['Id']
                if change == 'tunnel-wrong-mode':
                    cfg['services']['tunnel']['network_mode'] = 'bridge'
                if change == 'tunnel-hash':
                    rows['funded-vip-devnet-tunnel-1']['Config']['Labels']['com.docker.compose.config-hash'] = db['Id']
                if change == 'tunnel-unhealthy':
                    rows['funded-vip-devnet-tunnel-1']['State']['Health'] = {'Status': 'unhealthy'}
                if change == 'missing-app-health':
                    del app['State']['Health']
                with self.assertRaisesRegex(ValueError, message):
                    probe(output)
                self.assertFalse(output.exists())

    def test_aliased_output_parent_cannot_select_active_database_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            _, rows, _, _, _, _, probe = self.runtime(root)
            database = Path(rows['funded-vip-devnet-db-1']['Mounts'][0]['Source'])
            alias = root / 'alias'
            if os.name == 'nt':
                from _winapi import CreateJunction
                CreateJunction(str(database), str(alias))
            else:
                alias.symlink_to(database, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'Select a new output'):
                probe(alias / 'backup')
            self.assertFalse((database / 'backup').exists())

    def test_refused_cli_invocation_preserves_a_previous_report(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            prior = root / 'verification.json'
            prior.write_bytes(b'{"status":"passed-isolated-restore"}\n')
            result = subprocess.run([sys.executable, str(spec.origin), '--compose', str(root / 'compose.json'),
                                     '--output', str(root)], capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(result.stdout)['status'], 'failed')
            self.assertEqual(prior.read_bytes(), b'{"status":"passed-isolated-restore"}\n')

    def test_failed_report_replacement_keeps_the_previous_checkpoint(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            backup.save_report(root, {'status': 'quiescence-pending'})
            with patch.object(Path, 'replace', side_effect=OSError('fixture replacement failed')):
                with self.assertRaises(OSError):
                    backup.save_report(root, {'status': 'failed'})
            self.assertEqual(json.loads((root / 'verification.json').read_text()), {'status': 'quiescence-pending'})

    def test_partial_stop_keeps_both_error_outcomes_and_attempts_every_original_writer_resume(self):
        target = {'revision': '1' * 40, 'appImage': 'reviewed-app', 'priceSignerRevision': '2' * 40,
                  'priceSignerImage': 'reviewed-signer', 'databaseImage': 'reviewed-db', 'databaseBytes': 10,
                  'financialFileBytes': 10, 'ids': dict.fromkeys(backup.WRITERS)}
        target['ids'] = {role: role + '-id' for role in target['ids']}
        attempts = []
        reports = []

        def run(args, **_):
            if args[:2] == ['docker', 'stop']:
                raise subprocess.CalledProcessError(12, args)
            self.assertEqual(args[:2], ['docker', 'start'])
            attempts.append(args[-1])
            if args[-1] == target['ids']['price-signer']:
                raise subprocess.CalledProcessError(13, args)

        with patch.object(backup, 'run', side_effect=run), \
             patch.object(backup, 'inspect', side_effect=lambda name: {'Id': name, 'State': {'Running': True, 'Health': {'Status': 'healthy'}}}), \
             patch.object(backup.devnet_backup_tunnel, 'refresh_tunnel', return_value=False), \
             patch.object(backup, 'save_report', side_effect=lambda _output, report: reports.append(report.copy())):
            with self.assertRaises(subprocess.CalledProcessError):
                backup.execute_backup(target, Path('unused'))
        self.assertEqual(attempts, [target['ids'][role] for role in reversed(backup.WRITERS)])
        self.assertEqual(reports[-1]['status'], 'failed')
        self.assertEqual(reports[-1]['snapshotError']['exitCode'], 12)
        self.assertEqual(reports[-1]['resumeErrors']['price-signer']['exitCode'], 13)

    def test_partial_snapshot_refreshes_the_retained_tunnel_after_the_app_and_all_writers_resume(self):
        for mode in ['app-restarted', 'app-unchanged', 'tunnel-refresh-failed', 'tunnel-still-stale']:
            with self.subTest(mode=mode):
                ids = {role: role + '-id' for role in [*backup.WRITERS, 'tunnel']}
                target = dict(revision='1' * 40, appImage='app-image', priceSignerRevision='2' * 40,
                              priceSignerImage='signer-image', databaseImage='db-image', databaseBytes=10,
                              financialFileBytes=10, ids=ids, stamps={})
                attempts, reports = [], []
                rows = {name: {'Id': name, 'Image': role + '-image', 'State': {'Running': True, 'StartedAt': 'original',
                        'Pid': index + 10, 'Health': {'Status': 'healthy'}}, 'Config': {'Labels': {
                        'com.docker.compose.project.config_files': '/devnet/compose.json', 'com.docker.compose.config-hash': role,
                        'com.docker.compose.project': 'funded-vip-devnet', 'com.docker.compose.service': role}},
                        'Mounts': []} for index, (role, name) in enumerate(ids.items())}
                tunnel = rows[ids['tunnel']]
                tunnel['HostConfig'] = {'NetworkMode': 'container:' + ids['app']}
                for role, name in ids.items():
                    row = rows[name]
                    target['stamps'][role] = (name, row['Image'], 'original', '/devnet/compose.json', role, {})
                target['tunnelNamespace'] = (1, 1)

                def run(args, **_):
                    action, name = args[1], args[-1]
                    attempts.append((action, name))
                    if action == 'start' and name == ids['app'] and mode != 'app-unchanged':
                        rows[name]['State'].update(StartedAt='restarted', Pid=100)
                    if action == 'restart':
                        if mode == 'tunnel-refresh-failed':
                            raise subprocess.TimeoutExpired(args, 30)
                        tunnel['State']['StartedAt'] = 'restarted'
                        if mode != 'tunnel-still-stale':
                            tunnel['State']['Pid'] = 101

                def inspect(name):
                    return rows[name]

                def stat_namespace(path):
                    pid = int(path.parts[-3])
                    return type('Stat', (), {'st_dev': 1, 'st_ino': 2 if pid >= 100 else 1})()

                with patch.object(backup, 'run', side_effect=run), patch.object(backup, 'inspect', side_effect=inspect), \
                     patch.object(Path, 'stat', autospec=True, side_effect=stat_namespace), \
                     patch.object(backup, 'write_snapshot', side_effect=ValueError('failed after possible app stop')), \
                     patch.object(backup, 'save_report', side_effect=lambda _output, report: reports.append(report.copy())):
                    with self.assertRaises(ValueError):
                        backup.execute_backup(target, Path('unused'))
                expected = [('start', ids[role]) for role in reversed(backup.WRITERS)]
                if mode != 'app-unchanged':
                    expected.append(('restart', ids['tunnel']))
                self.assertEqual(attempts, expected)
                report = reports[-1]
                self.assertTrue(report['writersResumed'])
                failed = mode in ('tunnel-refresh-failed', 'tunnel-still-stale')
                self.assertEqual(report['tunnelNamespaceVerified'], not failed)
                if failed:
                    expected_error = 'TimeoutExpired' if mode == 'tunnel-refresh-failed' else 'ValueError'
                    self.assertEqual(report['tunnelError']['errorType'], expected_error)
                else:
                    self.assertEqual(report['tunnelRefreshed'], mode == 'app-restarted')

    def test_tunnel_does_not_restart_against_an_app_that_failed_to_stay_running(self):
        helper = backup.devnet_backup_tunnel
        app = {'Id': 'app-id', 'Image': 'app-image', 'State': {'Running': False, 'Pid': 0, 'StartedAt': 'restarted'},
               'Config': {'Labels': {'com.docker.compose.project.config_files': '/devnet/compose.json',
                                     'com.docker.compose.config-hash': 'app-hash'}}, 'Mounts': []}
        tunnel = dict(app, Id='tunnel-id', Image='tunnel-image', HostConfig={'NetworkMode': 'container:app-id'})
        rows = {'app-id': app, 'tunnel-id': tunnel}
        target = { 'ids': {'app': 'app-id', 'tunnel': 'tunnel-id'}, 'stamps': {
            role: (*helper.service_stamp(row, Path)[:2], 'original', *helper.service_stamp(row, Path)[3:])
            for role, row in [('app', app), ('tunnel', tunnel)]}, 'tunnelNamespace': (1, 1)}
        with self.assertRaisesRegex(ValueError, 'app or tunnel process is unavailable'):
            helper.refresh_tunnel(target, rows.__getitem__, lambda *_a, **_k: self.fail('Unavailable app must never refresh tunnel'), Path)

    def test_restore_and_exact_cleanup_failures_are_both_retained_without_command_text(self):
        image, container = 'sha256:' + 'b' * 64, 'c' * 64
        labels, attempts = {}, []

        def run(args, **_):
            attempts.append(args)
            if args[1] == 'create':
                labels['funded.devnet-restore'] = args[args.index('--name') + 1]
                self.assertTrue(labels['funded.devnet-restore'].startswith('funded-vip-devnet-restore-'))
                self.assertIn('/var/lib/postgresql/data:rw,size=384m', args)
                self.assertIn('never', args)
                return container
            if args[1] in ('start', 'rm'):
                raise subprocess.CalledProcessError(15 if args[1] == 'start' else 16, 'sensitive fixture')
            self.assertEqual(args[1], 'ps')
            self.assertEqual(args[-1], 'label=funded.devnet-restore=' + labels['funded.devnet-restore'])
            return container

        row = {'Id': container, 'Image': image, 'Config': {'Labels': labels}, 'Mounts': [],
               'HostConfig': {'NetworkMode': 'none', 'PortBindings': {}, 'ReadonlyRootfs': True,
                              'Memory': 512 * 1024 * 1024, 'MemorySwap': 512 * 1024 * 1024,
                              'NanoCpus': 1_000_000_000, 'Tmpfs': {'/var/lib/postgresql/data': 'rw,size=384m'}}}
        with patch.object(backup, 'run', side_effect=run), patch.object(backup, 'inspect', return_value=row):
            with self.assertRaises(subprocess.CalledProcessError) as failure:
                backup.restore_database({'databaseImage': image}, Path('unused'), {})
        self.assertEqual(attempts[-1], ['docker', 'rm', '--force', '--volumes', container])
        info = backup.failure_info(failure.exception)
        self.assertEqual((info['exitCode'], info['previousError']['exitCode']), (16, 15))
        self.assertNotIn('sensitive fixture', json.dumps(info))

    def test_pg_restore_waits_for_final_postgres_after_the_temporary_server_is_ready(self):
        image, container = 'sha256:' + 'b' * 64, 'c' * 64
        labels, probes, restored = {}, [], []

        def run(args, **_):
            if args[1] == 'create':
                labels['funded.devnet-restore'] = args[args.index('--name') + 1]
                return container
            if args[-1] == '/proc/1/comm':
                probes.append('bash' if not probes else 'postgres')
                return probes[-1]
            return container

        def process(args, **_):
            if 'pg_restore' in args:
                restored.append(probes[-1] if probes else None)
            return subprocess.CompletedProcess(args, 0)

        row = {'Id': container, 'Image': image, 'Config': {'Labels': labels}, 'Mounts': [],
               'HostConfig': {'NetworkMode': 'none', 'PortBindings': {}, 'ReadonlyRootfs': True,
                              'Memory': 512 * 1024 * 1024, 'MemorySwap': 512 * 1024 * 1024,
                              'NanoCpus': 1_000_000_000, 'Tmpfs': {'/var/lib/postgresql/data': 'rw,size=384m'}}}
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            (output / 'database.dump').write_bytes(b'synthetic dump fixture')
            with patch.object(backup, 'run', side_effect=run), patch.object(backup, 'inspect', return_value=row), \
                 patch.object(backup.subprocess, 'run', side_effect=process), patch.object(backup.time, 'sleep'), \
                 patch.object(backup, 'database_query', return_value='restore'), patch.object(backup, 'fingerprints', return_value={}):
                backup.restore_database({'databaseImage': image}, output, {})
        self.assertEqual(probes, ['bash', 'postgres'])
        self.assertEqual(restored, ['postgres'])


if __name__ == '__main__':
    unittest.main()
