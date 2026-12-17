"""Install project-specific Codex skills without overwriting custom directories."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parents[1]
for name in ("design-taste-frontend", "security-audit"):
    source = root / ".claude/skills" / name
    target = root / ".agents/skills" / name
    if target.exists():
        for path in source.rglob("*"):
            if path.is_file():
                local = target / path.relative_to(source)
                if not local.is_file() or local.read_bytes() != path.read_bytes():
                    raise SystemExit(f"Local skill differs. Review before refreshing {target}")
    else:
        shutil.copytree(source, target)
    print(f"Verified {name}")
