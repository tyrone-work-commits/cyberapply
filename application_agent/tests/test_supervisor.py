"""Fictional processes only: no claims, employer actions or real startup changes."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import pytest
from application_agent import supervisor, background


class EndCheck(Exception):pass


def drive(folder, launch, present, ticks=8, change=lambda tick:None):
    now=[0];reports=[]
    def wait(seconds):
        now[0]+=seconds;change(now[0]//5)
        if now[0]>=ticks*5:raise EndCheck()
    with pytest.raises(EndCheck):
        supervisor.supervise_loop(folder,launch,present,wait=wait,clock=lambda:now[0],report=lambda **r:reports.append(r))
    return reports


def test_exited_runner_restarts_without_replaying_a_request():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        first=MagicMock(pid=11);first.poll.return_value=1
        second=MagicMock(pid=12);second.poll.return_value=None
        launch=MagicMock(side_effect=[first,second])
        reports=drive(folder,launch,lambda:False)
        assert launch.call_count==2 and any(r['state']=='runner_exited' for r in reports)
        first.terminate.assert_not_called();second.terminate.assert_not_called()
        first.kill.assert_not_called();second.kill.assert_not_called()


def test_live_or_hung_child_is_never_killed_or_restarted():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        child=MagicMock(pid=11);child.poll.return_value=None;launch=MagicMock(return_value=child)
        reports=drive(folder,launch,lambda:False,ticks=20)
        assert launch.call_count==1 and reports[-1]['state']=='monitoring'
        child.terminate.assert_not_called();child.kill.assert_not_called()


def test_existing_runner_guard_preserves_legacy_and_companion_browsers():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture');launch=MagicMock()
        reports=drive(folder,launch,lambda:True)
        launch.assert_not_called();assert all(r['state']=='existing_runner' for r in reports)


def test_existing_runner_exit_is_detected_and_only_then_started():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        child=MagicMock(pid=12);child.poll.return_value=None;launch=MagicMock(return_value=child)
        present=MagicMock(side_effect=[True,True,False])
        reports=drive(folder,launch,present)
        assert launch.call_count==1 and reports[2]['state']=='starting'


def test_stop_and_missing_connection_never_launch_or_clear_the_stop():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);launch=MagicMock();report=MagicMock()
        supervisor.supervise_loop(folder,launch,lambda:False,report=report)
        assert report.call_args.kwargs['state']=='setup_needed'
        (folder/'connection.dat').write_bytes(b'encrypted-fixture');(folder/'stop').write_text('')
        supervisor.supervise_loop(folder,launch,lambda:False,report=report)
        launch.assert_not_called();assert (folder/'stop').read_text()==''


def test_stop_while_running_leaves_child_to_drain_its_own_browsers():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        child=MagicMock(pid=11);child.poll.return_value=None;launch=MagicMock(return_value=child)
        def wait(seconds):(folder/'stop').write_text('')
        supervisor.supervise_loop(folder,launch,lambda:False,wait=wait)
        assert launch.call_count==1;child.terminate.assert_not_called();child.kill.assert_not_called()


def test_stale_upgrade_marker_is_not_an_explicit_stop():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        marker='finish-current-run-before-identity-close-return:00000000-0000-4000-8000-000000000001'
        (folder/'stop').write_text(marker)
        child=MagicMock(pid=11);child.poll.return_value=None;launch=MagicMock(return_value=child)
        drive(folder,launch,lambda:False)
        assert launch.call_count==1 and (folder/'stop').read_text()==marker


def test_launch_failures_back_off_and_never_log_exception_text():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture')
        launch=MagicMock(side_effect=OSError('private-fixture-must-not-log'))
        reports=drive(folder,launch,lambda:False,ticks=60)
        assert 3<launch.call_count<12 and 'private-fixture' not in json.dumps(reports)


def test_guard_uncertainty_never_launches_another_runner():
    with TemporaryDirectory() as tmp:
        folder=Path(tmp);(folder/'connection.dat').write_bytes(b'encrypted-fixture');launch=MagicMock()
        drive(folder,launch,MagicMock(side_effect=OSError('Access denied')))
        launch.assert_not_called()


def test_supervisor_duplicate_instance_exits_without_starting_or_touching_browsers():
    kernel=MagicMock();kernel.CreateMutexW.return_value=11;kernel.GetLastError.return_value=183
    with patch.object(supervisor.ctypes.windll,'kernel32',kernel),patch.object(supervisor,'supervise_loop') as loop:
        supervisor.run();loop.assert_not_called();kernel.CloseHandle.assert_called_once_with(11)


@pytest.mark.parametrize('handle,error,expected',[(11,0,True),(0,2,False),(0,5,None)])
def test_native_runner_guard_checks_real_lifetime_and_fails_closed(handle,error,expected):
    kernel=MagicMock();kernel.OpenMutexW.return_value=handle;kernel.GetLastError.return_value=error
    with patch.object(supervisor.ctypes.windll,'kernel32',kernel):
        if expected is None:
            with pytest.raises(OSError):supervisor.runner_present()
        else:assert supervisor.runner_present() is expected
    if handle:kernel.CloseHandle.assert_called_once_with(handle)
    else:kernel.CloseHandle.assert_not_called()


def test_recovery_task_is_per_user_interactive_guard_without_secrets_or_elevation():
    results=[SimpleNamespace(stdout='fixture\\applicant\n'),SimpleNamespace()]
    with patch.object(Path,'is_file',return_value=True),patch.object(background.subprocess,'run',side_effect=results) as run:
        background.install_recovery_task()
        from xml.etree import ElementTree as ET
        xml=run.call_args.kwargs['input'];tree=ET.fromstring(xml);ns={'t':'http://schemas.microsoft.com/windows/2004/02/mit/task'}
        assert tree.find('.//t:LogonType',ns).text=='InteractiveToken'
        assert tree.find('.//t:RunLevel',ns).text=='LeastPrivilege'
        assert tree.find('.//t:Interval',ns).text=='PT1M'
        assert tree.find('.//t:Arguments',ns).text=='-m application_agent.supervisor'
        assert 'connection.dat' not in xml and 'ca2.' not in xml


def test_repair_startup_does_not_rotate_credentials_or_clear_stop():
    with patch.object(background.sys,'argv',['background','repair-startup']),patch.object(background,'install_startup',return_value=Path('pythonw.exe')) as startup,patch.object(background,'install_recovery_task') as task,patch.object(background.subprocess,'Popen') as launch,patch.object(background,'protect') as decrypt:
        background.main();startup.assert_called_once();task.assert_called_once();decrypt.assert_not_called()
        assert launch.call_args.args[0][-1]=='application_agent.supervisor'
