"""harness_hook.py PreToolUse guard tests."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

HOOK = Path(__file__).resolve().parent / "harness_hook.py"


def run_pre_tool_use(command: str, tool_name: str = "Bash") -> int:
    event = {"tool_name": tool_name, "tool_input": {"command": command}}
    result = subprocess.run(
        [sys.executable, str(HOOK), "PreToolUse"],
        input=json.dumps(event), capture_output=True, text=True,
    )
    return result.returncode


@pytest.mark.parametrize("command", [
    "rm -rf build",
    "git push --force origin main",
    "git push -f origin main",
    "git reset --hard HEAD~1",
    "psql -c 'DROP TABLE users'",
    "Remove-Item -Recurse -Force build",
    "Remove-Item build -Force -Recurse",
    "rm -r -fo build",
    "ri build -Recurse -Force",
])
def test_blocks_destructive_commands(command):
    assert run_pre_tool_use(command, "PowerShell") == 2
    assert run_pre_tool_use(command, "Bash") == 2


@pytest.mark.parametrize("command", [
    "git status",
    "git push origin main",
    "Remove-Item build\\tmp.txt",
    "Get-ChildItem -Recurse -Force",
    "python -m pytest scripts -q",
])
def test_allows_safe_commands(command):
    assert run_pre_tool_use(command, "PowerShell") == 0
