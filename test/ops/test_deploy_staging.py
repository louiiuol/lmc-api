"""Exercise the release entry point with fake Docker/curl; never access a real daemon."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "ops/deploy-staging.sh"
OLD = "ghcr.io/louiiuol/lmc-api@sha256:" + "1" * 64
NEW = "ghcr.io/louiiuol/lmc-api@sha256:" + "2" * 64

FAKE_DOCKER = r'''#!/usr/bin/env python3
import json, os, pathlib, re, signal, sys
args=sys.argv[1:]
state=pathlib.Path(os.environ["MOCK_STATE"])
old=os.environ["MOCK_OLD"]; new=os.environ["MOCK_NEW"]
current=state.read_text()
if args[0]=="inspect":
    assert args[1]=="lmc-api-staging-api-1"
    print(current if ".Config.Image" in args[-1] else current.split("@")[1])
elif args[:2]==["image","inspect"]:
    print(args[2].split("@")[1])
elif args[0]=="compose":
    assert args[args.index("-p")+1]=="lmc-api-staging"
    override=pathlib.Path(args[args.index("compose.staging.yaml")+2]).read_text()
    ref=re.search(r"^\s*image: (\S+)$",override,re.M).group(1)
    if "config" in args:
        print(json.dumps({"name":"lmc-api-staging","services":{"api":{"image":ref,"environment":{"PRODUCTION":os.environ.get("MOCK_PRODUCTION","false"),"DATABASE_SYNC":"true","DATABASE_HOST":"mysql","DATABASE_NAME":"lmc_staging","SMTP_HOST":"mailpit","MAIL_PROVIDER":"smtp","WEB_UI_URL":"http://custom.test/" if "WEB_UI_URL:" in override else "http://localhost:4201/"},"ports":[{"host_ip":"127.0.0.1","published":"3334","target":3333}]}},"volumes":{"mysql-data":{"name":"lmc-api-staging_mysql-data"},"uploads":{"name":"lmc-api-staging_uploads"}}}))
    elif "pull" in args:
        assert args[-1]=="api"
    elif "up" in args:
        assert all(flag in args for flag in ["--no-deps","--no-build","--pull","never"])
        assert args[-1]=="api"
        state.write_text(ref)
        with open(os.environ["MOCK_HISTORY"],"a") as f: f.write(ref+"\n")
        if ref==old and os.environ.get("MOCK_SIGNAL_ROLLBACK")=="1":
            os.kill(os.getppid(),signal.SIGTERM)
        if ref==new and os.environ.get("MOCK_SIGNAL_CANDIDATE")=="1":
            os.kill(os.getppid(),signal.SIGTERM)
        if ref==new and os.environ.get("MOCK_KILL_CANDIDATE")=="1":
            os.kill(os.getppid(),signal.SIGKILL)
    else: raise AssertionError(args)
else: raise AssertionError(args)
'''
FAKE_MV = r'''#!/usr/bin/env python3
import os, signal, subprocess, sys
args=sys.argv[1:]
result=subprocess.run(["/bin/mv",*args])
if not result.returncode and args[-1]=="compose.image.yaml" and os.environ.get("MOCK_SIGNAL_COMMIT")=="1":
    os.kill(os.getppid(),signal.SIGHUP)
sys.exit(result.returncode)
'''
FAKE_CURL = r'''#!/usr/bin/env python3
import os, pathlib, sys
args=sys.argv[1:]; assert "http://127.0.0.1:3334/api/courses" in args
state=pathlib.Path(os.environ["MOCK_STATE"]).read_text()
if os.environ.get("MOCK_HEALTH_FAIL")=="1" and state==os.environ["MOCK_NEW"]:
    sys.exit(22)
pathlib.Path(args[args.index("-o")+1]).write_text('{"code":200,"data":[]}')
'''

class StageDeploy(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        home=Path(self.temp.name)
        self.stage=home/"lmc-api-staging"; self.stage.mkdir()
        (self.stage/"compose.image.yaml").write_text(f"services:\n  api:\n    build: !reset null\n    image: {OLD}\n")
        self.state=home/"state"; self.state.write_text(OLD)
        self.history=home/"history"; self.history.touch()
        bin=home/"bin"; bin.mkdir()
        for name,code in {"docker":FAKE_DOCKER,"curl":FAKE_CURL,"mv":FAKE_MV,"sleep":"#!/bin/sh\nexit 0\n"}.items():
            p=bin/name; p.write_text(code); p.chmod(0o755)
        self.env={**os.environ,"HOME":str(home),"PATH":str(bin)+os.pathsep+os.environ["PATH"],"MOCK_STATE":str(self.state),"MOCK_HISTORY":str(self.history),"MOCK_OLD":OLD,"MOCK_NEW":NEW}
        self.env.pop("SSH_ORIGINAL_COMMAND",None)

    def deploy(self, ref=NEW, **overrides):
        return subprocess.run(["bash",str(SCRIPT),ref],env={**self.env,**overrides},text=True,capture_output=True,timeout=30)

    def assert_state(self, ref):
        self.assertEqual(self.state.read_text(),ref)
        self.assertIn(ref,(self.stage/"compose.image.yaml").read_text())
        self.assertFalse((self.stage/".deploy-recovery").exists())

    def test_success_commits_override(self):
        r=self.deploy()
        self.assertEqual(r.returncode,0,r.stderr)
        self.assert_state(NEW)

    def test_invalid_ref_rejected(self):
        self.assertNotEqual(self.deploy("latest").returncode,0)
        self.assert_state(OLD)

    def test_unsafe_stage_config_rejected(self):
        self.assertNotEqual(self.deploy(MOCK_PRODUCTION="true").returncode,0)
        self.assert_state(OLD)

    def test_forced_ssh_rejects_shell(self):
        self.assertNotEqual(self.deploy(SSH_ORIGINAL_COMMAND="bash").returncode,0)
        self.assert_state(OLD)

    def test_failed_health_restores_previous_image(self):
        r=self.deploy(MOCK_HEALTH_FAIL="1")
        self.assertNotEqual(r.returncode,0)
        self.assertIn("Previous staging image and override restored",r.stderr)
        self.assert_state(OLD)

    def test_signal_during_rollback_does_not_interrupt_restore(self):
        r=self.deploy(MOCK_HEALTH_FAIL="1",MOCK_SIGNAL_ROLLBACK="1")
        self.assertNotEqual(r.returncode,0)
        self.assertIn("Previous staging image and override restored",r.stderr)
        self.assert_state(OLD)

    def test_signal_during_candidate_restores_previous_image(self):
        r=self.deploy(MOCK_SIGNAL_CANDIDATE="1")
        self.assertNotEqual(r.returncode,0)
        self.assert_state(OLD)

    def test_signal_during_commit_keeps_running_image_and_override_in_sync(self):
        r=self.deploy(MOCK_SIGNAL_COMMIT="1")
        self.assertEqual(r.returncode,0,r.stderr)
        self.assert_state(NEW)

    def test_refuses_to_drop_existing_staging_settings(self):
        p=self.stage/"compose.image.yaml"
        p.write_text(p.read_text()+"    environment:\n      WEB_UI_URL: http://custom.test/\n")
        r=self.deploy()
        self.assertNotEqual(r.returncode,0)
        self.assertIn("changes staging settings",r.stderr)
        self.assert_state(OLD)
        self.assertIn("WEB_UI_URL",p.read_text())

    def test_recovers_interrupted_deployment_after_override_rename(self):
        p=self.stage/"compose.image.yaml"
        old_config=p.read_text()
        new_config=old_config.replace(OLD,NEW)
        journal=self.stage/".deploy-recovery"
        journal.mkdir()
        (journal/"previous.yaml").write_text(old_config)
        (journal/"candidate.yaml").write_text(new_config)
        (journal/"previous.ref").write_text(OLD)
        (journal/"candidate.ref").write_text(NEW)
        (journal/"previous.id").write_text(OLD.split("@")[1])
        self.state.write_text(NEW)
        p.write_text(new_config)
        r=self.deploy()
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertIn("Recovering interrupted staging deployment",r.stderr)
        self.assertEqual(self.history.read_text().splitlines(),[OLD,NEW])
        self.assert_state(NEW)

    def test_hard_kill_before_override_commit_recovers_on_next_invocation(self):
        r=self.deploy(MOCK_KILL_CANDIDATE="1")
        self.assertEqual(r.returncode,-9,r.stderr)
        self.assertEqual(self.state.read_text(),NEW)
        self.assertIn(OLD,(self.stage/"compose.image.yaml").read_text())
        self.assertTrue((self.stage/".deploy-recovery").exists())
        r=self.deploy()
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertIn("Recovering interrupted staging deployment",r.stderr)
        self.assertEqual(self.history.read_text().splitlines(),[NEW,OLD,NEW])
        self.assert_state(NEW)

    def test_release_head_rejects_stale_and_invalid_commit(self):
        script=SCRIPT.with_name("check-release-head.sh")
        def status(expected,current):
            return subprocess.run(["bash",str(script),expected,current],capture_output=True).returncode
        self.assertEqual(status("1"*40,"1"*40),0)
        self.assertEqual(status("1"*40,"2"*40),3)
        self.assertEqual(status("1"*40,"invalid"),2)

if __name__=="__main__":
    unittest.main()
