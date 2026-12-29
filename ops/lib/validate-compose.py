"""Validate the resolved Compose config without persisting or displaying secrets."""
import hashlib
import json
import sys


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def fingerprint(config, target, image):
    require(target == 'staging', 'Unexpected target')
    project = 'lmc-api-staging'
    api = config['services']['api']
    env = api['environment']
    require(config['name'] == project, 'Unexpected Compose project')
    require(api.get('build') is None and api['image'] == image, 'Unexpected image or build')
    require(str(env['PRODUCTION']).lower() == 'false', 'Unexpected production mode')
    require(str(env['DATABASE_SYNC']).lower() == 'true', 'Unexpected schema sync mode')
    require(env['DATABASE_HOST'] == 'mysql' and env['DATABASE_NAME'] == 'lmc_staging',
            'Unexpected database')
    require(env['SMTP_HOST'] == 'mailpit' and env.get('MAIL_PROVIDER', 'smtp') == 'smtp'
            and not env.get('BREVO_API_KEY'), 'Staging must use Mailpit only')
    require({key: value['name'] for key, value in config['volumes'].items()} ==
            {'mysql-data': f'{project}_mysql-data', 'uploads': f'{project}_uploads'}, 'Unexpected volumes')
    require(len(api['ports']) == 1, 'Unexpected API ports')
    port = api['ports'][0]
    require(port['host_ip'] == '127.0.0.1' and str(port['published']) == '3334'
            and port['target'] == 3333, 'Unexpected API binding')
    del api['image']  # all other settings must stay identical between releases
    return hashlib.sha256(json.dumps(config, sort_keys=True).encode()).hexdigest()


if __name__ == '__main__':
    config = json.load(sys.stdin)
    if len(sys.argv) == 3 and sys.argv[1] == 'staging':
        print(fingerprint(config, sys.argv[1], sys.argv[2]))
    else:
        raise SystemExit('Invalid configuration check')
