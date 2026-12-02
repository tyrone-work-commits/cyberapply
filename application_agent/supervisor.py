"""Per-user runner recovery. Never kills a process or replays an employer action."""
from __future__ import annotations

import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def runner_present():
    """The existing runner/companion owns this guard for its entire lifetime."""
    kernel = ctypes.windll.kernel32
    kernel.OpenMutexW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.OpenMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.OpenMutexW(0x00100000, False, 'Local\\CyberApplyApplicationAgentV2')
    if not handle:
        error = kernel.GetLastError()
        if error == 2:
            return False
        # Access uncertainty must not cause a second runner or kill a browser.
        raise OSError('The existing runner guard could not be checked.')
    kernel.CloseHandle(handle)
    return True


def supervise_loop(folder, launch, present, *, wait=time.sleep, clock=time.monotonic, report=lambda **value: None):
    from .background import upgrade_drain_marker
    child = None
    started = next_start = 0
    failures = restarts = 0
    while True:
        # Never undo an explicit Stop, disconnect, uninstall or setup removal.
        stop = folder / 'stop'
        if stop.exists() and not upgrade_drain_marker(stop):
            report(state='stopped', restarts=restarts)
            return
        if not (folder / 'connection.dat').is_file():
            report(state='setup_needed', restarts=restarts)
            return
        if child is not None:
            code = child.poll()
            if code is None:
                if clock() - started >= 60:
                    failures = 0
                report(state='monitoring', runnerPid=child.pid, restarts=restarts)
            else:
                child = None
                failures += 1
                next_start = clock() + min(60, 5 * 2 ** min(failures - 1, 4))
                report(state='runner_exited', restarts=restarts)
        else:
            try:
                if present():
                    # Also covers an older runner with an exact employer browser.
                    report(state='existing_runner', restarts=restarts)
                elif clock() >= next_start:
                    child = launch()
                    started = clock()
                    restarts += 1
                    report(state='starting', runnerPid=child.pid, restarts=restarts)
            except OSError:
                failures += 1
                next_start = clock() + min(60, 5 * 2 ** min(failures - 1, 4))
                report(state='waiting_to_restart', restarts=restarts)
        wait(5)


def run():
    from .background import ROOT, data_dir
    kernel = ctypes.windll.kernel32
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    mutex = kernel.CreateMutexW(None, False, 'Local\\CyberApplyRunnerSupervisorV1')
    if not mutex:
        raise OSError('Could not create the supervisor guard.')
    if kernel.GetLastError() == 183:
        kernel.CloseHandle(mutex)
        return
    folder = data_dir()
    def report(**value):
        # Fixed diagnostics only: no exception text, connection or personal data.
        try:
            folder.mkdir(parents=True, exist_ok=True)
            temp = folder / 'supervisor.tmp'
            temp.write_text(json.dumps({'at': datetime.now(timezone.utc).isoformat(), 'pid': os.getpid(), **value}), encoding='utf-8')
            temp.replace(folder / 'supervisor.json')
        except OSError:
            pass
    def launch():
        return subprocess.Popen([str(Path(sys.executable).with_name('pythonw.exe')), '-m', 'application_agent.background', 'run'],
            cwd=ROOT, creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        supervise_loop(folder, launch, runner_present, report=report)
    finally:
        kernel.CloseHandle(mutex)


if __name__ == '__main__':
    run()
