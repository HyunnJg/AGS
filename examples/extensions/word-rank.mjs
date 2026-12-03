// Score each excerpt by the fraction of distinct query words it contains.
let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const request = JSON.parse(input);
const words = text => new Set(text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const query = words(request.input);
const ignored = words(request.args?.ignoredWords ?? "");
for (const word of query) {
  if ([...word].length < (request.args?.minWordLength ?? 1) || ignored.has(word)) query.delete(word);
}
const rows = request.excerpts.map(({id, text}) => {
  const present = words(text);
  const common = [...query].filter(word => present.has(word)).length;
  return {id, value: common / Math.max(1, query.size)};
});
rows.sort((a, b) => b.value - a.value);
process.stdout.write(JSON.stringify({protocol: 1, rows}));
