"""Exact Devnet connector identity and shared app network namespace checks."""
import json
from pathlib import Path


def service_stamp(row, identity):
    labels = row['Config']['Labels']
    return (row['Id'], row['Image'], row['State']['StartedAt'], labels['com.docker.compose.project.config_files'],
            labels['com.docker.compose.config-hash'], {mount['Destination']: identity(Path(mount['Source'])) for mount in row['Mounts']})


def network_namespace(row):
    pid = row['State']['Pid']
    if type(pid) is not int or pid <= 0 or not row['State']['Running']:
        raise ValueError('Devnet app or tunnel process is unavailable')
    info = (Path('/proc') / str(pid) / 'ns' / 'net').stat()
    return info.st_dev, info.st_ino


def require_app_attachment(app, tunnel):
    if tunnel['HostConfig']['NetworkMode'] != 'container:' + app['Id']:
        raise ValueError('Devnet tunnel is not bound to the exact app container')


def runtime_config_hash(compose, app, tunnel, run):
    require_app_attachment(app, tunnel)
    # Compose resolves service:app to the full container ID before computing
    # the create-time service hash. Overlay only that transformation in memory.
    overlay = {'services': {'tunnel': {'network_mode': 'container:' + app['Id']}}}
    role, digest = run(compose + ['-f', '-', 'config', '--hash', 'tunnel'],
                       input=json.dumps(overlay), text=True, timeout=30).split()
    if role != 'tunnel':
        raise ValueError('Compose tunnel runtime hash could not be determined')
    return digest


def shared_namespace(app, tunnel):
    require_app_attachment(app, tunnel)
    namespace = network_namespace(app)
    if network_namespace(tunnel) != namespace:
        raise ValueError('Devnet tunnel has not joined the current app network namespace')
    return namespace


def refresh_tunnel(target, inspect, run, identity):
    def read():
        rows = [inspect(target['ids'][role]) for role in ('app', 'tunnel')]
        for role, row in zip(('app', 'tunnel'), rows):
            actual, expected = service_stamp(row, identity), target['stamps'][role]
            if (actual[:2], actual[3:]) != (expected[:2], expected[3:]):
                raise ValueError('Devnet app or tunnel identity changed during backup')
        require_app_attachment(*rows)
        return rows

    app, tunnel = read()
    app_start = app['State']['StartedAt']
    app_namespace = network_namespace(app)
    refreshed = app_start != target['stamps']['app'][2] or app_namespace != target['tunnelNamespace']
    if refreshed:
        tunnel_start = tunnel['State']['StartedAt']
        run(['docker', 'restart', '--timeout', '10', tunnel['Id']], timeout=30)
        app, current_tunnel = read()
        if app['State']['StartedAt'] != app_start or current_tunnel['State']['StartedAt'] == tunnel_start:
            raise ValueError('Devnet app or tunnel did not retain the refreshed process identity')
        tunnel = current_tunnel
    shared_namespace(app, tunnel)
    return refreshed
