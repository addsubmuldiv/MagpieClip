"""Single-use adapter for the public, unauthenticated research sources."""
import json
import os
from pathlib import Path
import runpy
import sys
import zipfile

if sys.version_info < (3,12):
    raise SystemExit(2)
query=json.load(sys.stdin)
if not isinstance(query,str) or not query.strip() or len(query)>120 or not query.isprintable():
    raise SystemExit(2)
with zipfile.ZipFile("runtime.zip") as z:
    z.extractall(".")
hosts={"api.github.com","hn.algolia.com","hacker-news.firebaseio.com","dev.to"}
def guard(event,args):
    if event=="socket.getaddrinfo" and args[0] not in hosts:
        raise PermissionError("unknown public source")
    if event in {"subprocess.Popen","os.system","os.exec","os.posix_spawn"}:
        raise PermissionError("child process disabled")
sys.addaudithook(guard)
sys.argv=["scripts/last30days.py","--research-only","--quick","--days","30",
          "--no-browser-cookies","--no-research-persistence","--search","hackernews,github,devto",
          "--emit=json","--",query]
runpy.run_path(sys.argv[0],run_name="__main__")
