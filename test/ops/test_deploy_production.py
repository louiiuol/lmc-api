"""Exercise production promotion using fake services only (no Docker daemon)."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / 'ops/deploy-production.sh'
REPO = 'ghcr.io/louiiuol/lmc-api@sha256:'
OLD = REPO + '1' * 64
NEW = REPO + '2' * 64
REV = 'a' * 40

FAKE_DOCKER = r'''#!/usr/bin/env python3
import json, os, pathlib, re, signal, sys
args=sys.argv[1:]; state=pathlib.Path(os.environ['MOCK_STATE']); current=state.read_text()
old=os.environ['MOCK_OLD']; new=os.environ['MOCK_NEW']; stage=os.environ.get('MOCK_STAGE',new)
def image_id(ref): return 'sha256:'+ref.split('@')[-1].split('sha256:')[-1].split('sha-')[-1]
env={'PRODUCTION':'true','DATABASE_SYNC':os.environ.get('MOCK_SYNC','false'),'DATABASE_HOST':'mysql','DATABASE_NAME':'lmc','MAIL_PROVIDER':'brevo','BREVO_API_KEY':'fake-only','API_HOST_FULL':'https://lmc.louiiuol.dev','WEB_UI_URL':'https://www.methode-claire.fr/#/'}
if args[0]=='inspect':
    if args[1]=='lmc-api-staging-api-1':
        print(stage if '.Config.Image' in args[-1] else image_id(stage))
    elif args[1]=='lmc-api-api-1':
        if len(args)==2:
            actual={**env}; actual['WEB_UI_URL']=os.environ.get('MOCK_RUNTIME_URL',env['WEB_UI_URL'])
            print(json.dumps([{'Config':{'Env':[f'{k}={v}' for k,v in actual.items()]},'Mounts':[{'Name':'lmc-api_uploads','Destination':'/home/node/app/uploads'}]}]))
        else: print(image_id(current))
    else: raise AssertionError(args)
elif args[:2]==['image','inspect']:
    print(os.environ.get('MOCK_REVISION','a'*40) if 'revision' in args[-1] else image_id(args[2]))
elif args[:2]==['image','tag']:
    assert args[3].startswith('lmc-api-rollback:sha-')
elif args[0]=='compose':
    assert args[args.index('-p')+1]=='lmc-api'
    ref=re.search(r'^\s*image: (\S+)$',pathlib.Path(args[args.index('compose.prod.yaml')+2]).read_text(),re.M).group(1)
    if 'config' in args:
        print(json.dumps({'name':'lmc-api','services':{'api':{'image':ref,'environment':env,'ports':[{'host_ip':'127.0.0.1','published':'3333','target':3333}]}},'volumes':{'mysql-data':{'name':'lmc-api_mysql-data'},'uploads':{'name':'lmc-api_uploads'}}}))
    elif 'up' in args:
        assert all(flag in args for flag in ['--no-deps','--no-build','--pull','never']) and args[-1]=='api'
        state.write_text(ref)
        with open(os.environ['MOCK_HISTORY'],'a') as f: f.write(ref+'\n')
        if ref==new and os.environ.get('MOCK_KILL')=='1': os.kill(os.getppid(),signal.SIGKILL)
    else: raise AssertionError(args)
else: raise AssertionError(args)
'''
FAKE_CURL = r'''#!/usr/bin/env python3
import os,pathlib,sys
args=sys.argv[1:]; current=pathlib.Path(os.environ['MOCK_STATE']).read_text()
if 'http://127.0.0.1:3334/api/courses' in args:
    if os.environ.get('MOCK_STAGE_HEALTH')=='fail': sys.exit(22)
else:
    assert 'http://127.0.0.1:3333/api/courses' in args or 'https://lmc.louiiuol.dev/api/courses' in args
    if current==os.environ['MOCK_NEW'] and os.environ.get('MOCK_HEALTH')=='fail': sys.exit(22)
pathlib.Path(args[args.index('-o')+1]).write_text('{"code":200,"data":[]}')
'''
FAKE_BACKUP = r'''#!/usr/bin/env bash
set -eu
exec 9>"$HOME/lmc-backups/.backup.lock"
flock -n 9
[[ "${MOCK_BACKUP:-ok}" != fail ]]
printf 'called\n' >> "$HOME/backup-calls"
if [[ "${MOCK_BACKUP:-ok}" == empty ]]; then exit 0; fi
# Simulate a real backup taking time, with a unique freshly created archive.
/bin/sleep 0.05
count=$(wc -l < "$HOME/backup-calls")
printf 'encrypted-fixture\n' > "$HOME/lmc-backups/lmc-20261225-12345${count}.tar.gz.age"
'''

class ProductionDeploy(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup); self.home=Path(temp.name)
        self.prod=self.home/'lmc-api'; self.prod.mkdir(); (self.home/'lmc-api-staging').mkdir()
        self.override=self.prod/'compose.image.yaml'; self.override.write_text(f'services:\n  api:\n    build: !reset null\n    image: {OLD}\n')
        (self.home/'lmc-backups').mkdir(); config=self.home/'.config/lmc'; config.mkdir(parents=True)
        self.marker=config/'production-release.ready'; self.marker.write_text('restore-tested\n')
        self.state=self.home/'state'; self.state.write_text(OLD); self.history=self.home/'history'; self.history.touch()
        bin=self.home/'bin'; bin.mkdir()
        for name,script in {'docker':FAKE_DOCKER,'curl':FAKE_CURL,'lmc-backup':FAKE_BACKUP,'sleep':'#!/bin/sh\nexit 0\n'}.items():
            p=bin/name; p.write_text(script); p.chmod(0o755)
        self.env={**os.environ,'HOME':str(self.home),'PATH':str(bin)+os.pathsep+os.environ['PATH'],'MOCK_STATE':str(self.state),'MOCK_HISTORY':str(self.history),'MOCK_OLD':OLD,'MOCK_NEW':NEW}
        self.env.pop('SSH_ORIGINAL_COMMAND',None)

    def run_release(self, **overrides):
        return subprocess.run(['bash',str(SCRIPT),NEW,REV],env={**self.env,**overrides},text=True,capture_output=True,timeout=45)

    def assert_unchanged(self):
        self.assertEqual(self.state.read_text(),OLD)
        self.assertIn(OLD,self.override.read_text()); self.assertFalse(self.history.read_text())

    def test_promotes_only_staged_image_after_backup(self):
        result=self.run_release()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn('Fresh encrypted backup:',result.stdout)
        self.assertEqual(self.state.read_text(),NEW); self.assertIn(NEW,self.override.read_text())
        self.assertEqual(self.history.read_text().splitlines(),[NEW])
        self.assertEqual((self.home/'backup-calls').read_text(),'called\n')
        self.assertFalse((self.prod/'.release-recovery').exists())
        result=self.run_release(); self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.history.read_text().splitlines(),[NEW])

    def test_first_release_accepts_retained_local_rollback_tag(self):
        local='lmc-api-rollback:sha-'+'1'*64
        self.override.write_text(f'services:\n  api:\n    build: !reset null\n    image: {local}\n')
        result=self.run_release()
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertIn(NEW,self.override.read_text())

    def test_installed_symlink_resolves_shared_library(self):
        link=self.home/'lmc-deploy-production'; link.symlink_to(SCRIPT)
        result=subprocess.run(['bash',str(link)],env={**self.env,'SSH_ORIGINAL_COMMAND':f'release {NEW} {REV}'},text=True,capture_output=True,timeout=45)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.state.read_text(),NEW)

    def test_disabled_without_restore_marker(self):
        self.marker.unlink(); self.assertNotEqual(self.run_release().returncode,0); self.assert_unchanged()

    def test_rejects_arbitrary_ssh_command(self):
        self.assertNotEqual(self.run_release(SSH_ORIGINAL_COMMAND='whoami').returncode,0); self.assert_unchanged()

    def test_rejects_non_staged_digest(self):
        self.assertNotEqual(self.run_release(MOCK_STAGE=OLD).returncode,0); self.assert_unchanged()

    def test_rejects_revision_mismatch(self):
        self.assertNotEqual(self.run_release(MOCK_REVISION='b'*40).returncode,0); self.assert_unchanged()

    def test_rejects_staging_health_failure(self):
        self.assertNotEqual(self.run_release(MOCK_STAGE_HEALTH='fail').returncode,0); self.assert_unchanged()

    def test_rejects_database_sync(self):
        self.assertNotEqual(self.run_release(MOCK_SYNC='true').returncode,0); self.assert_unchanged()

    def test_rejects_runtime_config_drift(self):
        self.assertNotEqual(self.run_release(MOCK_RUNTIME_URL='https://invalid.test').returncode,0); self.assert_unchanged()

    def test_backup_failure_or_missing_archive_blocks_release(self):
        for result in ('fail','empty'):
            with self.subTest(result=result):
                self.assertNotEqual(self.run_release(MOCK_BACKUP=result).returncode,0); self.assert_unchanged()

    def test_stale_backup_does_not_count_as_fresh(self):
        stale=self.home/'lmc-backups/lmc-20261224-030000.tar.gz.age'
        stale.write_text('old encrypted fixture'); os.utime(stale,(1,1))
        self.assertNotEqual(self.run_release(MOCK_BACKUP='empty').returncode,0)
        self.assert_unchanged()

    def test_unhealthy_candidate_restores_previous_image(self):
        result=self.run_release(MOCK_HEALTH='fail'); self.assertNotEqual(result.returncode,0)
        self.assertIn('Previous production image and override restored',result.stderr)
        self.assertEqual(self.history.read_text().splitlines(),[NEW,OLD]); self.assertEqual(self.state.read_text(),OLD)
        self.assertIn(OLD,self.override.read_text()); self.assertFalse((self.prod/'.release-recovery').exists())

    def test_crash_recovers_previous_before_new_attempt(self):
        result=self.run_release(MOCK_KILL='1'); self.assertEqual(result.returncode,-9)
        self.assertTrue((self.prod/'.release-recovery').exists()); self.assertEqual(self.state.read_text(),NEW)
        result=self.run_release(); self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(self.history.read_text().splitlines(),[NEW,OLD,NEW]); self.assertIn(NEW,self.override.read_text())

if __name__=='__main__': unittest.main()
