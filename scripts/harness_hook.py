"""Claude Code project hooks for Harness."""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path


DESTRUCTIVE_PATTERNS = (
    r"\brm\s+-rf\b",
    r"\bgit\s+push\b.*\s(--force|-f)\b",
    r"\bgit\s+reset\s+--hard\b",
    r"\bDROP\s+TABLE\b",
)
# Block Remove-Item and its aliases when both -Recurse and -Force are present.
REMOVE_ITEM = r"(?:^|[\s;|&(])(?:Remove-Item|rm|del|ri|rmdir|rd|erase)\s"


def is_destructive(command: str) -> bool:
    if any(re.search(p, command, re.I) for p in DESTRUCTIVE_PATTERNS):
        return True
    for segment in re.split(r"[;|&\n]", command):
        if (re.search(REMOVE_ITEM, " " + segment, re.I)
                and re.search(r"\s-r(?:e(?:c(?:u(?:r(?:s(?:e)?)?)?)?)?)?\b", segment, re.I)
                and re.search(r"\s-fo(?:r(?:c(?:e)?)?)?\b", segment, re.I)):
            return True
    return False


def main():
    event = json.load(sys.stdin)
    if sys.argv[1] == "PreToolUse":
        command = event.get("tool_input", {}).get("command", "")
        if is_destructive(command):
            print("Harness blocked a destructive command.", file=sys.stderr)
            return 2
        return 0

    root = Path(__file__).resolve().parents[1]
    manifest = root / "package.json"
    if manifest.exists() and not event.get("stop_hook_active"):
        scripts = json.loads(manifest.read_text(encoding="utf-8")).get("scripts", {})
        for name in ("lint", "build", "test"):
            if name in scripts:
                result = subprocess.run([shutil.which("npm") or "npm", "run", name], cwd=root)
                if result.returncode:
                    print(f"npm run {name} failed.", file=sys.stderr)
                    return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
