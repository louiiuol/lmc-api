"""Validate the resolved Compose config without persisting or displaying secrets."""
import hashlib
import json
import subprocess
import sys


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def check_runtime(api):
    current = json.loads(subprocess.check_output(['docker', 'inspect', 'lmc-api-api-1']))[0]
    actual = dict(entry.split('=', 1) for entry in current['Config']['Env'])
    require(all(actual.get(key) == str(value) for key, value in api['environment'].items()),
            'Production environment drift')
    require(any(mount.get('Name') == 'lmc-api_uploads'
                and mount['Destination'] == '/home/node/app/uploads' for mount in current['Mounts']),
            'Production uploads mount mismatch')


def fingerprint(config, target, image):
    staging = target == 'staging'
    project = 'lmc-api-staging' if staging else 'lmc-api'
    api = config['services']['api']
    env = api['environment']
    require(config['name'] == project, 'Unexpected Compose project')
    require(api.get('build') is None and api['image'] == image, 'Unexpected image or build')
    require(str(env['PRODUCTION']).lower() == str(not staging).lower(), 'Unexpected production mode')
    require(str(env['DATABASE_SYNC']).lower() == str(staging).lower(), 'Unexpected schema sync mode')
    require(env['DATABASE_HOST'] == 'mysql' and env['DATABASE_NAME'] == ('lmc_staging' if staging else 'lmc'),
            'Unexpected database')
    if staging:
        require(env['SMTP_HOST'] == 'mailpit' and env.get('MAIL_PROVIDER', 'smtp') == 'smtp'
                and not env.get('BREVO_API_KEY'), 'Staging must use Mailpit only')
    else:
        require(env['MAIL_PROVIDER'] == 'brevo' and env.get('BREVO_API_KEY'), 'Production must use Brevo')
        require(env['API_HOST_FULL'] == 'https://lmc.louiiuol.dev'
                and env['WEB_UI_URL'] == 'https://www.methode-claire.fr/#/', 'Unexpected production URLs')
    require({key: value['name'] for key, value in config['volumes'].items()} ==
            {'mysql-data': f'{project}_mysql-data', 'uploads': f'{project}_uploads'}, 'Unexpected volumes')
    require(len(api['ports']) == 1, 'Unexpected API ports')
    port = api['ports'][0]
    require(port['host_ip'] == '127.0.0.1' and str(port['published']) == ('3334' if staging else '3333')
            and port['target'] == 3333, 'Unexpected API binding')
    del api['image']  # all other settings must stay identical between releases
    return hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()


if __name__ == '__main__':
    config = json.load(sys.stdin)
    if sys.argv[1:] == ['runtime']:
        check_runtime(config['services']['api'])
    elif len(sys.argv) == 3 and sys.argv[1] in ('staging', 'production'):
        print(fingerprint(config, sys.argv[1], sys.argv[2]))
    else:
        raise SystemExit('Invalid configuration check')
