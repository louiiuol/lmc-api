"""Exercise the release entry point with fake Docker/curl; never access a real daemon."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "ops/deploy-staging.sh"
OLD = "ghcr.io/louiiuol/lmc-api@sha256:" + "1" * 64
NEW = "ghcr.io/louiiuol/lmc-api@sha256:" + "2" * 64

FAKE_DOCKER = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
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
    ref=pathlib.Path(args[args.index("compose.staging.yaml")+2]).read_text().split("image: ")[1].strip()
    if "config" in args:
        print(json.dumps({"name":"lmc-api-staging","services":{"api":{"image":ref,"environment":{"PRODUCTION":os.environ.get("MOCK_PRODUCTION","false"),"DATABASE_SYNC":"true","DATABASE_HOST":"mysql","DATABASE_NAME":"lmc_staging","SMTP_HOST":"mailpit","MAIL_PROVIDER":"smtp"},"ports":[{"host_ip":"127.0.0.1","published":"3334","target":3333}]}},"volumes":{"mysql-data":{"name":"lmc-api-staging_mysql-data"},"uploads":{"name":"lmc-api-staging_uploads"}}}))
    elif "pull" in args:
        assert args[-1]=="api"
    elif "up" in args:
        assert all(flag in args for flag in ["--no-deps","--no-build","--pull","never"])
        assert args[-1]=="api"
        state.write_text(ref)
    else: raise AssertionError(args)
else: raise AssertionError(args)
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
        bin=home/"bin"; bin.mkdir()
        for name,code in {"docker":FAKE_DOCKER,"curl":FAKE_CURL,"sleep":"#!/bin/sh\nexit 0\n"}.items():
            p=bin/name; p.write_text(code); p.chmod(0o755)
        self.env={**os.environ,"HOME":str(home),"PATH":str(bin)+os.pathsep+os.environ["PATH"],"MOCK_STATE":str(self.state),"MOCK_OLD":OLD,"MOCK_NEW":NEW}
        self.env.pop("SSH_ORIGINAL_COMMAND",None)

    def deploy(self, ref=NEW, **overrides):
        return subprocess.run(["bash",str(SCRIPT),ref],env={**self.env,**overrides},text=True,capture_output=True,timeout=30)

    def test_success_commits_override(self):
        r=self.deploy()
        self.assertEqual(r.returncode,0,r.stderr)
        self.assertEqual(self.state.read_text(),NEW)
        self.assertIn(NEW,(self.stage/"compose.image.yaml").read_text())

    def test_invalid_ref_rejected(self):
        self.assertNotEqual(self.deploy("latest").returncode,0)
        self.assertEqual(self.state.read_text(),OLD)

    def test_unsafe_stage_config_rejected(self):
        self.assertNotEqual(self.deploy(MOCK_PRODUCTION="true").returncode,0)
        self.assertEqual(self.state.read_text(),OLD)

    def test_forced_ssh_rejects_shell(self):
        self.assertNotEqual(self.deploy(SSH_ORIGINAL_COMMAND="bash").returncode,0)
        self.assertEqual(self.state.read_text(),OLD)

    def test_failed_health_restores_previous_image(self):
        r=self.deploy(MOCK_HEALTH_FAIL="1")
        self.assertNotEqual(r.returncode,0)
        self.assertIn("Previous staging image restored",r.stderr)
        self.assertEqual(self.state.read_text(),OLD)
        self.assertIn(OLD,(self.stage/"compose.image.yaml").read_text())

if __name__=="__main__":
    unittest.main()
