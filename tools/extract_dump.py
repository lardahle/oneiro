#!/usr/bin/env python3
"""Extract Oneiro's overnight CSV from a captured Fitbit debug-console log.

The watch dumps rows between `=== ONEIRO LOG DUMP ... ===` and `=== ONEIRO LOG END ===`.
Usage:  python3 -I extract_dump.py <captured-debug-log.txt> [out.csv]
Writes a clean CSV: epoch_ms,tz_offset_min,hr,motion,battery  (EVENT rows kept as markers).
"""
import re
import sys

HEADER = "epoch_ms,tz_offset_min,hr,motion_peak,battery,motion_mean"


def extract(path):
    rows, in_block = [], False
    with open(path, encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            # strip ANSI + the CLI's `App: ` prefix and timestamps
            line = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", raw).strip()
            line = re.sub(r"^.*?App:\s*", "", line)
            if "ONEIRO LOG DUMP" in line:
                in_block = True
                continue
            if "ONEIRO LOG END" in line:
                in_block = False
                continue
            if in_block and re.match(r"^\d{10,},", line):
                rows.append(line.split("(app/")[0].strip())
    return rows


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    rows = extract(sys.argv[1])
    out = sys.argv[2] if len(sys.argv) > 2 else "oneiro_night.csv"
    data = [r for r in rows if ",EVENT," not in r]
    events = [r for r in rows if ",EVENT," in r]
    with open(out, "w", encoding="utf-8") as fh:
        fh.write(HEADER + "\n")
        fh.write("\n".join(data) + ("\n" if data else ""))
    print(f"wrote {len(data)} sample rows + {len(events)} event markers -> {out}")
    if data:
        print("first:", data[0])
        print("last: ", data[-1])
    for e in events:
        print("event:", e)


if __name__ == "__main__":
    main()
