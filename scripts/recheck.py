"""Type check every judged change of a run again and write runs/<id>/recheck.json.

usage: python3 scripts/recheck.py RUN_DIR TARGET_CLONE
TARGET_CLONE is a spare clone of the target repository with its packages installed. Its files are changed and restored.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

run, clone = Path(sys.argv[1]), Path(sys.argv[2])


def sh(*args):
    return subprocess.run(args, cwd=clone, capture_output=True, text=True)


def apply(source, diff):
    lines, out, at = source.split("\n"), [], 0
    for hunk in re.split(r"(?m)^(?=@@ )", diff):
        head = re.match(r"@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@", hunk)
        if head is None:
            continue
        count = int(head[2] or 1)
        start = int(head[1]) - 1 if count else int(head[1])
        body = [line for line in hunk.split("\n")[1:] if line[:1] in ("+", "-")]
        if lines[start : start + count] != [line[1:] for line in body if line[0] == "-"]:
            raise SystemExit("a diff does not fit its base commit")
        out += lines[at:start] + [line[1:] for line in body if line[0] == "+"]
        at = start + count
    return "\n".join(out + lines[at:])


def compiles():
    return sh("node_modules/.bin/tsc", "--noEmit", "-p", ".").returncode == 0


if not compiles():
    raise SystemExit("the target does not type check before any change")
failed, total = [], 0
for line in (run / "ledger.jsonl").read_text(encoding="utf8").splitlines():
    entry = json.loads(line)
    if entry["step"] != "case.revealed":
        continue
    data, total = entry["data"], total + 1
    path = clone / data["file"]
    source = sh("git", "show", f"{data['baseSha']}:{data['file']}").stdout
    path.write_text(apply(source, data["diff"]), encoding="utf8")
    if not compiles():
        failed.append(entry["caseId"])
        print(entry["caseId"], data["kind"], data["rule"], data["file"], flush=True)
    sh("git", "checkout", "--", data["file"])
result = {"tool": "tsc --noEmit", "failed": sorted(failed)}
(run / "recheck.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf8")
print(f"{len(failed)} of {total} changes do not type check")
