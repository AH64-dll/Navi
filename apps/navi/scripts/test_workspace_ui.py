"""No desktop, accounts, networks or external agents are needed for these contracts."""
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import sandbox_window
import station_ipc
import station_launcher as launcher


class ChooserTests(unittest.TestCase):
    missing={"installed":False,"ready":False,"reason":"Missing"}
    ready={"installed":True,"ready":True}
    active={"ready":True,"mode":"sandbox","name":"default","os_sandbox":True,
            "data_dir":"/private/data","runtime_dir":"/private/run"}

    def test_decline_no_install_no_profile(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ,{"HOME":home}):
            fn=MagicMock(return_value=self.missing)
            with self.assertRaisesRegex(RuntimeError,"Nothing was downloaded"):
                launcher.start_sandbox(False,fn)
            fn.assert_called_once_with("probe")
            self.assertEqual(list(Path(home).iterdir()),[])

    def test_yes_only_required_setup_then_verified_profile(self):
        fn=MagicMock(side_effect=[self.missing,self.ready,self.active])
        env=launcher.start_sandbox(True,fn)
        self.assertEqual([c.args for c in fn.call_args_list],[("probe",),("setup","--yes"),("sandbox","default")])
        self.assertEqual(env["NAVI_WINDOW_MODE"],"sandbox")

    def test_installed_never_reinstalls(self):
        fn=MagicMock(side_effect=[self.ready,self.active])
        self.assertEqual(launcher.start_sandbox(False,fn)["NAVI_RUNTIME_DIR"],"/private/run")
        self.assertEqual([c.args for c in fn.call_args_list],[("probe",),("sandbox","default")])

    def test_blocked_or_malformed_never_downloads(self):
        for reply in ({"installed":True,"ready":False},{"reason":"failed"},
                      {"installed":False,"ready":True},{"installed":False}):
            with self.subTest(reply=reply):
                fn=MagicMock(return_value=reply)
                with self.assertRaises(RuntimeError): launcher.start_sandbox(True,fn)
                fn.assert_called_once_with("probe")

    def test_start_failures_never_fall_back(self):
        for update in ({"mode":"personal"},{"os_sandbox":False},{"ready":False},{"name":"other"},
                       {"runtime_dir":"/private/data"},{"data_dir":""}):
            with self.subTest(update=update),self.assertRaises(RuntimeError):
                launcher.start_sandbox(False,MagicMock(side_effect=[self.ready,{**self.active,**update}]))

    def test_setup_failure_never_starts(self):
        fn=MagicMock(side_effect=[self.missing,{"ready":False,"reason":"Cancelled"}])
        with self.assertRaisesRegex(RuntimeError,"Cancelled"): launcher.start_sandbox(True,fn)
        self.assertEqual([c.args for c in fn.call_args_list],[("probe",),("setup","--yes")])

    def test_explicit_this_pc_only_pings_existing_personal_station(self):
        result=MagicMock(returncode=0,stdout='{"ok":true,"result":{"workspace":{"mode":"personal"}}}')
        with patch.dict(os.environ,{"NAVI_RUNTIME_DIR":"/private","NAVI_ISOLATED":"1"}),patch.object(launcher.subprocess,"run",return_value=result) as run:
            env=launcher.start_this_pc()
        self.assertEqual(run.call_count,1)
        self.assertEqual(run.call_args.args[0][-2:],["rpc",'{"op":"ping"}'])
        self.assertNotIn("NAVI_RUNTIME_DIR",env); self.assertNotIn("NAVI_ISOLATED",env)
        self.assertEqual(env["NAVI_WINDOW_MODE"],"personal")

    def test_sandbox_browser_verdict_rejects_bad_or_wrong_scope_measurements(self):
        ok={"ready":True,"verified":True,"opened":"settings","mode":"sandbox","name":"default","elapsed_ms":3.1}
        self.assertIn("3.1 ms",sandbox_window.verified_practice(ok))
        for bad in ({"ready":False},{"verified":False},{"opened":"other"},{"mode":"personal"},
                    {"name":"other"},{"elapsed_ms":float("nan")},{"elapsed_ms":True},{"elapsed_ms":-1}):
            with self.subTest(bad=bad),self.assertRaises(RuntimeError):
                sandbox_window.verified_practice({**ok,**bad})


class ManualBrowserTests(unittest.TestCase):
    def test_denial_does_not_resolve_or_connect(self):
        fn=MagicMock()
        for approved in (False,None,0):
            with self.assertRaises(RuntimeError): sandbox_window.open_manual(["login.example.com"],approved,fn)
        fn.assert_not_called()

    def test_invalid_grants_fail_locally(self):
        for value in ("","https://example.com", "foo.local","127.0.0.1","*.example.com","--yes",
                      "example.com,","example.com,EXAMPLE.COM","example.com/path",
                      ",".join(f"host{i}.example.com" for i in range(9))):
            with self.subTest(value=value),self.assertRaises(ValueError):sandbox_window.grant_list(value)

    def test_only_explicit_grants_forwarded_no_implicit_setup(self):
        fn=MagicMock(return_value={"name":"default","mode":"sandbox","scope":"manual","closed":True})
        hosts=sandbox_window.grant_list("Example.COM, Login.example.com")
        self.assertIn("Sign-in status was not checked",sandbox_window.open_manual(hosts,True,fn))
        fn.assert_called_once_with("browser","default","--allow-https","example.com","--allow-https","login.example.com","--yes",timeout=1850)

    def test_manual_helper_window_report_from_real_child_pipe(self):
        import subprocess, time
        def exercise(replies, status=0):
            binary = b"".join(json.dumps(r).encode()+b"\n" for r in replies)
            with subprocess.Popen([sys.executable,"-c","import sys; sys.stdout.buffer.write("+repr(binary)+"); sys.exit("+str(status)+")"],
                                  stdout=subprocess.PIPE) as child:
                opened=MagicMock()
                result=sandbox_window.manual_reply_stream(child,opened,time.monotonic()+2)
                self.assertEqual(opened.call_count,1)
                return result
        msg={"event":"opened","name":"default","mode":"sandbox","scope":"manual","window_verified":True}
        closed={"name":"default","mode":"sandbox","scope":"manual","closed":True}
        self.assertEqual(exercise([msg,closed]),closed)
        for seq in ([closed],[msg,msg,closed],[{**msg,"window_verified":False},closed],
                    [{**msg,"name":"wrong"},closed],[msg]):
            with self.subTest(seq=seq),self.assertRaises(RuntimeError):exercise(seq)
        with self.assertRaisesRegex(RuntimeError,"no display"):exercise([{"ready":False,"error":"no display"}],1)

    def test_ambiguous_result_not_reported_as_login(self):
        with self.assertRaisesRegex(RuntimeError,"did not confirm closure"):
            sandbox_window.open_manual(["example.com"],True,MagicMock(return_value={"closed":True}))


class WireTests(unittest.TestCase):
    def test_private_same_path_contract_as_rust(self):
        home={"HOME":"/sample"}
        self.assertEqual(station_ipc.local_paths(home)[1],Path(f"/tmp/navi-{os.geteuid()}/navi-station"))
        self.assertEqual(station_ipc.local_paths({**home,"XDG_RUNTIME_DIR":"/run/mock"})[1],Path("/run/mock/navi-station"))
        with self.assertRaises(RuntimeError): station_ipc.local_paths({**home,"NAVI_ISOLATED":"1"})
        self.assertEqual(station_ipc.local_paths({**home,"NAVI_ISOLATED":"1","NAVI_DATA_DIR":"/d","NAVI_RUNTIME_DIR":"/r"}),(Path("/d"),Path("/r")))

    def test_wire_payload_and_unwrap(self):
        with patch.object(station_ipc.socket,"socket") as factory:
            conn=factory.return_value.__enter__.return_value
            conn.makefile.return_value=io.BytesIO(b'{"ok":true,"result":{"x":2}}\n')
            reply=station_ipc.rpc("ping",timeout=.25)
        self.assertEqual(reply,{"x":2})
        written=conn.sendall.call_args.args[0]
        self.assertTrue(written.endswith(b"\n"))
        self.assertEqual(json.loads(written),{"op":"ping","params":{}})
        conn.settimeout.assert_called_with(.25)

    def test_reject_errors_and_missing_terminator(self):
        for line in (b'{"ok":false,"error":"offline"}\n',b'{"ok":true}',b'{"ok":true}\n',b"[]\n",b" "*(station_ipc.MAX_BYTES+1)):
            with self.subTest(size=len(line)),patch.object(station_ipc.socket,"socket") as factory:
                conn=factory.return_value.__enter__.return_value
                conn.makefile.return_value=io.BytesIO(line)
                with self.assertRaises((ValueError,RuntimeError)): station_ipc.rpc("status")


if __name__=="__main__":
    unittest.main()
