"""Locate the configured occurrence of a literal quotation in each selected excerpt."""
import json
import re
import sys

request = json.load(sys.stdin.buffer)
quote = request["input"].replace("\r\n", "\n")
rows = []
settings = request.get("args", {})
last = settings.get("occurrence") == "last"
pattern = re.compile(re.escape(quote[::-1] if last else quote),
                     0 if settings.get("caseSensitive", True) else re.IGNORECASE)
for excerpt in request["excerpts"]:
    text = excerpt["text"].replace("\r\n", "\n")
    # Search the reversed strings for the last start, including overlapping occurrences.
    match = pattern.search(text[::-1] if last else text)
    if match:
        index = len(text) - match.end() if last else match.start()
        rows.append({"id": excerpt["id"], "value": text.count("\n", 0, index)})

print(json.dumps({"protocol": 1, "rows": rows}))
