#!/usr/bin/env python3
"""Extract Oneiro's paced streaming dump from a captured Fitbit debug-console log.

The watch (on-demand, tap top of day face) emits:
  === ONEIRO DUMP START (<reason>) files=N ===
  === FILE <name> bytes=<size> ===
  #0#<~2KB-chunk, newlines replaced by '|'>
  #1#<~2KB-chunk>
  ...
  === FILE END <name> read=<bytes> ===
  (next file...)
  === ONEIRO DUMP END idx=<total> ===

Usage:  python3 -I extract_dump.py <captured-debug-log.txt> [out_dir]
Writes one CSV per file, named exactly as it was on the watch (on_YYYYMMDD.csv).
Verifies reassembled bytes against the header's byte count.
"""
import re, sys, os

FILE_HEADER = re.compile(r"=== FILE (\S+) bytes=(\d+) ===")
FILE_END    = re.compile(r"=== FILE END (\S+) read=(\d+) ===")
CHUNK       = re.compile(r"^#(\d+)#(.*)$")
PACKED_PREFIX = re.compile(r"^.*?App:\s*")


def extract(path, out_dir):
    cur_name, cur_expected, chunks = None, 0, []
    wrote = 0
    with open(path, encoding="utf-8", errors="replace") as fh:
        for raw in fh:
            # strip ANSI + Fitbit CLI App: prefix + timestamp
            line = re.sub(r"\x1b\[[0-9;]*[A-Za-z]", "", raw)
            line = PACKED_PREFIX.sub("", line).rstrip("\r\n")
            # also strip "(app/index.js:N,N)" trailers
            line = re.sub(r"\(app/[^)]+\)\s*$", "", line).rstrip()
            m = FILE_HEADER.search(line)
            if m:
                cur_name, cur_expected, chunks = m.group(1), int(m.group(2)), []
                continue
            m = FILE_END.search(line)
            if m:
                if cur_name is None:
                    continue
                payload = "".join(chunks).replace("|", "\n")
                got = len(payload.encode("utf-8"))
                verdict = "OK" if got == cur_expected else f"MISMATCH expected={cur_expected} got={got}"
                out_path = os.path.join(out_dir, cur_name)
                with open(out_path, "w", encoding="utf-8") as outfh:
                    outfh.write(payload)
                print(f"wrote {out_path} rows={payload.count(chr(10))} bytes={got} [{verdict}]")
                wrote += 1
                cur_name, cur_expected, chunks = None, 0, []
                continue
            m = CHUNK.match(line)
            if m and cur_name is not None:
                chunks.append(m.group(2))
    print(f"total files extracted: {wrote}")


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    out = sys.argv[2] if len(sys.argv) > 2 else "."
    os.makedirs(out, exist_ok=True)
    extract(sys.argv[1], out)


if __name__ == "__main__":
    main()
