#!/usr/bin/env python3
"""Runs ON the server. Switches the funded-vip-devnet stack to a freshly built revision.

Usage: activate-remote.py <full-revision> [--gateway] [--tag NAME] [--env KEY=VALUE ...]
  - Copies the compose file the RUNNING app container uses (the current chain tip), swaps the image
    and FUNDED_BUILD_ID of app, fee-collector, buyback-worker and agency-buyback-worker, optionally the
    rpc-gateway image (--gateway), and applies --env overrides to the app (and fee-collector when the
    key already exists there). The new file is /opt/funded-vip-devnet/<rev8>[-tag]/compose.json.
  - Recreates only those services (--no-deps --no-build --pull never), then force-recreates the tunnel.
  - Proves the Mainnet richpad-* containers were not touched (same id + StartedAt before and after).
Never prints environment values.
"""
import json, os, subprocess, sys

args = sys.argv[1:]
if not args or len(args[0]) != 40:
    sys.exit(__doc__)
rev = args.pop(0)
gateway = '--gateway' in args
tag = args[args.index('--tag') + 1] if '--tag' in args else ''
overrides = {}
if '--env' in args:
    i = args.index('--env')
    for item in args[i + 1:]:
        if item.startswith('--'): break
        k, v = item.split('=', 1); overrides[k] = v
base = '/opt/funded-vip-devnet'
def sh(*cmd): return subprocess.check_output(cmd).decode()
def image(tag): return json.loads(sh('docker', 'image', 'inspect', tag))[0]['Id']

names = [n for n in sh('docker', 'ps', '--format', '{{.Names}}').split() if n.startswith('richpad-')]
snap = lambda: {n: sh('docker', 'inspect', '-f', '{{.Id}} {{.State.StartedAt}}', n) for n in names}
before = snap()

tip = sh('docker', 'inspect', '-f', '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
         'funded-vip-devnet-app-1').strip()
assert tip.startswith(base + '/') and tip.endswith('compose.json'), 'unexpected compose tip: ' + tip
cfg = json.load(open(tip))
app_img = image('funded-vip-devnet:' + rev)
for name in ['app', 'fee-collector', 'buyback-worker', 'agency-buyback-worker']:
    s = cfg['services'][name]; s['image'] = app_img; s['labels']['org.opencontainers.image.revision'] = rev
    if 'FUNDED_BUILD_ID' in s.get('environment', {}): s['environment']['FUNDED_BUILD_ID'] = rev
if gateway:
    g = cfg['services']['rpc-gateway']; g['image'] = image('funded-vip-devnet-gateway:' + rev[:8])
    g['labels']['org.opencontainers.image.revision'] = rev
for k, v in overrides.items():
    for name in ['app', 'fee-collector']:
        env = cfg['services'][name]['environment']
        if name == 'app' or k in env: env[k] = v

out = f"{base}/{rev[:8]}" + (f"-{tag}" if tag else ""); os.makedirs(out, exist_ok=True)
json.dump(cfg, open(out + '/compose.json', 'w'), indent=2); os.chmod(out + '/compose.json', 0o600)
c = ['docker', 'compose', '-p', 'funded-vip-devnet', '-f', out + '/compose.json']
subprocess.check_call(c + ['config', '--quiet'])
up = c + ['up', '-d', '--no-deps', '--no-build', '--pull', 'never']
if gateway: subprocess.check_call(up + ['rpc-gateway'])
subprocess.check_call(up + ['app', 'fee-collector', 'buyback-worker', 'agency-buyback-worker'])
subprocess.check_call(up + ['--force-recreate', 'tunnel'])
if gateway:  # workers hold stale connections to the old gateway container
    subprocess.check_call(['docker', 'restart', 'funded-vip-devnet-fee-collector-1', 'funded-vip-devnet-buyback-worker-1',
                           'funded-vip-devnet-agency-buyback-worker-1'], stdout=subprocess.DEVNULL)
print('compose', out + '/compose.json', '(from', tip + ')')
print('done; richpad-* containers unchanged:', before == snap(), f'({len(names)} containers)')
