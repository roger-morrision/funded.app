"""No connector, credentials, network or host actions. Actual relocated files."""
import importlib.util,pathlib,subprocess,sys,unittest
from unittest.mock import patch
P=pathlib.Path(__file__).resolve().parents[1]/'transport/watchdog-session-v5.py';s=importlib.util.spec_from_file_location('relocated_source_stage',P);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class ConnectorTests(unittest.TestCase):
 def test_fixed_connector_resolves_to_repository_ignored_tmp_and_missing_refuses_before_loading(self):
  repository=pathlib.Path(__file__).resolve().parents[3];self.assertEqual(m.local_connector_path(),repository/'tmp/remote-deploy.py')
  # Lowest existence observation only; never read a real operator connector.
  with patch.object(pathlib.Path,'is_file',return_value=False),patch.object(m.runpy,'run_path',side_effect=AssertionError('Private connector must not load'))as load:
   with self.assertRaisesRegex(RuntimeError,'^LOCAL_SSH_CONNECTOR_REQUIRED$'):m.load_local_connector()
   load.assert_not_called()
 def test_actual_relocated_stdio_program_with_no_request_is_inert_and_closes_without_connecting(self):
  result=subprocess.run([sys.executable,str(P),'--captured-watchdog-v5'],input='',text=True,capture_output=True,timeout=5);self.assertEqual(result.returncode,0);self.assertEqual(result.stdout,'');self.assertEqual(result.stderr,'')
if __name__=='__main__':unittest.main()
