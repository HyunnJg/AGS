// Format standalone task lines while leaving fenced and indented code alone.
self.onmessage = ({data}) => {
  let fence;
  const text = data.text.split("\n").map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return line;
    }
    if (fence) return line;
    return line.replace(/^( {0,3})(할 일|TODO|완료|DONE):[ \t]+(?=\S)/i, (_, indent, label) =>
      indent + (/^(완료|DONE)$/i.test(label) ? "- [x] " : "- [ ] "));
  }).join("\n");
  self.postMessage(text);
};
