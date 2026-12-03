"""Return the first literal occurrence of the quotation in each selected excerpt."""
import json
import sys

request = json.load(sys.stdin.buffer)
quote = request["input"].replace("\r\n", "\n")
rows = []
for excerpt in request["excerpts"]:
    text = excerpt["text"].replace("\r\n", "\n")
    index = text.find(quote)
    if index >= 0:
        rows.append({"id": excerpt["id"], "value": text.count("\n", 0, index)})

print(json.dumps({"protocol": 1, "rows": rows}))
