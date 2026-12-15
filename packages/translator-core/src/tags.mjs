/** Protect simple SRT/ASS inline tags while the text is translated. */

const TAG_RE = /<[^>]+>|\{\\[^}]+\}/g;

export function protectTags(text) {
  const tokens = [];
  const protectedText = String(text ?? '').replace(TAG_RE, (tag) => {
    const token = `[[T${tokens.length}]]`;
    tokens.push({ token, tag });
    return token;
  });
  return { text: protectedText, tokens };
}

export function restoreTags(text, tokens) {
  let output = String(text ?? '');
  const missing = [];
  for (const { token, tag } of tokens) {
    if (!output.includes(token)) {
      missing.push(tag);
      continue;
    }
    output = output.split(token).join(tag);
  }
  return { text: output.trim(), missing };
}
