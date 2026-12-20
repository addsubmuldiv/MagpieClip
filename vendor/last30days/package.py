"""Build the pinned source archive from a local checkout. No downloads at runtime."""
from pathlib import Path
import subprocess
import sys
import zipfile

commit = "827d1080b3dfde26158dc8705176d3dfbef8061c"
repo = Path(sys.argv[1]).resolve()
assert subprocess.check_output(["git","rev-parse","HEAD"],cwd=repo,text=True).strip()==commit
base = repo / "skills" / "last30days"
out = Path(__file__).parent
(out/"LICENSE").write_bytes((repo/"LICENSE").read_bytes())
(out/"SKILL.md").write_bytes((base/"SKILL.md").read_bytes())
files = [base/"scripts"/name for name in ("last30days.py","store.py")]
files += sorted((base/"scripts/lib").rglob("*.py")) + sorted((base/"references").rglob("*.md"))
with zipfile.ZipFile(out/"runtime.zip","w") as z:
    for f in files:
        z.writestr(zipfile.ZipInfo(str(f.relative_to(base))),f.read_bytes(),zipfile.ZIP_DEFLATED)
